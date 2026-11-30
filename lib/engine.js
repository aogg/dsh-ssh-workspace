/**
 * SSH engine: one persistent ssh2 connection per host alias, plus the
 * promisified SFTP surface the remote filesystem backend is built on.
 *
 * Each connection carries a shared SFTP channel plus a lazily-opened second
 * channel that long streaming reads ride (`streamChannel`), so a large file
 * transfer does not make stats, listings and the change watcher queue behind
 * it. Every connection verifies the server's host key: trust on first use
 * records the SHA256 fingerprint in the shared host store, and a later key
 * that differs refuses the connection instead of silently trusting it. The
 * refusal message names both fingerprints and points at the panel's "forget
 * host key" action.
 *
 * @module @shiqyka/dsh-ssh-workspace/engine
 */

import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { StringDecoder } from 'node:string_decoder'
import { requirePeer } from './peers.js'
import { provisionWinBash } from './bash-payload.js'
import { enrichConnectError, HOST_KEY_MISMATCH } from './connection-errors.js'
import { Diagnostics, KINDS } from './diagnostics.js'
import { HostStore, expandHome } from './hosts.js'
import { isInsideAnyRemoteWorkspace, normalizeRemotePath } from './protocol.js'
import { bashCwdOf, resolveWinBash } from './win-bash.js'

// `ssh2` is this plugin's own dependency, not a Host peer: the package manager
// that installs this plugin supplies it. Naming the role keeps a missing tree
// from being reported as a Host problem (see ROLES in peers.js).
const { Client } = requirePeer('ssh2', { kind: 'dependency' })

/** Engine defaults; every entry is overridable through the constructor. */
const DEFAULTS = {
  idleTimeoutMs: 30 * 60_000,
  connectTimeoutMs: 15_000,
  keepaliveIntervalMs: 15_000,
  sweepIntervalMs: 60_000,
}

/**
 * Hard ceiling on one Niubash provisioning run.
 *
 * A healthy run is a download (or the package's staged archive), a local
 * unpack, a ~33 MB SFTP upload and one remote `--version` — seconds to a few
 * minutes. The e2e run proved what "no ceiling" costs: the connection died
 * mid-upload, the provisioner stayed parked in an SFTP callback, and the job
 * reported `running: true` for 25+ minutes. The dialog, the host-card chip and
 * even `POST /niubash/cancel` then described a run that would never finish.
 *
 * 15 minutes is ~2x the slowest healthy run observed, and short enough that a
 * dead connection cannot masquerade as progress for a working day. The timer
 * belongs to the job and is cleared on EVERY settle (success / failure /
 * cancel / timeout), so an idle registry holds no live timer.
 *
 * @type {number}
 */
export const NIUBASH_JOB_TIMEOUT_MS = 15 * 60_000

/**
 * The message a timed-out run settles with. It names the ceiling so "the job
 * went red" is actionable: retry, change the target, or fix the link.
 *
 * @type {string}
 */
export const NIUBASH_JOB_TIMEOUT_MESSAGE = '初始化超时（15 分钟）：连接可能已断开或远端无响应，请重试或更换放置路径'

/** Take a positive finite number from the options, falling back otherwise. */
function tuningOf (value, fallback) {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : fallback
}

/** A Windows drive path (`C:\…` / `C:/…`) — what cmd expands `%COMSPEC%` into. */
const WINDOWS_PATH_RE = /^[A-Za-z]:[\\/]/u

/** Translate a raw ssh2/SFTP failure into a stable `code` we can branch on. */
function ftpCodeOf (error) {
  const code = error?.code
  // ssh2 surfaces SFTP status codes numerically; 2 is NO_SUCH_FILE.
  if (code === 2 || error?.message?.includes('No such file')) return 'ENOENT'
  if (code === 4 || error?.message?.includes('Failure')) return 'EIO'
  if (code === 3 || error?.message?.includes('Permission denied')) return 'EACCES'
  if (typeof code === 'string') return code
  return 'EIO'
}

/**
 * The live remote-target engine.
 *
 * Owns the host store, the connection pool, and one SFTP channel per host,
 * kept open for the life of the connection because a filesystem backend issues
 * many small operations per tool call.
 */
export class SshWorkspaceEngine {
  /**
   * @param {object} [options] - engine options.
   * @param {HostStore} [options.store] - host store override (tests).
   * @param {object} [options.logger] - a Cordis logger, when available.
   * @param {number} [options.idleTimeoutMs] - close connections idle this long.
   * @param {number} [options.connectTimeoutMs] - per-connect handshake budget.
   * @param {number} [options.keepaliveIntervalMs] - ssh2 keepalive interval.
   * @param {number} [options.sweepIntervalMs] - how often idleness is swept.
   */
  constructor (options = {}) {
    this.store = options.store ?? new HostStore()
    this.logger = options.logger
    this.tuning = {
      idleTimeoutMs: tuningOf(options.idleTimeoutMs, DEFAULTS.idleTimeoutMs),
      connectTimeoutMs: tuningOf(options.connectTimeoutMs, DEFAULTS.connectTimeoutMs),
      keepaliveIntervalMs: tuningOf(options.keepaliveIntervalMs, DEFAULTS.keepaliveIntervalMs),
      sweepIntervalMs: tuningOf(options.sweepIntervalMs, DEFAULTS.sweepIntervalMs),
    }
    /** @type {Map<string, object>} alias → live connection record. */
    this.pool = new Map()
    /** @type {Map<string, Promise<object>>} alias → in-flight acquire. */
    this.acquiring = new Map()
    /**
     * Bash-runtime resolution in flight, keyed by alias — the same discipline
     * as {@link acquiring}, because a bash probe itself runs through `exec`
     * (which consults the bash resolution): without the in-flight guard the
     * probe's own exec would re-enter the resolver and never settle.
     *
     * @type {Map<string, Promise<object | undefined>>}
     */
    this.bashResolving = new Map()
    /**
     * Capability probes are answered once per host and then reused. Each probe
     * is one extra round trip at mount time; a mount is rare but a remount of
     * the same host is common, and a tool either exists or does not for the
     * lifetime of a session. Cleared when a record is closed so a reconnect
     * reports the host's current state.
     * @type {Map<string, Record<string, boolean|undefined>>}
     */
    this.capabilities = new Map()
    /**
     * Niubash runtime presence per alias — the fact the system-prompt
     * injection gate reads SYNCHRONOUSLY on every model step, where a remote
     * probe is impossible. Written by the three places that actually KNOW a
     * niubash runtime exists: a completed init ({@link noteNiubashPresence}
     * from the provisioner), a host entry record (read from the store, never
     * cached — the store is the authority), and a successful three-level
     * placement probe ({@link noteNiubashPresence} from win-bash.js).
     *
     * @type {Map<string, {root: string, path?: string, version?: string, releaseTag?: string, placement?: string, source: string, at: number}>}
     */
    this.niubashPresence = new Map()
    /**
     * The most recent bash-resolution verification per alias — the
     * "最近校验" fact the detect tool and the panel's status route read.
     *
     * Written by {@link noteBashVerify} (called from win-bash.js's resolver
     * and the status route's probe) after EVERY resolution attempt, hit or
     * not, so a host whose bash died between connections still shows WHY the
     * last attempt failed instead of a bare "cmd fallback". In-memory ON
     * PURPOSE: it is diagnostics, not configuration — the store schema stays
     * untouched, and a restart honestly reports "not run (in this process)".
     *
     * @type {Map<string, {ran: boolean, durationMs?: number, hit?: object, tried?: Array<object>, failures?: Array<object>, at: number}>}
     */
    this.bashVerify = new Map()
    /**
     * Niubash provisioning JOBS per alias — the single registry every deploy
     * runs through, whether it was started by the panel's init button or
     * kicked automatically after a save / a new connection.
     *
     * Why a registry instead of a bare in-flight Set: initialization is no
     * longer tied to one HTTP request. A dialog closed, a page reloaded or a
     * second dialog opened must all be able to SEE the run and its outcome,
     * so the run has to outlive the socket that started it. The registry is
     * also the one per-alias guard (at most one run per host, whichever entry
     * point got there first): two provisioners racing the same host would
     * publish two trees side by side.
     *
     * The record carries the AbortController (the cancel route's handle) and
     * is deliberately NOT what callers receive — {@link niubashJobOf} hands
     * out a plain snapshot, because serializing a controller or a promise is
     * never what a reader wanted.
     *
     * @type {Map<string, object>}
     */
    this.niubashJobs = new Map()
    /** @type {import('./remote-fs.js').RemoteFileSystem | undefined} */
    this.fs = undefined
    /**
     * Remote workspaces the user unloaded: closed for EVERY operation, in every
     * seam this plugin serves (filesystem, shell, subprocess, terminal),
     * while their SSH connection stays usable.
     *
     * It lives on the engine rather than on the filesystem router because the
     * shell and subprocess halves never look at the router, and a workspace
     * that is "off" for reading but still runs commands is not off at all.
     *
     * @type {Set<string>}
     */
    this.disabledWorkspaces = new Set()
    /**
     * Recent notable events, for the status tool and the panel.
     *
     * `ctx.logger` cannot carry these to a user: the Host installs no console
     * exporter, so `info`/`warn` land in a ring buffer nothing reads, and
     * `debug` is below every exporter's default level (see diagnostics.js).
     * The log is therefore kept here and served on demand.
     *
     * @type {Diagnostics}
     */
    this.diagnostics = options.diagnostics ?? new Diagnostics()
    /**
     * One entry per upstream workaround this process judged (see patch-projection.js).
     *
     * Kept apart from {@link Diagnostics} on purpose: the log is a bounded,
     * chronological feed where an unchanged verdict on every restart is noise,
     * while this list is a current-state table a reader can check at a glance —
     * "is any patch of ours obsolete?" must not depend on having caught an event.
     *
     * @type {Array<{id: string, probe: string, detail: string, at: number}>}
     */
    this.upstreamWorkarounds = []
    this.disposed = false
    this.sweeper = setInterval(() => { this.sweep() }, this.tuning.sweepIntervalMs)
    if (typeof this.sweeper.unref === 'function') this.sweeper.unref()
  }

  /**
   * Remember the filesystem backend so mount/unmount can invalidate its caches.
   *
   * @param {import('./remote-fs.js').RemoteFileSystem} fs - the mounted backend.
   */
  attachFileSystem (fs) {
    this.fs = fs
  }

  /**
   * Take the detached-workspace set from the store.
   *
   * @param {Iterable<string>} workspacePaths - canonical `ssh://` paths to disable.
   * @returns {void}
   */
  setDisabledWorkspaces (workspacePaths) {
    this.disabledWorkspaces = new Set(workspacePaths)
    // Detaching or re-enabling a workspace changes what the alias serves, so
    // any cached metadata under it must not survive the switch.
    for (const path of this.disabledWorkspaces) this.fs?.invalidateWorkspace?.(path)
  }

  /**
   * Mark one remote workspace detached, or lift the mark.
   *
   * @param {string} workspacePath - canonical `ssh://` path.
   * @param {boolean} disabled - true to detach, false to re-enable.
   * @returns {void}
   */
  markWorkspaceDisabled (workspacePath, disabled) {
    const target = String(workspacePath)
    if (disabled === true) this.disabledWorkspaces.add(target)
    else this.disabledWorkspaces.delete(target)
    this.fs?.invalidateWorkspace?.(target)
  }

  /**
   * Whether a remote target lies inside a detached workspace.
   *
   * @param {string} alias - host alias.
   * @param {string} remotePath - remote absolute path.
   * @returns {boolean} true when the target must be refused.
   */
  isDisabledTarget (alias, remotePath) {
    if (this.disabledWorkspaces.size === 0) return false
    return isInsideAnyRemoteWorkspace(this.disabledWorkspaces, alias, normalizeRemotePath(remotePath))
  }

  /**
   * Record the fate of one upstream workaround.
   *
   * The workaround modules cannot reach a user themselves — `ctx.logger` goes to
   * a ring buffer nothing reads in this deployment — so their verdict is kept
   * here, where `ssh_workspace_status` and the panel's status route serve it.
   *
   * @param {string} id - stable workaround id (e.g. `UPSTREAM-1-…`).
   * @param {{probe: string, detail: string}} verdict - the module's own judgement.
   * @returns {void}
   */
  noteUpstreamWorkaround (id, verdict) {
    const probe = String(verdict?.probe ?? '')
    this.upstreamWorkarounds.push({
      id: String(id),
      probe,
      detail: String(verdict?.detail ?? ''),
      at: Date.now(),
    })
    // Only the states that demand action get an event: `broken`/`pending`/
    // `already` are the normal case on every real startup, and logging them
    // would push the one that matters out of the bounded ring.
    if (probe === 'fixed') {
      this.diagnostics.record(KINDS.upstream, `${id}: no longer needed — delete it (${verdict?.detail ?? ''})`)
    } else if (probe === 'unprobeable') {
      this.diagnostics.record(KINDS.upstream, `${id}: cannot judge this Host, re-check after the next upgrade (${verdict?.detail ?? ''})`)
    }
  }

  /**
   * Refuse a target inside a detached workspace.
   *
   * @param {string} alias - host alias.
   * @param {string} remotePath - remote absolute path.
   * @returns {void}
   * @throws {Error} when the target is inside a detached workspace.
   */
  assertNotDisabled (alias, remotePath) {
    if (!this.isDisabledTarget(alias, remotePath)) return
    throw new Error(`cannot access ssh://${alias}${normalizeRemotePath(remotePath)}: the remote workspace is detached (re-enable it in the panel or with ssh_workspace_enable)`)
  }

  /** Drop every pooled connection and stop the sweeper. */
  dispose () {
    this.disposed = true
    clearInterval(this.sweeper)
    // A provisioning job holds channels on THIS engine's connections; tearing
    // the pool down underneath it would only make it fail in a confusing way.
    // Settle it as cancelled FIRST (the same synchronous settle cancel uses),
    // then abort: the teardown cannot outlive the engine, and a late rejection
    // from the provisioner cannot rewrite the verdict.
    for (const job of this.niubashJobs.values()) {
      if (job.running !== true) continue
      this.#settleNiubashJob(job, { running: false, ok: false, cancelled: true, error: undefined })
      job.controller.abort(new Error('the engine was disposed'))
    }
    for (const [alias, record] of this.pool) this.closeRecord(alias, record)
    this.pool.clear()
  }

  /** Close connections idle beyond the configured threshold. */
  sweep () {
    const cutoff = Date.now() - this.tuning.idleTimeoutMs
    for (const [alias, record] of [...this.pool]) {
      if (record.inFlight === 0 && record.holds === 0 && record.idleAt < cutoff) this.closeRecord(alias, record)
    }
  }

  /**
   * Close one pooled record, leaving any replacement record alone.
   *
   * @param {string} alias - host alias.
   * @param {object} record - the record to close.
   */
  closeRecord (alias, record) {
    // Whether this record was the live one decides both the pool update and
    // whether the close is worth reporting: a record replaced by a reconnect
    // was already reported, and a half-built record from a failed connect is
    // the failure itself rather than a disconnect after one.
    const wasLive = this.pool.get(alias) === record
    if (wasLive) this.pool.delete(alias)
    // A new connection means the host may have changed underneath us (a
    // package installed, a tool removed), so the cached probe no longer holds.
    this.capabilities.delete(alias)
    // A resolution still in flight belongs to the dying record: dropping the
    // entry lets the next caller resolve against the fresh one.
    this.bashResolving.delete(alias)
    if (wasLive && record.broken === true) {
      this.diagnostics.record(KINDS.disconnect, 'connection closed after a transport error', { alias })
    }
    try { record.sftp?.end?.() } catch { /* channel already gone */ }
    try { record.streamSftp?.end?.() } catch { /* channel already gone */ }
    try { record.client.end() } catch { /* socket already gone */ }
  }

  /**
   * Drop the pooled connection for an alias because its configuration
   * changed; the next operation reconnects with the new record.
   *
   * @param {string} alias - host alias.
   */
  forget (alias) {
    const record = this.pool.get(alias)
    if (record !== undefined) this.closeRecord(alias, record)
  }

  /**
   * Build the ssh2 connect configuration for one host record.
   *
   * @param {object} resolved - a descriptor from {@link HostStore#resolve}.
   * @returns {object} ssh2 `ConnectConfig`.
   * @throws {Error} when key auth names a missing or unreadable key.
   */
  connectConfig (resolved) {
    /** @type {Record<string, unknown>} */
    const config = {
      host: resolved.host,
      port: resolved.port,
      username: resolved.user,
      readyTimeout: this.tuning.connectTimeoutMs,
      keepaliveInterval: this.tuning.keepaliveIntervalMs,
      keepaliveCountMax: 3,
      tryKeyboard: true,
    }
    // Opt-in transport flags. `compress` trades CPU for bandwidth on a slow
    // link and is a genuine connection-level ssh2 option. `agentForward` is
    // deliberately NOT set here: ssh2 reads a connect-level `agentForward` as
    // a connection-wide permission that (a) hard-throws at connect time when
    // the connection carries no agent — which key/password auth does not, so
    // checking the box used to break every connection, SFTP browsing included
    // — and (b) would otherwise request forwarding on every channel, the
    // read-only SFTP path included. Forwarding belongs to the command
    // channels: the wish is stored on the pooled record and the exec/shell
    // open sites express it per channel (see channelExecOptions).
    if (resolved.compress === true) config.compress = true
    const auth = resolved.auth ?? { kind: 'agent' }
    if (auth.kind === 'password') {
      if (typeof auth.password !== 'string' || auth.password === '') {
        throw new Error(`host ${JSON.stringify(resolved.alias)} uses password auth but the store holds no password`)
      }
      config.password = auth.password
    } else if (auth.kind === 'agent') {
      const agentPath = resolveAgentPath(auth.agentPath)
      if (agentPath === undefined) {
        throw new Error(`host ${JSON.stringify(resolved.alias)} uses agent auth but no ssh-agent is available (set SSH_AUTH_SOCK or configure an agent path)`)
      }
      config.agent = agentPath
    } else {
      const keyPath = expandHome(auth.keyPath ?? '')
      if (keyPath === '' || !existsSync(keyPath)) {
        throw new Error(`host ${JSON.stringify(resolved.alias)}: private key not found at ${JSON.stringify(auth.keyPath ?? '(unset)')}`)
      }
      config.privateKey = readFileSync(keyPath, 'utf8')
      if (typeof auth.passphrase === 'string' && auth.passphrase !== '') config.passphrase = auth.passphrase
    }
    // A forwarding host needs an agent ON the connection for the per-channel
    // request to have anything to forward (ssh2 ignores the channel flag
    // without one). Agent auth above already configured the path; for
    // key/password auth, probe the environment and attach one when it exists —
    // the configured key/password stays the first auth method ssh2 offers, so
    // the auth kind is untouched. No local agent means forwarding stays inert,
    // never an error: the connection itself must still work.
    if (resolved.agentForward === true && config.agent === undefined) {
      const agentPath = resolveAgentPath()
      if (agentPath !== undefined) config.agent = agentPath
    }
    return config
  }

  /**
   * Build the host-key verifier for one host: trust on first use, then pin.
   *
   * ssh2 hands the verifier the server's raw public key blob during the
   * handshake and honours a synchronous boolean. The first key seen for an
   * alias is recorded (alias, host, key type, SHA256 fingerprint) in the
   * shared store and accepted; afterwards only the same fingerprint is
   * accepted, anything else refuses the connection with both fingerprints in
   * the message. A verifier that returns false makes the handshake fail, and
   * the detail is stashed on `state` for the connect failure to report.
   *
   * The `pin` switch exists for DRAFT connections (`withDraftSftp`): the
   * editor's test button and the create-mode directory picker connect with
   * form values for a host that may never be saved. Such a probe still
   * VERIFIES against an existing record (a known-changed key must be flagged
   * in the browse flow too, where the mismatch recovery lives), but it never
   * WRITES one — a probe for a host the user renames or abandons would leave
   * an orphan pin in the shared dsh-ssh.json that other SSH tools read, and
   * the first real connect after a save TOFUs anyway, so pinning early buys
   * nothing. No record + draft = trust for this handshake only.
   *
   * @param {object} resolved - a descriptor from {@link HostStore#resolve}.
   * @param {{mismatch?: {recorded: object, presented: object}}} state - per-connect state.
   * @param {boolean} [pin] - record new keys (default true; drafts pass false).
   * @returns {(key: Buffer) => boolean} the verifier.
   */
  #makeHostKeyVerifier (resolved, state, pin = true) {
    return makeHostKeyVerifier(this, resolved, state, pin)
  }

  /**
   * Connect (or reuse) the pooled connection for an alias.
   *
   * @param {string} alias - host alias.
   * @returns {Promise<object>} the live connection record.
   */
  async acquire (alias) {
    if (this.disposed) throw new Error('ssh-workspace engine is disposed')
    const existing = this.pool.get(alias)
    if (existing !== undefined && !existing.broken) return existing
    if (existing !== undefined) this.closeRecord(alias, existing)
    const pending = this.acquiring.get(alias)
    if (pending !== undefined) return await pending
    const task = this.#connect(alias)
    this.acquiring.set(alias, task)
    try {
      const record = await task
      // A NEWLY established connection is the auto-deploy compensation path:
      // a win host whose save-time kick failed (the host was unreachable
      // then) gets exactly one background retry per connection. Fire-and-
      // forget — the mount flow must not wait on a download/upload cycle
      // (see kickNiubashAutoDeploy for the gate and the shared guard).
      this.kickNiubashAutoDeploy(alias)
      return record
    } finally {
      if (this.acquiring.get(alias) === task) this.acquiring.delete(alias)
    }
  }

  /**
   * Establish one new connection plus its SFTP channel.
   *
   * @param {string} alias - host alias.
   * @returns {Promise<object>} the new record.
   */
  async #connect (alias) {
    const resolved = this.store.resolve(alias)
    const config = this.connectConfig(resolved)
    // Host keys are verified below; a mismatch is recorded here because the
    // transport error ssh2 raises for a refused key cannot carry the details.
    const hostKey = { mismatch: undefined }
    config.hostVerifier = this.#makeHostKeyVerifier(resolved, hostKey)
    const client = await this.#handshake(alias, resolved, config, hostKey)

    /** @type {object} */
    // `holds` counts long-lived consumers (open port forwards): the sweeper
    // must keep the connection while any hold remains, though ordinary
    // operations continue to track their own in-flight windows.
    // `agentForward` mirrors the host's forwarding wish so every command
    // channel opened later can request it (see channelExecOptions); the
    // SFTP channels are opened below without it, on purpose.
    // `dialect` caches the COMMAND dialect consumers dispatch on (`posix`
    // when a win host has a usable bash, `cmd` otherwise); `loginDialect`
    // caches the raw login-shell fact the probe establishes, and `bash` the
    // verified bash resolution (`null` = resolved, none found). All three
    // die with the record so a reconnect re-derives them. `resolvingBash`
    // marks a resolution in flight on THIS record so exec can consult the
    // cache instead of the (in-flight) resolver it would deadlock on.
    const record = { alias, client, sftp: undefined, streamSftp: undefined, idleAt: Date.now(), inFlight: 0, holds: 0, broken: false, agentForward: resolved.agentForward === true, dialect: undefined, loginDialect: undefined, bash: undefined, resolvingBash: false }
    client.on('error', () => { record.broken = true })
    client.on('close', () => { record.broken = true })
    try {
      record.sftp = await new Promise((resolve, reject) => {
        client.sftp((error, sftp) => {
          if (error !== undefined && error !== null) reject(error)
          else resolve(sftp)
        })
      })
    } catch (error) {
      this.closeRecord(alias, record)
      throw new Error(`host ${JSON.stringify(alias)}: could not open an SFTP channel: ${error instanceof Error ? error.message : String(error)}. The SSH connection itself worked, so the server most likely does not enable the sftp subsystem — check "Subsystem sftp" (e.g. internal-sftp) in the host's sshd_config`)
    }
    this.pool.set(alias, record)
    this.logger?.info?.(`ssh-workspace: connected to ${alias} (${resolved.user}@${resolved.host}:${resolved.port})`)
    this.diagnostics.record(KINDS.connect, `connected to ${resolved.user}@${resolved.host}:${resolved.port}`, { alias })
    return record
  }

  /**
   * Run one ssh2 handshake to a resolved (or draft-shaped) descriptor.
   *
   * The whole `connect → ready` lifecycle lives here so the pooled path
   * ({@link #connect}) and the ephemeral draft path ({@link withDraftSftp})
   * cannot drift apart on the details that matter: the settled flag, the
   * error listener that stays attached past the handshake, the
   * keyboard-interactive answer, and the host-key refusal outranking every
   * other failure. Failures are recorded under KINDS.error for both paths —
   * a draft probe failing is exactly what `ssh_workspace_status` is for.
   *
   * @param {string} alias - host alias (a draft's alias works too).
   * @param {object} resolved - the descriptor being dialled.
   * @param {object} config - the ssh2 ConnectConfig (carries `hostVerifier`).
   * @param {{mismatch?: object}} hostKey - per-connect mismatch slot.
   * @returns {Promise<object>} the connected ssh2 client.
   */
  async #handshake (alias, resolved, config, hostKey) {
    return await new Promise((resolve, reject) => {
      const candidate = new Client()
      let settled = false
      // A failed connect is recorded like any other status transition, under
      // its own KINDS.error (not KINDS.connect, which means "a connection now
      // exists"). KINDS stays a closed set; both status surfaces serve the log
      // unfiltered, so a new kind needs no consumer change — the minimal
      // invasive choice vs. squeezing a failure into the success kind. The
      // message names the alias and the classified kind so "what is wrong with
      // this host" is answerable from ssh_workspace_status alone, without
      // decoding ssh2's raw error inside the thrown message.
      const recordFailure = (kind) => {
        this.diagnostics.record(KINDS.error, `connect failed (${kind}): host ${JSON.stringify(alias)} (${resolved.user}@${resolved.host}:${resolved.port})`, { alias })
      }
      const fail = (error) => {
        if (settled) return
        settled = true
        try { candidate.destroy() } catch { /* already closed */ }
        // The host-key refusal outranks every other failure and its message is
        // built verbatim by hostKeyMismatchError (both fingerprints + advice);
        // enrichConnectError must never wrap or replace it.
        if (hostKey.mismatch !== undefined) {
          recordFailure('hostkey')
          reject(hostKeyMismatchError(alias, resolved, hostKey.mismatch, error))
          return
        }
        // Everything else gets the standard enrichment: host, endpoint,
        // classified summary, actionable hint, raw error as `cause`.
        const cause = error instanceof Error ? error : new Error(String(error))
        const enriched = enrichConnectError(alias, resolved, cause, this.tuning.connectTimeoutMs)
        recordFailure(enriched.kind)
        reject(enriched)
      }
      candidate.once('ready', () => {
        if (settled) return
        settled = true
        resolve(candidate)
      })
      candidate.on('keyboard-interactive', (name, instructions, lang, prompts, finish) => {
        // Password auth can arrive as a keyboard-interactive challenge; answer
        // it only when the configured password clearly matches the prompt.
        if (config.password !== undefined && prompts.length > 0 && prompts.every(prompt => /password/iu.test(prompt.prompt))) {
          finish(prompts.map(() => config.password))
          return
        }
        fail(new Error(`authentication failed (keyboard-interactive): ${prompts.map(prompt => prompt.prompt.trim()).join(', ') || 'unsupported challenge'}`))
      })
      // Keep an error listener attached past the handshake: ssh2 may emit a
      // second 'error' after the once-listener is consumed.
      candidate.on('error', fail)
      try {
        candidate.connect(config)
      } catch (error) {
        fail(error)
      }
    })
  }

  /**
   * Run one SFTP operation over an EPHEMERAL connection built from a draft
   * host descriptor — the editor's test button and the create-mode directory
   * picker, which connect with form values for a host that may not be saved.
   *
   * Deliberately unlike {@link withSftp} in three ways, each load-bearing:
   *
   * - **Never touches the pool.** A draft carrying the alias of an already
   *   saved host may name DIFFERENT credentials or a different machine; going
   *   through `acquire()` would reuse or evict the user's pooled connection
   *   based on unverified form input. The handshake below opens its own ssh2
   *   client and always closes it, whatever the operation outcome.
   * - **Verifies but never pins host keys** (`#makeHostKeyVerifier(…, false)`):
   *   an existing TOFU record for the alias is still enforced — a known-changed
   *   key must be flagged in the browse flow too, where the in-place recovery
   *   lives — but no record is written, so probing never litters the shared
   *   dsh-ssh.json with pins for hosts that are renamed or never saved. The
   *   first real connect after a save TOFUs as usual.
   * - **The draft's secrets stay in memory.** They arrive in the request body,
   *   feed `connectConfig`, and die with the client; nothing about a draft is
   *   ever persisted.
   *
   * @param {object} resolved - a draft descriptor shaped like a
   *   {@link HostStore#resolve} result (`alias`/`host`/`port`/`user`/`auth`/…).
   * @param {(sftp: any) => Promise<T>} operation - the work.
   * @template T
   * @returns {Promise<T>} the operation result.
   */
  async withDraftSftp (resolved, operation) {
    const config = this.connectConfig(resolved)
    const hostKey = { mismatch: undefined }
    config.hostVerifier = this.#makeHostKeyVerifier(resolved, hostKey, false)
    const client = await this.#handshake(resolved.alias, resolved, config, hostKey)
    let sftp
    try {
      sftp = await new Promise((resolve, reject) => {
        client.sftp((error, channel) => {
          if (error !== undefined && error !== null) reject(error)
          else resolve(channel)
        })
      })
    } catch (error) {
      try { client.end() } catch { /* socket already gone */ }
      // Same wording as the pooled path minus the pool talk: the handshake
      // succeeded, so a dead SFTP channel is an sshd-config question.
      throw new Error(`host ${JSON.stringify(resolved.alias)}: could not open an SFTP channel: ${error instanceof Error ? error.message : String(error)}. The SSH connection itself worked, so the server most likely does not enable the sftp subsystem — check "Subsystem sftp" (e.g. internal-sftp) in the host's sshd_config`)
    }
    try {
      // The operation's own errors surface verbatim (a "no such file" must not
      // grow an "SFTP channel failed" prefix); the handshake — and with it the
      // host-key refusal — settled above, so nothing here can be a mismatch.
      return await operation(sftp)
    } finally {
      try { client.end() } catch { /* socket already gone */ }
    }
  }

  /**
   * Run one SFTP operation against a live connection, reconnecting once when
   * the connection turns out to be broken.
   *
   * @template T
   * @param {string} alias - host alias.
   * @param {(sftp: any, record: object) => Promise<T>} operation - the work.
   * @returns {Promise<T>} the operation result.
   */
  async withSftp (alias, operation) {
    let lastError
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const record = await this.acquire(alias)
      record.idleAt = Date.now()
      record.inFlight += 1
      try {
        return await operation(record.sftp, record)
      } catch (error) {
        lastError = error
        // Replay only when the transport itself died: a logic error on a
        // healthy connection must surface, never be retried.
        if (!record.broken) throw error
        // Close first, then report the retry: the log is read oldest-first, so
        // recording "reconnecting" before the disconnect it follows would show
        // the two events out of order.
        this.closeRecord(alias, record)
        this.diagnostics.record(KINDS.reconnect, `reconnecting after a transport error: ${error instanceof Error ? error.message : String(error)}`, { alias })
      } finally {
        record.inFlight -= 1
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError))
  }

  /**
   * The record's dedicated SFTP channel for streaming reads, opened lazily.
   *
   * A long sequential read on the shared channel makes every other operation
   * on the connection — stats, listings, the change watcher — queue behind
   * it; a second channel keeps them responsive while a large file streams.
   * A channel that cannot be opened degrades to the shared one, and a stream
   * channel that closes on its own is dropped so the next reader reopens it:
   * a stream must never fail because the second channel is unavailable.
   *
   * @param {object} record - a live pooled connection record.
   * @returns {Promise<any>} the streaming SFTP channel.
   */
  async streamChannel (record) {
    if (record.streamSftp !== undefined) return record.streamSftp
    let channel
    try {
      channel = await new Promise((resolve, reject) => {
        record.client.sftp((error, sftp) => {
          if (error !== undefined && error !== null) reject(error)
          else resolve(sftp)
        })
      })
    } catch {
      // Degrading is correct (a stream must never fail for want of a second
      // channel) but it is not silent: shared-channel contention is exactly the
      // symptom a user would otherwise report as "large files are slow".
      this.diagnostics.record(KINDS.degraded, 'stream channel unavailable; large reads share the main SFTP channel', { alias: record.alias })
      return record.sftp
    }
    channel.on?.('close', () => {
      if (record.streamSftp === channel) record.streamSftp = undefined
    })
    record.streamSftp = channel
    return channel
  }

  /**
   * Remote paths that are writable scratch space for atomic publication.
   *
   * `/tmp` is the POSIX convention and is what the local backend's own
   * writable-root policy already names, so the same staging strategy works on
   * both sides of the seam.
   */
  static get stagingRoot () {
    return '/tmp'
  }

  /**
   * The remote login shell's RAW dialect for one host, from the entry's
   * pinned `os` when it records one, else probed once per connection and
   * cached on the pooled record.
   *
   * This is the fact about the LOGIN shell — `cmd.exe` on a Windows OpenSSH
   * host — before any bash dispatch is applied. `remoteDialect` answers the
   * COMMAND dialect consumers dispatch on (POSIX when a win host has a
   * usable bash), and it needs this fact for unpinned hosts, so it lives on
   * its own method: the bash probe itself runs through `exec`, which must
   * not consult the bash resolution it is part of, or the two lookups would
   * recurse into each other. The probe asks the login shell itself to expand
   * `%COMSPEC%`: cmd replaces it with the executable's Windows path, while a
   * POSIX shell echoes the literal text back (PowerShell would too).
   * This fact is also the gate in front of the bash rungs: a posix answer
   * ends the bash resolution before `resolveWinBash` is reached, so the
   * cmd-syntax detection spellings never reach a POSIX shell (see
   * {@link remoteBash}).
   *
   * Everything unexpected — a probe failure, an oddly answering shell —
   * degrades to `posix`, the historical behavior. The probe never throws and
   * never breaks the exec channel.
   *
   * A host entry that pins `os` skips the probe entirely: `win` answers
   * `cmd` and `mac` / `linux` answer `posix` without a round trip. The
   * answer dies with the record: a reconnect re-derives it.
   *
   * @param {string} alias - host alias.
   * @param {object} [options] - probe options.
   * @param {AbortSignal} [options.signal] - caller cancellation.
   * @returns {Promise<'posix'|'cmd'>} the login shell's dialect.
   */
  async loginDialect (alias, options = {}) {
    const record = await this.acquire(alias)
    if (record.loginDialect !== undefined) return record.loginDialect
    // A pinned OS is authoritative (entry() already degrades to undefined on
    // store-read failures, so this cannot throw).
    const os = this.store.entry(alias)?.os
    if (os === 'win' || os === 'mac' || os === 'linux') {
      record.loginDialect = os === 'win' ? 'cmd' : 'posix'
      return record.loginDialect
    }
    let dialect = 'posix'
    try {
      const outcome = await this.#runRaw(alias, 'echo %COMSPEC%', { timeoutMs: 15_000, signal: options.signal })
      const value = outcome.stdout.trim()
      if (outcome.success === true && value !== '' && !value.includes('%COMSPEC%') && WINDOWS_PATH_RE.test(value)) dialect = 'cmd'
    } catch { /* fallback below */ }
    record.loginDialect = dialect
    return dialect
  }

  /**
   * The verified POSIX bash runtime for one host, when it has one.
   *
   * Windows-type hosts (pinned `os: 'win'`, or a login shell probed as cmd)
   * dispatch POSIX — and can run the whole POSIX script machinery — when a
   * usable bash exists. Resolution runs three explicit rungs, each verified
   * by real execution (`<bash> --version`): the entry's pinned `bashPath`,
   * the provisioned payload (`bashProvisioned`, deployed by
   * `ssh_workspace_bash` action=provision), then detection over well-known
   * install locations plus the remote PATH with the WSL launcher spellings
   * excluded (see win-bash.js) — and it runs ONLY for a cmd login shell: the
   * login-shell fact (see {@link loginDialect}) gates the rungs, so a POSIX
   * host (pinned mac/linux, or a probed posix login shell) resolves to none
   * without any probing and the cmd-syntax probe spellings never reach it.
   *
   * The answer is cached on the pooled record (`null` marks "resolved, none
   * found") and dies with it, like the dialect cache; an in-flight
   * resolution is shared per alias because the probe's own execs consult
   * this method (see {@link bashResolving}).
   *
   * @param {string} alias - host alias.
   * @param {object} [options] - resolution options.
   * @param {AbortSignal} [options.signal] - caller cancellation.
   * @param {boolean} [options.refresh] - ignore the cached answer and
   *   resolve again (the bash tool's explicit detect action).
   * @returns {Promise<{path: string, source: 'pinned'|'provisioned'|'detected', version?: string, prefix?: string} | undefined>}
   *   the verified bash, or undefined when the host has none (cmd fallback).
   */
  async remoteBash (alias, options = {}) {
    const record = await this.acquire(alias)
    if (options.refresh === true) record.bash = undefined
    if (record.bash !== undefined) return record.bash ?? undefined
    const pending = this.bashResolving.get(alias)
    if (pending !== undefined) return await pending
    const task = this.#resolveAndCacheBash(alias, options)
    this.bashResolving.set(alias, task)
    try {
      return await task
    } finally {
      if (this.bashResolving.get(alias) === task) this.bashResolving.delete(alias)
    }
  }

  /**
   * Resolve the bash once, cache the outcome on the record, and hand the
   * same value back to the caller.
   *
   * The login shell gates the rungs (see {@link loginDialect}): a posix
   * login shell resolves to none before `resolveWinBash` is ever reached, so
   * the cmd-syntax probe spellings never reach its shell; only a cmd login
   * shell pays the three-rung resolution. The gate runs inside the
   * {@link bashResolving} in-flight window, so concurrent callers share one
   * probe.
   *
   * An unexpected resolver failure is degraded to "no bash" WITH a
   * diagnostics entry rather than thrown: a broken probe must not fail every
   * command on the host, and caching the degraded answer keeps the failure
   * from re-probing on every call.
   *
   * @param {string} alias - host alias.
   * @param {object} options - forwarded to the rungs.
   * @returns {Promise<object | undefined>} the resolution (undefined = none).
   */
  async #resolveAndCacheBash (alias, options) {
    const record = await this.acquire(alias)
    // The in-flight mark is what lets exec consult the (still unset) cache
    // instead of re-entering this resolution through the shared task. The
    // token guards the write-back: a cache invalidation that lands mid-flight
    // (a provision finishing while a detection probe was running) must not
    // have its cleared slot overwritten by the stale answer.
    const token = { generation: Date.now() }
    record.resolvingBashToken = token
    record.resolvingBash = true
    /** @type {object | undefined} */
    let bash
    try {
      // The LOGIN shell gates the rungs. The cmd-syntax spellings these rungs
      // speak (`if exist`, `where bash`) are syntax errors under a POSIX
      // login shell — probing one would parse nothing and cache a `cmd`
      // command dialect for a POSIX host — so a posix login shell resolves
      // to none without any probing. A pinned `os: 'win'` short-circuits
      // loginDialect to `cmd` without a round trip; an unpinned host pays
      // the one `echo %COMSPEC%` probe, shared under this in-flight window.
      // loginDialect itself never throws (a failed probe degrades to posix)
      // and runs through #runRaw, so it cannot re-enter this resolution.
      bash = await this.loginDialect(alias, { signal: options.signal }) === 'cmd'
        ? await resolveWinBash(this, alias, {
            entry: this.store.entry(alias),
            // Mounted project roots feed the niubash `project` placement
            // probe (level 1 of the load-path convention). SFTP spellings
            // (`/D:/code`) become the Windows spellings the cmd sweep needs.
            projectRoots: this.#projectRootsOf(alias),
            signal: options.signal,
          })
        : undefined
    } catch (error) {
      this.diagnostics.record(KINDS.degraded, `bash resolution failed; dispatching cmd (${error instanceof Error ? error.message : String(error)})`, { alias })
    } finally {
      if (record.resolvingBashToken === token) record.resolvingBash = false
    }
    if (record.resolvingBashToken === token) record.bash = bash ?? null
    return bash
  }

  /**
   * The project workspaces mounted from one host, as Windows spellings —
   * the niubash `project` placement bases (load-path level 1).
   *
   * Reads the filesystem router's served roots (`ssh://alias/<remote>`),
   * keeps this host's, and flips each remote path into the backslashed
   * Windows spelling a cmd `if exist` sweep needs (`/D:/code` → `D:\code`,
   * via {@link windowsRemotePath}). Never throws: a router that is not
   * attached (headless plugin load) simply means no project placements.
   *
   * @param {string} alias - host alias.
   * @returns {string[]} mounted project roots, most relevant first.
   */
  #projectRootsOf (alias) {
    const roots = this.fs?.listRoots?.()
    if (!Array.isArray(roots)) return []
    const prefix = `ssh://${alias}/`
    return roots
      .filter(path => typeof path === 'string' && path.startsWith(prefix))
      .map(path => windowsRemotePath(path.slice(prefix.length)))
  }

  /**
   * The remote login shell's command dialect for one host — the value every
   * dispatch site branches on.
   *
   * POSIX hosts (pinned mac/linux, or a probed POSIX login shell) answer
   * `posix` directly — the login-shell fact is consulted before the bash
   * rungs (see {@link remoteBash}), so an unpinned POSIX host never sees a
   * cmd-syntax probe. A win host (pinned `win`, or a probed cmd login shell)
   * answers `posix` when a usable POSIX bash exists on it (pinned,
   * provisioned, or detected — see {@link remoteBash}) and `cmd` otherwise;
   * the cmd answer is the unchanged historical fallback. The shape is the
   * original closed set `'posix' | 'cmd'`, so every consumer — store docs,
   * tests, scripts — keeps its assumptions.
   *
   * The answer dies with the record: a reconnect re-derives it, the same way
   * the capability cache is cleared.
   *
   * @param {string} alias - host alias.
   * @param {object} [options] - probe options.
   * @param {AbortSignal} [options.signal] - caller cancellation.
   * @returns {Promise<'posix'|'cmd'>} the host's command dialect.
   */
  async remoteDialect (alias, options = {}) {
    const record = await this.acquire(alias)
    if (record.dialect !== undefined) return record.dialect
    // A pinned POSIX OS is authoritative without any round trip.
    const os = this.store.entry(alias)?.os
    if (os === 'mac' || os === 'linux') {
      record.dialect = 'posix'
      return record.dialect
    }
    // The LOGIN shell gates the rest: a POSIX login shell dispatches POSIX
    // itself, and no bash resolution may run — let alone probe — for it.
    // Consulting the login fact here is what keeps `record.bash = null` (a
    // bash-less POSIX host) from being misread as "a cmd host without bash",
    // the regression this gate exists for. Pinned `win` answers `cmd` from
    // loginDialect without a round trip; a probed cmd login shell has
    // already paid its probe there.
    if (await this.loginDialect(alias, { signal: options.signal }) === 'posix') {
      record.dialect = 'posix'
      return record.dialect
    }
    // win (pinned or probed cmd): POSIX when a bash answers, cmd otherwise.
    const bash = await this.remoteBash(alias, options)
    record.dialect = bash !== undefined ? 'posix' : 'cmd'
    return record.dialect
  }

  /**
   * Drop the per-record dialect / bash caches for one alias, so the next
   * dispatch re-derives them.
   *
   * The provisioner calls this after a successful deployment; the live
   * connection then answers POSIX on the very next command without waiting
   * for a reconnect. Unlike {@link forget} it keeps the connection (and
   * every channel on it) alive.
   *
   * @param {string} alias - host alias.
   * @returns {void}
   */
  forgetDialectCaches (alias) {
    const record = this.pool.get(alias)
    if (record === undefined) return
    record.dialect = undefined
    record.loginDialect = undefined
    record.bash = undefined
    // An in-flight resolution loses its write-back slot (its token no longer
    // matches) and its shared-task entry, so the next caller re-resolves
    // against the fresh state instead of awaiting a stale answer.
    record.resolvingBashToken = undefined
    record.resolvingBash = false
    this.bashResolving.delete(alias)
  }

  /**
   * Record a verified niubash runtime on one host — the fact the injection
   * gate ({@link ../lib/guidance.js}) needs synchronously.
   *
   * Writers: the provisioner after a completed init (strongest fact), and
   * win-bash.js after a three-level placement probe proved the tree live.
   * The host-entry record is NOT routed through here — it is read straight
   * from the store (the durable authority) at gate time.
   *
   * @param {string} alias - host alias.
   * @param {object} info - the presence fact (`root`, `version`, `placement`, …).
   * @returns {void}
   */
  noteNiubashPresence (alias, info) {
    this.niubashPresence.set(alias, { ...info, at: Date.now() })
  }

  /**
   * The cached niubash presence for one host, or undefined.
   *
   * @param {string} alias - host alias.
   * @returns {object | undefined} the cached fact.
   */
  niubashPresenceOf (alias) {
    return this.niubashPresence.get(alias)
  }

  /**
   * Record the most recent bash-resolution verification for one host.
   *
   * Every resolution attempt reports here — hits, candidate failures and the
   * nothing-found verdict alike — so the detect tool's `verify` field and the
   * status route's `lastVerify` can both answer "did the bash actually run,
   * and if not, why". Mirrors {@link noteNiubashPresence}'s discipline: an
   * in-memory fact stamped with its arrival time, never a store write.
   *
   * @param {string} alias - host alias.
   * @param {object} info - the verification summary (`ran`, `hit`,
   *   `tried`, `failures`, `durationMs`).
   * @returns {void}
   */
  noteBashVerify (alias, info) {
    this.bashVerify.set(alias, { ...info, at: Date.now() })
  }

  /**
   * The most recent bash verification for one host, or undefined when this
   * process has never resolved that host's bash.
   *
   * @param {string} alias - host alias.
   * @returns {object | undefined} the cached summary.
   */
  bashVerifyOf (alias) {
    return this.bashVerify.get(alias)
  }

  /**
   * One job record as a plain JSON-safe snapshot.
   *
   * The registry entry owns an AbortController and a promise; neither may
   * leave this module (a controller cannot be serialized, and a promise that
   * settles after the reply is worse than useless to a reader). Readers —
   * the status route, the panel, the tests — get exactly the fields below.
   *
   * @param {object | undefined} job - one registry record.
   * @returns {object | null} the snapshot, or null when there is no job.
   */
  #niubashJobSnapshot (job) {
    if (job === undefined) return null
    return {
      alias: job.alias,
      // 'manual' (the dialog) or 'auto' (save / new connection); the panel
      // uses it to word the toast, and nothing branches on it.
      source: job.source,
      running: job.running === true,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt ?? null,
      placement: job.placement,
      // The resolved absolute target root when the caller supplied one (a
      // project / custom placement); null for the user-directory default,
      // whose root the provisioner resolves remotely.
      installRoot: job.installRoot ?? null,
      ok: job.ok === true,
      cancelled: job.cancelled === true,
      error: job.error ?? null,
      result: job.result ?? null,
    }
  }

  /**
   * The current (or most recent) Niubash job for one host, as a snapshot.
   *
   * A settled job stays in the registry on purpose: "what did the last
   * attempt do" is exactly what a reopened dialog has to be able to show, and
   * the next start replaces it.
   *
   * @param {string} alias - host alias.
   * @returns {object | null} the snapshot, or null when the host never ran one.
   */
  niubashJobOf (alias) {
    return this.#niubashJobSnapshot(this.niubashJobs.get(alias))
  }

  /**
   * Every job snapshot, running or settled, for the panel's background
   * progress view (the `/status` reply's `niubashJobs`).
   *
   * @returns {Array<object>} snapshots in start order.
   */
  niubashJobList () {
    return [...this.niubashJobs.values()].map(job => this.#niubashJobSnapshot(job))
  }

  /**
   * Start (or join) the ONE background Niubash provisioning for a host.
   *
   * This is the single entry point for BOTH deployment sources:
   *
   *  - the panel's「初始化 Niubash」dialog (`POST /niubash/init`), which names
   *    the placement and may force a rebuild;
   *  - the automatic kick after a save or a new connection
   *    ({@link kickNiubashAutoDeploy}), which only ever targets the user
   *    default and has its own gate in front of this call.
   *
   * The run is detached from whatever request started it: closing the dialog,
   * reloading the page or opening a second dialog cannot cancel it — only
   * {@link cancelNiubashJob} does. That is what makes the dialog closable
   * while a 33 MB upload is in flight without either abandoning the work or
   * pretending it stopped.
   *
   * At most one run per alias: a caller arriving while one is airborne
   * receives `{started: false, alreadyRunning: true}` and the SAME snapshot,
   * which is the honest answer for an idempotent "start" button (a duplicate
   * click must not deploy a second tree beside the first).
   *
   * Every run is bounded by {@link NIUBASH_JOB_TIMEOUT_MS}: a timer settles it
   * as a failure (and aborts it) if it is still airborne when the ceiling
   * passes. The e2e run's 25-minute `running: true` ghost is exactly what the
   * timer exists to prevent — a dead SSH link must not look like progress.
   *
   * Failure policy: every failure is recorded under KINDS.degraded (the one
   * channel a user can actually read in this Host — see diagnostics.js), and
   * the snapshot carries the reason for the dialog. A cancellation is not a
   * failure: it is logged, keeps `ok: false, cancelled: true`, and leaves the
   * host exactly as it was.
   *
   * @param {string} alias - host alias.
   * @param {object} [options] - job options.
   * @param {string} [options.placement] - 'project' | 'user' | 'custom'.
   * @param {string} [options.installRoot] - resolved target root (project/custom).
   * @param {boolean} [options.force] - replace an existing deployment.
   * @param {string} [options.source] - 'manual' | 'auto' (labelling only).
   * @param {number} [options.timeoutMs] - overrides {@link NIUBASH_JOB_TIMEOUT_MS}.
   *   Exists for tests (a 15-minute wait is not a test), not for callers.
   * @returns {{started: boolean, alreadyRunning: boolean, job: object | null}}
   *   whether a run was started, and the snapshot readers should render.
   */
  startNiubashJob (alias, options = {}) {
    const existing = this.niubashJobs.get(alias)
    // `running` is the guard. Cancel / timeout settle it SYNCHRONOUSLY, so a
    // host can be started again on the very next call instead of waiting for a
    // stuck provisioner promise that may never settle at all.
    if (existing !== undefined && existing.running === true) {
      return { started: false, alreadyRunning: true, job: this.#niubashJobSnapshot(existing) }
    }
    if (this.disposed) return { started: false, alreadyRunning: false, job: this.#niubashJobSnapshot(existing) }
    const placement = typeof options.placement === 'string' && options.placement !== '' ? options.placement : 'user'
    const installRoot = typeof options.installRoot === 'string' && options.installRoot !== '' ? options.installRoot : undefined
    const source = options.source === 'auto' ? 'auto' : 'manual'
    const controller = new AbortController()
    /** @type {object} */
    const job = {
      alias,
      source,
      placement,
      installRoot,
      running: true,
      startedAt: Date.now(),
      finishedAt: undefined,
      ok: false,
      cancelled: false,
      error: undefined,
      result: undefined,
      controller,
      // Internal bookkeeping: settles exactly once (`#settleNiubashJob`) and
      // carries the watchdog handle. Neither field reaches a snapshot.
      finalized: false,
      timer: undefined,
    }
    this.niubashJobs.set(alias, job)
    const timeoutMs = tuningOf(options.timeoutMs, NIUBASH_JOB_TIMEOUT_MS)
    const timer = setTimeout(() => {
      // First-wins: if the run settled a moment earlier this is a no-op.
      if (!this.#settleNiubashJob(job, {
        running: false,
        ok: false,
        cancelled: false,
        error: NIUBASH_JOB_TIMEOUT_MESSAGE,
      })) return
      const minutes = Math.max(1, Math.round(timeoutMs / 60_000))
      this.logger?.warn?.(`ssh-workspace: niubash ${source} init on ${alias} timed out after ${minutes} minute(s); the connection may be gone`)
      this.diagnostics.record(
        KINDS.degraded,
        `niubash ${source === 'auto' ? 'auto-deploy' : 'init'} timed out after ${minutes} minute(s): ${NIUBASH_JOB_TIMEOUT_MESSAGE}`,
        { alias },
      )
      // Abort AFTER settling: whatever the provisioner does next can only
      // release resources, never rewrite the verdict (the settle guard).
      controller.abort(new Error(NIUBASH_JOB_TIMEOUT_MESSAGE))
    }, timeoutMs)
    if (typeof timer.unref === 'function') timer.unref()
    job.timer = timer
    // Fire-and-forget: the HTTP reply (or the save / mount flow) must never
    // wait on a download + upload + verify cycle. Nothing awaits this promise
    // either — the snapshot's `running` flag is the whole observable surface.
    void (async () => {
      try {
        const outcome = await provisionWinBash(this, alias, {
          placement,
          ...(installRoot !== undefined ? { installRoot } : {}),
          ...(options.force === true ? { force: true } : {}),
          signal: controller.signal,
        })
        this.#settleNiubashJob(job, { running: false, ok: true, cancelled: false, error: undefined, result: outcome })
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        if (controller.signal.aborted) {
          // Cancel and timeout ALREADY settled synchronously; this late
          // rejection must not overwrite that verdict. A dispose is the one
          // abort path that did not settle yet, so it settles here as a
          // cancellation (the user's intent was "stop", not "fail").
          if (this.#settleNiubashJob(job, { running: false, ok: false, cancelled: true, error: undefined })) {
            this.logger?.warn?.(`ssh-workspace: niubash ${source} init on ${alias} cancelled (${reason})`)
          }
        } else if (this.#settleNiubashJob(job, { running: false, ok: false, cancelled: false, error: reason })) {
          this.logger?.warn?.(`ssh-workspace: niubash ${source} init on ${alias} failed (${reason}); initialize it from the panel or reconnect to retry once`)
          this.diagnostics.record(
            KINDS.degraded,
            `niubash ${source === 'auto' ? 'auto-deploy' : 'init'} failed: ${reason} (host keeps cmd dispatch; initialize from the panel or reconnect to retry once)`,
            { alias },
          )
        }
      } finally {
        // Safety net only: every branch above settles first, so this is a
        // no-op. It exists so a future edit that adds an early return cannot
        // leave a job `running: true` forever — the exact failure this round
        // is fixing.
        if (this.#settleNiubashJob(job, {
          running: false,
          ok: false,
          error: job.error ?? 'initialization ended without a result',
        })) {
          this.logger?.warn?.(`ssh-workspace: niubash ${source} init on ${alias} ended without a verdict`)
        }
      }
    })()
    return { started: true, alreadyRunning: false, job: this.#niubashJobSnapshot(job) }
  }

  /**
   * Settle one job exactly once.
   *
   * This guard is what makes "cancel settles immediately" safe. The
   * provisioner promise is detached and may notice the abort much later (an
   * SFTP write parked on a dead connection can, as the e2e run showed, never
   * notice at all); without first-wins its late `catch` / `finally` would
   * resurrect `running` or overwrite the verdict the user already saw.
   *
   * @param {object} job - one registry record.
   * @param {object} patch - the fields to settle with.
   * @returns {boolean} true when THIS call settled the job, false if already settled.
   */
  #settleNiubashJob (job, patch) {
    if (job.finalized === true) return false
    job.finalized = true
    if (job.timer !== undefined) {
      clearTimeout(job.timer)
      job.timer = undefined
    }
    Object.assign(job, patch)
    job.finishedAt = Date.now()
    return true
  }

  /**
   * Cancel the running Niubash job for a host, if any.
   *
   * The ONLY cancellation path: a request's `close` deliberately is not one
   * (see the init route). The job is settled SYNCHRONOUSLY before the abort is
   * sent, so the caller's reply (and the next `startNiubashJob`) already sees
   * `running: false` even if the provisioner is parked on an SFTP callback and
   * never reacts to the signal — the defect the e2e run found, where
   * `cancelled: true` and `running: true` were returned together.
   *
   * A host with no running job answers `cancelled: false` with the current
   * snapshot (a settled job keeps its result; a never-initialized host answers
   * null) — cancelling nothing is a no-op, not an error.
   *
   * @param {string} alias - host alias.
   * @returns {{cancelled: boolean, job: object | null}} the verdict and snapshot.
   */
  cancelNiubashJob (alias) {
    const job = this.niubashJobs.get(alias)
    if (job === undefined || job.running !== true) {
      return { cancelled: false, job: this.#niubashJobSnapshot(job) }
    }
    // `error: undefined` is the snapshot's `error: null`: a cancellation is a
    // decision, not a fault, and it must not colour the host as degraded.
    const cancelled = this.#settleNiubashJob(job, {
      running: false,
      ok: false,
      cancelled: true,
      error: undefined,
    })
    this.logger?.warn?.(`ssh-workspace: niubash ${job.source} init on ${alias} cancelled from the panel`)
    job.controller.abort(new Error('the initialization was cancelled from the panel'))
    return { cancelled, job: this.#niubashJobSnapshot(job) }
  }

  /**
   * Kick ONE background Niubash auto-deploy for a host that asked for it.
   *
   * Two callers share this entry point: the host editor's save route (after
   * the entry landed in the store) and {@link acquire} (after a NEW connection
   * is established — the compensation path for a host that was unreachable at
   * save time). Both call it fire-and-forget: this method returns
   * synchronously, the provisioning runs through {@link startNiubashJob} in
   * the background, and the HTTP response / mount flow never waits on it.
   *
   * The gate re-reads the store HERE (not just at the call sites) so the
   * verdict is one race-window wide, not two: a win host carrying
   * `niubashAutoDeploy: true` with NO `bashProvisioned` record proceeds — a
   * record that raced in (a dialog init finishing first) makes the kick stand
   * down, which is also how the "entry's recorded target outranks the
   * default" rule resolves: whatever a record names is already deployed, and
   * auto-deploy never deploys a second tree beside it. Without a record the
   * placement is the user-directory default (`placement: 'user'`, the
   * `%USERPROFILE%\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash` root the
   * provisioner resolves remotely), matching the editor checkbox's wording.
   *
   * Failure policy: one kick per connection, no retry storm. The job shares
   * ONE per-alias guard with the manual init, so a save racing a dialog can
   * never run two provisioners against the same host; a failure is recorded
   * under KINDS.degraded by the job itself, and the next NEW connection may
   * kick again (or the user initializes by hand).
   *
   * @param {string} alias - host alias.
   * @returns {boolean} true when a kick actually started (diagnostics/testing
   *   convenience only; callers ignore it).
   */
  kickNiubashAutoDeploy (alias) {
    if (this.disposed) return false
    // Already airborne — whichever entry point got there first owns the run.
    const existing = this.niubashJobs.get(alias)
    if (existing !== undefined && existing.running === true) return false
    const entry = this.store.entry(alias)
    if (entry === undefined) return false
    if (entry.os !== 'win' || entry.niubashAutoDeploy !== true) return false
    // Already initialized — the recorded target owns the deployment; a kick
    // would at best redeploy beside it. The dialog's status view is the
    // surface that answers "what is deployed where".
    if (entry.bashProvisioned !== undefined) return false
    return this.startNiubashJob(alias, { placement: 'user', source: 'auto' }).started
  }

  /**
   * Probe which optional remote tools a host actually has.
   *
   * The plugin degrades in several places when a remote tool is missing — no
   * `rg` means glob/grep cannot run, no `git` silently disables change
   * tracking, no `inotifywait` means change watching falls back to polling —
   * and without a probe the user only discovers that by hitting the failure.
   * One `command -v` sweep per host turns those into an up-front answer.
   *
   * The probe never throws: a host that cannot be reached, or a shell that
   * answers oddly, yields `undefined` per capability so the caller reports
   * "unknown" rather than a false negative.
   *
   * @param {string} alias - host alias.
   * @param {object} [options] - probe options.
   * @param {AbortSignal} [options.signal] - caller cancellation.
   * @param {boolean} [options.refresh] - ignore the cached answer.
   * @returns {Promise<Record<string, boolean|undefined>>} capability → present.
   */
  async probeCapabilities (alias, options = {}) {
    const cached = this.capabilities.get(alias)
    if (cached !== undefined && options.refresh !== true) return cached
    /** @type {Record<string, boolean|undefined>} */
    const result = { rg: undefined, git: undefined, inotifywait: undefined }
    // The presence check speaks the host's dialect too: cmd has no
    // `command -v` (`where` is its equivalent), and a POSIX probe on a cmd
    // login shell fails line by line without breaking the channel. Probing on
    // a fallback dialect that turns out to be wrong yields the usual
    // unknowns, never an error.
    const cmd = await this.remoteDialect(alias, { signal: options.signal }).catch(() => 'posix') === 'cmd'
    // One round trip: each marker is printed only when the tool resolved, so a
    // missing tool leaves its line out rather than failing the whole command.
    const script = cmd
      ? [
          '(where rg >nul 2>nul && echo rg)',
          '(where git >nul 2>nul && echo git)',
          '(where inotifywait >nul 2>nul && echo inotifywait)',
          'echo dsh-probe-done',
        ].join(' & ')
      : [
          'command -v rg >/dev/null 2>&1 && printf "rg\\n"',
          'command -v git >/dev/null 2>&1 && printf "git\\n"',
          'command -v inotifywait >/dev/null 2>&1 && printf "inotifywait\\n"',
          'printf "dsh-probe-done\\n"',
        ].join('; ')
    try {
      const outcome = await this.exec(alias, script, { timeoutMs: 15_000, signal: options.signal })
      if (outcome.success !== true && outcome.exitCode !== 0) return result
      // A run that produced no completion marker cannot be trusted to have
      // reported every capability; leave the unknowns as unknown.
      if (!outcome.stdout.includes('dsh-probe-done')) return result
      result.rg = outcome.stdout.includes('rg')
      result.git = outcome.stdout.includes('git')
      result.inotifywait = outcome.stdout.includes('inotifywait')
      // Only a fully determined answer is worth remembering: caching an all-
      // unknown result would make one bad probe permanent for the session.
      if (result.rg !== undefined || result.git !== undefined || result.inotifywait !== undefined) {
        this.capabilities.set(alias, result)
      }
      return result
    } catch {
      return result
    }
  }

  /**
   * Run one shell command on a remote host.
   *
   * The filesystem seam carries file contents; a shell is a different
   * capability, so the remote workspace uses this for commands because the
   * deployment's pwsh/bash tools always execute on the local host.
   *
   * Dispatch: when the host has a verified POSIX bash (a Windows-type host
   * with bash — see {@link remoteBash}), the caller's command is POSIX, and
   * the ONE command line the login shell (cmd.exe) sees is only the
   * launcher: `"bash" -s`, with the caller's POSIX command (plus a
   * dialect-correct `cd`) fed to the exec channel's stdin. Feeding the
   * script over stdin is the whole quoting strategy — a POSIX script cannot
   * be nested inside a cmd command line without a second quoting layer that
   * cmd's `%`-expansion and quote rules make unanswerable, while the exec
   * channel's stdin carries the bytes verbatim. The script ends the stdin
   * side, so bash executes it and exits with the last command's status.
   * Without a bash, the command runs under the login shell directly, with a
   * `cd` prefix in that shell's dialect — the historical shape, unchanged
   * character for character for cmd fallback hosts.
   *
   * A transport death replays the command once, but only while it has not
   * produced any output: a command that already emitted something has run (and
   * may have had side effects), so it is settled as a connection loss instead.
   *
   * @param {string} alias - host alias.
   * @param {string} command - shell command to run remotely, in the host's
   *   command dialect (`remoteDialect`).
   * @param {object} [options] - exec options.
   * @param {number} [options.timeoutMs] - wall-clock budget (default 60000).
   * @param {number} [options.maxOutputBytes] - per-stream capture cap.
   * @param {string} [options.cwd] - remote working directory.
   * @param {AbortSignal} [options.signal] - caller cancellation.
   * @returns {Promise<{success: boolean, exitCode: number|null, timedOut: boolean, stdout: string, stderr: string, truncated: boolean, durationMs: number, error?: string}>} outcome.
   */
  async exec (alias, command, options = {}) {
    const started = Date.now()
    const budget = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 60_000
    const maxBytes = Number.isFinite(options.maxOutputBytes) && options.maxOutputBytes > 0 ? options.maxOutputBytes : 2 * 1024 * 1024
    // The bash resolution is consulted from the CACHE while a resolution is
    // already running — this very exec may BE part of the probe (the
    // detection sweep and the `--version` verifications ride `exec`), and
    // triggering (or awaiting) the shared in-flight resolution from inside
    // itself would deadlock. During that window an exec runs the raw login
    // shell once; the cache is set the moment the probe settles and every
    // later command dispatches through bash.
    const current = this.pool.get(alias)
    const bash = current !== undefined && (current.bash !== undefined || current.resolvingBash === true)
      ? (current.bash ?? undefined)
      : await this.remoteBash(alias, { signal: options.signal })
    /** @type {string} the one command line the login shell sees. */
    let outer
    /** @type {string | undefined} stdin bytes for the bash launcher. */
    let stdin
    if (bash !== undefined) {
      outer = `${bash.prefix ?? ''}${cmdQuote(bash.path)} -s`
      // The `cd` inside the script speaks POSIX with the drive-letter
      // spelling native Windows bash resolves (`/D:/code` → `D:/code`).
      const cd = options.cwd === undefined || options.cwd === ''
        ? ''
        : `cd ${shellQuote(bashCwdOf(options.cwd))} && `
      stdin = `${cd}${command}\n`
    } else {
      // The `cd` prefix must speak the host's dialect: cmd needs `/d` to move
      // across drives and the backslash spelling, POSIX shells the quoted form.
      // The dialect probe itself execs WITHOUT a cwd, so no recursion here.
      const prefix = options.cwd === undefined || options.cwd === ''
        ? ''
        : await this.remoteDialect(alias) === 'cmd'
          ? `cd /d ${cmdQuote(windowsRemotePath(options.cwd))} && `
          : `cd ${shellQuote(options.cwd)} && `
      outer = `${prefix}${command}`
    }
    return await this.#runRaw(alias, outer, { budget, maxBytes, stdin, signal: options.signal, started })
  }

  /**
   * Run one command line RAW through the login shell, bypassing the bash
   * dispatch.
   *
   * {@link exec} speaks the host's command dialect; this speaks the LOGIN
   * shell — the cmd spelling a Windows OpenSSH host answers `echo %VAR%`
   * and `set "PATH=…"` in, which is exactly what the dialect machinery
   * (probes) and the provisioner (HOME resolution, `--version` checks with
   * a PATH prefix) must use regardless of what a dispatch would pick. The
   * transport-death replay applies here too, for the same reason.
   *
   * @param {string} alias - host alias.
   * @param {string} command - the exact command line for the login shell.
   * @param {object} [options] - exec options (`timeoutMs`, `maxOutputBytes`,
   *   `signal`).
   * @returns {Promise<{success: boolean, exitCode: number|null, timedOut: boolean, stdout: string, stderr: string, truncated: boolean, durationMs: number, error?: string}>} outcome.
   */
  async execRaw (alias, command, options = {}) {
    const started = Date.now()
    const budget = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 60_000
    const maxBytes = Number.isFinite(options.maxOutputBytes) && options.maxOutputBytes > 0 ? options.maxOutputBytes : 2 * 1024 * 1024
    return await this.#runRaw(alias, command, { budget, maxBytes, signal: options.signal, started })
  }

  /**
   * Run one ALREADY-SPELLED command line over the pooled connection, with
   * the transport-death replay.
   *
   * This is exec's lower half, shared with the login-dialect probe: the
   * caller owns every dispatch decision (dialect, bash launcher, stdin
   * script) and this method owns the connection mechanics — the in-flight
   * bookkeeping, the bounded capture, the replay-once rule. Deliberately
   * private: it bypasses the bash wrap, which is exactly what the probe
   * needs and exactly what a general caller must not get.
   *
   * @param {string} alias - host alias.
   * @param {string} command - the exact command line for the login shell.
   * @param {object} options - run options (`budget`, `maxBytes`, `stdin`,
   *   `signal`, `started`).
   * @returns {Promise<object>} the settled outcome.
   */
  async #runRaw (alias, command, options) {
    const { budget, maxBytes, stdin, signal, started } = options
    let outcome
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const record = await this.acquire(alias)
      record.idleAt = Date.now()
      record.inFlight += 1
      let producedOutput
      try {
        ({ outcome, producedOutput } = await runRemoteCommand(record.client, command, {
          budget,
          maxBytes,
          stdin,
          signal,
          started,
          // Per-channel agent forwarding, exactly like every other command
          // channel; ssh2 keeps it inert when the connection has no agent.
          agentForward: record.agentForward === true,
        }))
      } finally {
        record.inFlight -= 1
        record.idleAt = Date.now()
      }
      // ssh2 marks the pooled record broken before the channel's close event
      // settles the run, so by the time the await above resumes the flag is
      // already reliable. Only a replay that cannot repeat side effects (no
      // output yet, not a timeout, not an abort) is allowed.
      const lostBeforeOutput = outcome.success !== true
        && producedOutput !== true
        && outcome.timedOut !== true
        && signal?.aborted !== true
        && record.broken
      if (!(attempt === 1 && lostBeforeOutput)) break
      this.closeRecord(alias, record)
    }
    return outcome
  }

  /**
   * Open a long-lived exec channel and hold the pooled connection for it.
   *
   * `exec` is snapshot-shaped: it buffers and settles. A consumer that wants a
   * stream — the push-based change watcher feeding `inotifywait`, or a terminal
   * — needs the channel itself, plus the guarantee that the idle sweeper does
   * not reap the connection out from under it. `holds` is that guarantee: the
   * same counter open port forwards already use.
   *
   * The returned channel is the raw ssh2 channel (`stdout` events, `write`,
   * `close`); the caller owns its lifecycle and MUST call `release()` — the
   * connection stays pinned until it does. A transport death closes the channel
   * and calls `onClose`, so a consumer never waits on a dead stream.
   *
   * @param {string} alias - host alias.
   * @param {string} command - shell command to run remotely.
   * @param {object} [options] - channel options.
   * @param {AbortSignal} [options.signal] - cancels the open and closes the channel.
   * @param {Function} [options.onClose] - called once when the channel closes for any reason.
   * @param {object|boolean} [options.pty] - request a remote PTY (`true` or `{cols, rows, term}`), making the channel interactive.
   * @returns {Promise<{channel: object, record: object, release: Function}>} the open channel plus its release.
   */
  async openChannel (alias, command, options = {}) {
    const record = await this.acquire(alias)
    let released = false
    const release = () => {
      if (released) return
      released = true
      record.holds = Math.max(0, record.holds - 1)
      record.idleAt = Date.now()
    }
    // Pin the connection before the channel exists, so a sweep that lands
    // between here and the resolve cannot close it.
    record.holds += 1
    record.idleAt = Date.now()
    record.inFlight += 1
    let channel
    try {
      channel = await new Promise((resolve, reject) => {
        const callback = (error, opened) => {
          if (error !== undefined && error !== null) reject(error)
          else resolve(opened)
        }
        // A PTY makes the remote end a terminal: it echoes, line-buffers and
        // reports a window size, which is what an interactive session needs.
        // Both arms share channelExecOptions so a forwarding host requests the
        // agent on this command channel (and only here — never on SFTP).
        if (options.pty !== undefined && options.pty !== false) record.client.exec(command, channelExecOptions(record, { pty: options.pty }), callback)
        else record.client.exec(command, channelExecOptions(record), callback)
      })
    } catch (error) {
      record.inFlight -= 1
      release()
      throw error
    }
    record.inFlight -= 1
    record.idleAt = Date.now()
    let closed = false
    const finish = () => {
      if (closed) return
      closed = true
      release()
      try { options.onClose?.() } catch { /* a throwing consumer must not leak the hold */ }
    }
    if (typeof channel.once === 'function') channel.once('close', finish)
    else if (typeof channel.on === 'function') channel.on('close', finish)
    const onAbort = () => {
      try { channel.close() } catch { /* channel already gone */ }
      finish()
    }
    if (options.signal !== undefined && options.signal !== null && typeof options.signal.addEventListener === 'function') {
      if (options.signal.aborted === true) onAbort()
      else options.signal.addEventListener('abort', onAbort, { once: true })
    }
    return {
      channel,
      record,
      release: () => {
        options.signal?.removeEventListener?.('abort', onAbort)
        finish()
      },
    }
  }
}

/**
 * Channel options for one exec/shell open, layered over the caller's extras.
 *
 * This is where the host's "forward ssh-agent" wish lives — on the CHANNEL,
 * not the connection: ssh2 only honours `agentForward` in the exec/shell
 * option bag, and only when the connection itself carries an agent. Without a
 * connection agent the flag is silently inert, which is exactly right for a
 * key/password host whose operator checked the box with no local agent.
 * The read-only SFTP paths never route through here.
 *
 * @param {object} record - a pooled connection record.
 * @param {object} [extra] - caller options (e.g. `{ pty }`).
 * @returns {object} the options object for `client.exec`/`client.shell`.
 */
export function channelExecOptions (record, extra = {}) {
  const options = { ...extra }
  if (record?.agentForward === true) options.agentForward = true
  return options
}

/**
 * Run one command over an established client, collecting bounded output.
 *
 * Resolves (never rejects) with the settled outcome plus whether any output
 * arrived, which is what decides replayability: a command that already
 * produced output has run.
 *
 * `stdin` is how the bash launcher receives its POSIX script (`"bash" -s`
 * reads commands from the exec channel): the bytes are written as soon as
 * the channel opens and the stdin side is then ended, so bash executes the
 * script and exits with the last command's status. When no stdin is given
 * — every cmd/POSIX login-shell command — the channel is not written and
 * not ended, exactly the historical behavior.
 *
 * @param {any} client - the ssh2 client to run on.
 * @param {string} command - the shell command (already prefixed with `cd`).
 * @param {{budget: number, maxBytes: number, stdin?: string|Buffer, signal?: AbortSignal, started: number, agentForward?: boolean}} options - run parameters.
 * @returns {Promise<{outcome: object, producedOutput: boolean}>} the settled run.
 */
function runRemoteCommand (client, command, options) {
  const { budget, maxBytes, stdin, signal, started, agentForward } = options
  return new Promise((resolve) => {
    // ssh2 dereferences the options bag (`opts.allowHalfOpen`) unconditionally,
    // so the non-forwarding arm must still pass an object: `undefined` here
    // crashed every exec with `Cannot read properties of undefined
    // (reading 'allowHalfOpen')`.
    client.exec(command, agentForward === true ? { agentForward: true } : {}, (error, stream) => {
      if (error !== undefined && error !== null) {
        resolve({
          outcome: {
            success: false,
            exitCode: null,
            timedOut: false,
            stdout: '',
            stderr: '',
            truncated: false,
            durationMs: Date.now() - started,
            error: error.message ?? String(error),
          },
          producedOutput: false,
        })
        return
      }
      const stdout = { decoder: new StringDecoder('utf8'), text: '', bytes: 0, truncated: false }
      const stderr = { decoder: new StringDecoder('utf8'), text: '', bytes: 0, truncated: false }
      let producedOutput = false
      let timedOut = false
      let settled = false
      // Feed the bash launcher its script (see `stdin` above) before any
      // output listener can miss early bytes — bash echoes nothing here, the
      // script's own output is what arrives.
      if (stdin !== undefined) {
        try {
          stream.write(typeof stdin === 'string' ? Buffer.from(stdin, 'utf8') : stdin)
          stream.end()
        } catch (error) {
          try { stream.close() } catch { /* channel already gone */ }
          resolve({
            outcome: {
              success: false,
              exitCode: null,
              timedOut: false,
              stdout: '',
              stderr: '',
              truncated: false,
              durationMs: Date.now() - started,
              error: `could not feed the command script to the remote bash: ${error instanceof Error ? error.message : String(error)}`,
            },
            producedOutput: false,
          })
          return
        }
      }
      const finish = (outcome) => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        resolve({
          outcome: {
            ...outcome,
            stdout: finalizeOutput(stdout),
            stderr: finalizeOutput(stderr),
            truncated: stdout.truncated || stderr.truncated,
            durationMs: Date.now() - started,
          },
          producedOutput,
        })
      }
      const timer = setTimeout(() => {
        timedOut = true
        try { stream.signal('KILL') } catch { /* channel gone */ }
        try { stream.close() } catch { /* channel gone */ }
        finish({
          success: false,
          exitCode: null,
          timedOut: true,
          error: `command timed out after ${budget} ms`,
        })
      }, budget)
      const abort = () => {
        try { stream.signal('KILL') } catch { /* channel gone */ }
        try { stream.close() } catch { /* channel gone */ }
        finish({
          success: false,
          exitCode: null,
          timedOut: false,
          error: 'command aborted by the caller',
        })
      }
      signal?.addEventListener('abort', abort, { once: true })
      stream.on('data', (chunk) => {
        if (chunk.length > 0) producedOutput = true
        appendCapped(stdout, chunk, maxBytes)
      })
      stream.stderr.on('data', (chunk) => {
        if (chunk.length > 0) producedOutput = true
        appendCapped(stderr, chunk, maxBytes)
      })
      stream.on('close', (code) => {
        signal?.removeEventListener?.('abort', abort)
        finish({
          success: code === 0,
          exitCode: typeof code === 'number' ? code : null,
          timedOut,
          ...(typeof code !== 'number' ? { error: 'connection lost before the command reported an exit status' } : {}),
        })
      })
      stream.on('error', (streamError) => {
        finish({
          success: false,
          exitCode: null,
          timedOut: false,
          error: streamError.message ?? String(streamError),
        })
      })
    })
  })
}

/**
 * Append one chunk up to a byte cap, marking truncation once.
 *
 * The cap is accounted in bytes and the stream is decoded with a persistent
 * {@link StringDecoder}: a multi-byte character split across chunks is held
 * back until the rest arrives instead of turning into replacement glyphs, and
 * the truncation cut falls on a complete-character boundary because the
 * decoder never emits half a character.
 */
function appendCapped (target, chunk, maxBytes) {
  if (target.truncated) return
  const remaining = maxBytes - target.bytes
  if (chunk.length > remaining) {
    target.text += target.decoder.write(chunk.subarray(0, Math.max(0, remaining)))
    target.text += '…[output truncated]'
    target.truncated = true
    return
  }
  target.bytes += chunk.length
  target.text += target.decoder.write(chunk)
}

/**
 * Flush a stream's decoder tail at settle time so a trailing multi-byte
 * character split across the final chunks still renders. Truncated streams
 * keep their marker and discard the held tail — the cap already applied.
 *
 * @param {{decoder: StringDecoder, text: string, truncated: boolean}} target - collected stream state.
 * @returns {string} the final text.
 */
function finalizeOutput (target) {
  if (!target.truncated) target.text += target.decoder.end()
  return target.text
}

/**
 * The algorithm name of an SSH public key blob.
 *
 * A host key arriving from the wire is `string algorithm-name` +
 * `string key-data`, the same framing that becomes a base64 known_hosts line.
 *
 * @param {Buffer} blob - the raw public key blob.
 * @returns {string} the algorithm name, or 'unknown' when the framing is odd.
 */
function hostKeyTypeOf (blob) {
  if (!Buffer.isBuffer(blob) || blob.length < 8) return 'unknown'
  const length = blob.readUInt32BE(0)
  if (length <= 0 || length > blob.length - 4) return 'unknown'
  return blob.subarray(4, 4 + length).toString('utf8')
}

/**
 * The OpenSSH-style SHA256 fingerprint of a public key blob
 * (`SHA256:` + unpadded base64), comparable with `ssh-keygen -lf`.
 *
 * @param {Buffer} blob - the raw public key blob.
 * @returns {string} the fingerprint.
 */
function hostKeyFingerprint (blob) {
  return `SHA256:${createHash('sha256').update(blob).digest('base64').replace(/=+$/u, '')}`
}

/**
 * The host-key verifier for one connect: trust on first use, then pin.
 *
 * Module-level (the private method delegates) so tests can pin the pin /
 * no-pin semantics against a store double without an SSH handshake — these
 * lines are the TOFU contract every connection rides on, drafts included.
 *
 * @param {{store: object, logger?: object}} owner - the engine (store + logger).
 * @param {object} resolved - a descriptor from {@link HostStore#resolve}.
 * @param {{mismatch?: {recorded: object, presented: object}}} state - per-connect state.
 * @param {boolean} [pin] - record new keys (default true; drafts pass false).
 * @returns {(key: Buffer) => boolean} the verifier.
 */
export function makeHostKeyVerifier ({ store, logger }, resolved, state, pin = true) {
  return (key) => {
    const blob = Buffer.isBuffer(key) ? key : Buffer.from(String(key), 'utf8')
    const keyType = hostKeyTypeOf(blob)
    const fingerprint = hostKeyFingerprint(blob)
    const recorded = store.knownHostKey(resolved.alias)
    if (recorded === undefined) {
      // A draft probe accepts an unrecorded key for this handshake but
      // leaves no trace: verification without pinning (see withDraftSftp).
      if (!pin) return true
      try {
        store.rememberHostKey(resolved.alias, { host: resolved.host, port: resolved.port, keyType, fingerprint })
        logger?.info?.(`ssh-workspace: recorded host key for ${resolved.alias} (${keyType} ${fingerprint})`)
      } catch (error) {
        // The connection itself must not fail because the record could not
        // be persisted; the next connect attempts the record again.
        logger?.warn?.(`ssh-workspace: could not record the host key for ${resolved.alias}: ${error instanceof Error ? error.message : String(error)}`)
      }
      return true
    }
    if (recorded.fingerprint === fingerprint) return true
    state.mismatch = { recorded, presented: { keyType, fingerprint } }
    return false
  }
}

/**
 * The refusal raised when a server presents a host key that differs from the
 * recorded one, naming both fingerprints so the user can decide.
 *
 * The message is for humans; the error also carries the machine-readable half
 * (`code: HOST_KEY_MISMATCH` + `mismatch`), which the HTTP routes echo so the
 * browser can render the two fingerprints and its "forget this host key and
 * retry" recovery without parsing prose (see routes.js `routeErrorPayload`).
 *
 * @param {string} alias - host alias.
 * @param {object} resolved - the resolved descriptor.
 * @param {{recorded: object, presented: object}} mismatch - both sides of the change.
 * @param {unknown} cause - the underlying transport error.
 * @returns {Error} the error to surface.
 */
export function hostKeyMismatchError (alias, resolved, mismatch, cause) {
  const { recorded, presented } = mismatch
  const where = `${resolved.user}@${resolved.host}:${resolved.port}`
  const when = Number.isFinite(recorded.recordedAt) ? ` (recorded ${new Date(recorded.recordedAt).toISOString()})` : ''
  const error = new Error(
    `host ${JSON.stringify(alias)} (${where}): the server presented a different host key than the one recorded on first connect.\n`
    + `recorded: ${recorded.keyType} ${recorded.fingerprint}${when}\n`
    + `presented: ${presented.keyType} ${presented.fingerprint}\n`
    + 'If this host was reinstalled or its key was legitimately rotated, use "forget host key" for this host in the remote-workspace panel and connect again. '
    + 'If you did not expect a key change, treat it as a possible man-in-the-middle and do not proceed.',
    { cause },
  )
  error.code = HOST_KEY_MISMATCH
  // Exactly the fields the recovery UI needs, JSON-safe by construction: the
  // alias to forget, each side's key type and fingerprint, and when the old
  // key was recorded. `recorded` may carry host/port from the store record —
  // rebuilt here so the wire payload stays a fixed, minimal shape.
  error.mismatch = {
    alias,
    recorded: {
      keyType: recorded.keyType,
      fingerprint: recorded.fingerprint,
      ...(Number.isFinite(recorded.recordedAt) ? { recordedAt: recorded.recordedAt } : {}),
    },
    presented: { keyType: presented.keyType, fingerprint: presented.fingerprint },
  }
  return error
}

/** Quote one argument for a POSIX shell. */
export function shellQuote (value) {
  return `'${String(value).replaceAll("'", "'\\''")}'`
}

/**
 * Quote one argument for cmd.exe: double quotes around the whole value.
 *
 * cmd has no escaping convention for a double quote inside a quoted argument,
 * so values containing one are out of contract — every value this plugin
 * sends (translated git/rg argv, directory paths) is quote-free.
 *
 * @param {string} value - the value to quote.
 * @returns {string} the cmd-quoted spelling.
 */
export function cmdQuote (value) {
  return `"${String(value)}"`
}

/**
 * Turn a remote absolute spelling into a Windows path cmd understands.
 *
 * Windows hosts root their workspaces at `ssh://win/D:/…`, so the stored
 * remote path carries a leading slash cmd must not see: `/D:/code` and
 * `D:/code` both become `D:\code`. POSIX spellings pass through with
 * separators flipped only — cmd resolves a leading `\` against the current
 * drive's root, which is the closest available meaning.
 *
 * @param {string} value - a remote absolute path (POSIX or Windows spelling).
 * @returns {string} the backslashed Windows path.
 */
export function windowsRemotePath (value) {
  const slashed = String(value).replaceAll('/', '\\')
  return /^[\\/][A-Za-z]:[\\/]/u.test(slashed) ? slashed.slice(1) : slashed
}

/**
 * Resolve the ssh-agent endpoint for agent auth.
 *
 * @param {string | undefined} configured - an explicit agent path.
 * @returns {string | undefined} the endpoint, or undefined when unavailable.
 */
function resolveAgentPath (configured) {
  if (typeof configured === 'string' && configured !== '') return configured
  const sock = process.env.SSH_AUTH_SOCK
  if (sock !== undefined && sock !== '') return sock
  if (process.platform === 'win32') return 'pageant'
  return undefined
}

export { DEFAULTS as ENGINE_DEFAULTS, ftpCodeOf }
