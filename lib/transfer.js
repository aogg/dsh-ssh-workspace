/**
 * Move file bytes between this machine and a remote host without putting them
 * through the model.
 *
 * The plugin already has two ways to touch remote files: the `ssh://` file
 * tools run one file at a time through the filesystem seam, and
 * `ssh_workspace_exec` runs a shell. Neither moves a file's bytes efficiently —
 * a file tool forces the content through the conversation, and a shell needs a
 * quoting-safe base64 pipeline the model has to get right. A development
 * workflow constantly hits the gap: push a build artifact up, pull a log or a
 * generated asset down.
 *
 * Both directions stream in chunks, so a large file costs bounded memory. An
 * upload stages into a sibling temp name and renames on completion, so a reader
 * never observes a half-written file — the same publication discipline the
 * filesystem half uses for `write`.
 *
 * Both directions are bounded by TWO deadlines (the "no infinite wait" fix):
 * a stall window ({@link DEFAULT_STALL_TIMEOUT_MS}, per quiet gap with no SFTP
 * response at all) and a total ceiling ({@link DEFAULT_TRANSFER_TIMEOUT_MS},
 * per file). The stall timer exists because a dead connection does not fail
 * SFTP promises — measured on a real host, a download of 420 MB parked forever
 * on a read after only 5 MB had moved, with the pooled connection long since
 * re-established and the tool call still hanging. Every awaited SFTP step is
 * raced against the deadlines, so a transfer either finishes or throws a
 * message that names the alias, the remote path, the copied byte count and
 * WHICH deadline fired — and the cleanup paths (handle close, staging-file
 * removal) are bounded too, so a dead link cannot hang the cleanup either.
 *
 * @module @shiqyka/dsh-ssh-workspace/transfer
 */

import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, readdir, rename, stat, unlink } from 'node:fs/promises'
import path from 'node:path'

import { formatRemotePath, normalizeRemotePath } from './protocol.js'
import {
  assertFencedRealpath,
  assertWithinRemoteRoots,
  sftpCloseHandle,
  sftpMkdirp,
  sftpOpenHandle,
  sftpPublishRename,
  sftpReadHandle,
  sftpStatOrNull,
  sftpWriteHandle,
  writeFenceRoots,
} from './remote-fs.js'

/** SFTP read chunk, matching the filesystem half's own transfer size. */
const CHUNK_BYTES = 256 * 1024

/** Refuse a single transfer larger than this. */
const DEFAULT_MAX_BYTES = 1024 * 1024 * 1024

/**
 * The default stall window: a transfer with no SFTP response at all for this
 * long is declared stalled and fails.
 *
 * 30s is ~10x a healthy chunk round trip on a slow link (a 256 KB chunk takes
 * low hundreds of ms even at 1 MB/s), so a live-but-slow transfer never trips
 * it — while a dead one (the 13-hour hang this fixes) is cut off almost
 * immediately. Both knobs stay caller-tunable for fat pipes and huge files.
 *
 * @type {number}
 */
export const DEFAULT_STALL_TIMEOUT_MS = 30 * 1000

/**
 * The default total ceiling for ONE file transfer, whatever its progress.
 *
 * 10 minutes moves ~60 GB at 100 MB/s and ~600 MB at 1 MB/s — far beyond the
 * 1 GiB single-file cap's realistic times — while still ending a wedged
 * transfer (the "13 hours, zero progress" case) within one working session.
 * Recursive tree uploads budget the ceiling PER FILE (see {@link uploadTree}).
 *
 * @type {number}
 */
export const DEFAULT_TRANSFER_TIMEOUT_MS = 10 * 60 * 1000

/** The cleanup step's own bound, so a dead link cannot hang the cleanup. */
const CLEANUP_BOUND_MS = 5 * 1000

/**
 * Parse one deadline option, falling back to the default when absent and
 * refusing junk loudly (a silently-ignored `timeoutMs: 'abc'` would re-create
 * exactly the infinite wait the caller was trying to bound).
 *
 * @param {unknown} value - the caller-supplied value.
 * @param {number} fallback - the default when the value is absent.
 * @param {string} label - the option name, for the error message.
 * @returns {number} a positive millisecond value.
 * @throws {Error} when the value is present but not a positive number.
 */
function positiveMsOf (value, fallback, label) {
  if (value === undefined || value === null || value === '') return fallback
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${label} must be a positive number of milliseconds, got ${JSON.stringify(value)}`)
  }
  return parsed
}

/** The parsed deadline pair for one transfer request. */
function transferTimeoutsOf (options) {
  return {
    stallTimeoutMs: positiveMsOf(options.stallTimeoutMs, DEFAULT_STALL_TIMEOUT_MS, 'stallTimeoutMs'),
    timeoutMs: positiveMsOf(options.timeoutMs, DEFAULT_TRANSFER_TIMEOUT_MS, 'timeoutMs'),
  }
}

/**
 * The two deadlines one file transfer answers to, as a step runner.
 *
 * `step` wraps ONE awaited SFTP operation in a race against both deadlines:
 * the stall window restarts for every step (any SFTP response counts as
 * progress — the exact wording of the failure names which deadline fired, the
 * alias, the remote path and the copied byte count), and the total ceiling is
 * measured from the transfer's start. `copied` is a plain property the
 * transfer loop keeps current, so a mid-flight failure reports the honest byte
 * count. `bounded` is the cleanup twin: it resolves (never rejects) after a
 * short fixed bound, so closing a handle or unlinking a staging file on the
 * dead link that caused the failure cannot hang the cleanup itself.
 *
 * The timers are deliberately NOT unref'd: while a transfer is in flight it
 * IS the process's pending work, and an unref'd deadline would let a bare
 * script exit before the watchdog ever fires (measured: exactly that).
 *
 * Exported for the browser routes (`/upload` streams a request body into
 * SFTP, `/download` streams an SFTP handle into the response) — those loops
 * can park on the same dead links and get the same two deadlines, with the
 * same message discipline.
 *
 * @param {string} alias - host alias, for the error message.
 * @param {string} remotePath - the remote path, for the error message.
 * @param {number} stallTimeoutMs - the quiet window.
 * @param {number} timeoutMs - the total ceiling.
 * @returns {{step: (run: () => Promise<unknown>) => Promise<unknown>, bounded: (run: () => Promise<unknown>) => Promise<unknown>, copied: number}}
 */
export function transferDeadline (alias, remotePath, stallTimeoutMs, timeoutMs) {
  const startedAt = Date.now()
  let lastProgressAt = startedAt
  const state = { copied: 0 }
  const describe = () => `${JSON.stringify(alias)} ${remotePath} (copied ${state.copied} bytes)`
  const stallError = (idleFor) => {
    const error = new Error(`transfer stalled: no progress for ${Math.round(idleFor / 1000)}s on ${describe()}`)
    error.code = 'DSH_TRANSFER_STALLED'
    return error
  }
  const totalError = (totalFor) => {
    const error = new Error(`transfer timed out: exceeded the ${Math.round(timeoutMs / 1000)}s ceiling after ${Math.round(totalFor / 1000)}s on ${describe()}`)
    error.code = 'DSH_TRANSFER_TIMEOUT'
    return error
  }
  const deadlineError = () => {
    const now = Date.now()
    const idleFor = now - lastProgressAt
    // 停滞优先：总超时只在“一直在动但动得太久”时才是触发者；两个都过线时
    // 更具体的停滞诊断（连接死了）更有用。
    return idleFor >= stallTimeoutMs ? stallError(idleFor) : totalError(now - startedAt)
  }
  return {
    get copied () { return state.copied },
    set copied (value) { state.copied = Number(value) || 0 },
    async step (run) {
      const totalLeft = startedAt + timeoutMs - Date.now()
      if (totalLeft <= 0) throw totalError(Date.now() - startedAt)
      let timer
      try {
        return await new Promise((resolve, reject) => {
          timer = setTimeout(() => { reject(deadlineError()) }, Math.min(stallTimeoutMs, totalLeft))
          Promise.resolve().then(run).then(resolve, reject)
        })
      } finally {
        clearTimeout(timer)
        // Any SETTLED SFTP response is progress, success or SFTP-error alike:
        // the server answering is what proves the link alive.
        lastProgressAt = Date.now()
      }
    },
    async bounded (run) {
      let timer
      const runPromise = Promise.resolve().then(run)
      // The late-rejection silencer: when the bound wins the race (the normal
      // dead-link case), the run's own rejection still lands later, and an
      // unhandled rejection would kill the process. A side branch marks it
      // handled without changing what the race awaits.
      runPromise.catch(() => {})
      try {
        return await Promise.race([
          runPromise,
          new Promise((resolve) => { timer = setTimeout(resolve, Math.min(CLEANUP_BOUND_MS, stallTimeoutMs)) }),
        ])
      } finally {
        clearTimeout(timer)
      }
    },
  }
}

/**
 * The reachability fence for one upload destination, shared with the filesystem
 * half.
 *
 * Why the upload path needs it AT ALL: `ssh_workspace_transfer` does not travel
 * through `ctx.fs`, so the router's write fence never sees it. Measured before
 * this existed, an upload whose parent directory was a symlink pointing outside
 * every mounted root landed its bytes there happily, while `write` to the same
 * spelling was refused with `FS_OUTSIDE_WORKSPACE` — the divergence the docs
 * promise does not exist ("两条写路径不会分叉"). Both halves of the router's
 * fence are therefore applied here: the lexical mounted-root check, and the
 * server `realpath` check that catches the link the lexical one cannot see.
 *
 * Both halves are consulted against {@link writeFenceRoots}, so the host's temp
 * area is reachable exactly as it is for `write` — the local sandbox lists a
 * constant `/tmp` in `writableRoots`, and a build artifact staged in `/tmp`
 * must not fail for a reason its local twin never hits.
 *
 * The fence is SKIPPED when no root set is supplied. That is not a hole: the
 * root set is the deployment's answer to "which directories do we serve", and a
 * caller that cannot answer it is using this module as the plain byte-mover it
 * also is (the unit tests, and any future non-workspace caller). Every
 * production caller — the agent tool and the browser's upload route — passes the
 * router's live `roots`, which is what makes the two write paths agree.
 *
 * Policy (the sandbox MODE and the session's SCOPE) is deliberately NOT decided
 * here: the tool owns it, and the browser route is a user action that answers to
 * the mounted-root fence only. Splitting it this way keeps one implementation of
 * each question instead of two that must not drift.
 *
 * @param {object} sftp - a live SFTP channel.
 * @param {string} alias - host alias.
 * @param {string} remotePath - the upload destination.
 * @param {Set<string> | undefined} roots - the served workspace roots, if known.
 * @param {string} [verb] - the word for the message (default 'upload').
 * @returns {Promise<void>} resolves when the destination is reachable.
 * @throws {import('./remote-fs.js').FsError} `FS_OUTSIDE_WORKSPACE` otherwise.
 */
export async function fenceUploadTarget (sftp, alias, remotePath, roots, verb = 'upload') {
  if (roots === undefined || roots === null) return
  const normalized = normalizeRemotePath(remotePath)
  const parts = { alias, remotePath: normalized, displayPath: formatRemotePath(alias, normalized) }
  const fence = writeFenceRoots(roots, parts)
  assertWithinRemoteRoots(fence, parts)
  await assertFencedRealpath(sftp, alias, normalized, fence, { verb })
}

/**
 * Copy one file up (local → remote) or down (remote → local).
 *
 * @param {import('./engine.js').SshWorkspaceEngine} engine - live engine.
 * @param {object} options - transfer request.
 * @param {string} options.alias - host alias.
 * @param {'upload'|'download'} options.direction - which way the bytes move.
 * @param {string} options.localPath - absolute local path (source for upload, destination for download).
 * @param {string} options.remotePath - absolute remote path (destination for upload, source for download).
 * @param {Set<string>} [options.roots] - served workspace roots; an upload is fenced against them (see {@link fenceUploadTarget}).
 * @param {AbortSignal} [options.signal] - cancels mid-transfer. A deadline firing is the same kind of event: the transfer throws and unwinds, so the caller's abort semantics stay the single channel ("超时等于触发中止").
 * @param {Function} [options.onProgress] - called with `{bytes, totalBytes}` as chunks land.
 * @param {number} [options.stallTimeoutMs] - the quiet window (default {@link DEFAULT_STALL_TIMEOUT_MS}).
 * @param {number} [options.timeoutMs] - the total ceiling (default {@link DEFAULT_TRANSFER_TIMEOUT_MS}).
 * @returns {Promise<{bytes: number}>} how many bytes were copied.
 */
export async function transferFile (engine, options) {
  const { alias, direction, localPath, remotePath, roots, signal, onProgress, stallTimeoutMs, timeoutMs } = options
  signal?.throwIfAborted?.()
  if (direction === 'upload') return await uploadFile(engine, { alias, localPath, remotePath, roots, signal, onProgress, stallTimeoutMs, timeoutMs })
  return await downloadFile(engine, { alias, localPath, remotePath, signal, onProgress, stallTimeoutMs, timeoutMs })
}

/**
 * Local → remote, staged then renamed.
 *
 * Every awaited SFTP step runs under the transfer's deadlines, and the
 * cleanup paths use the bounded twin — on the dead link that caused the
 * failure, closing the handle or unlinking the staging file must not hang.
 *
 * @param {import('./engine.js').SshWorkspaceEngine} engine - live engine.
 * @param {object} request - upload request.
 * @returns {Promise<{bytes: number}>} bytes copied.
 */
async function uploadFile (engine, request) {
  const { alias, localPath, remotePath, roots, signal, onProgress } = request
  const { stallTimeoutMs, timeoutMs } = transferTimeoutsOf(request)
  const info = await stat(localPath)
  if (!info.isFile()) throw new Error(`not a regular file: ${localPath}`)
  const total = info.size
  if (total > DEFAULT_MAX_BYTES) throw new Error(`refusing to upload ${total} bytes (limit ${DEFAULT_MAX_BYTES})`)
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, stallTimeoutMs, timeoutMs)
    // Fence BEFORE any remote write: the destination must be reachable on this
    // deployment, and its real shape must stay inside that reach. Doing it here
    // rather than in the caller is what makes the two write paths agree — the
    // router runs the same pair of checks inside its own publication step.
    await deadline.step(() => fenceUploadTarget(sftp, alias, remotePath, roots))
    await deadline.step(() => sftpMkdirp(sftp, remoteParentOf(remotePath), remotePath))
    const staging = `${remotePath.replace(/\/+$/u, '')}.dsh-up-${process.pid}-${Date.now().toString(36)}`
    let handle
    try {
      handle = await deadline.step(() => sftpOpenHandle(sftp, staging, 'w', remotePath))
      let written = 0
      for await (const chunk of createReadStream(localPath, { highWaterMark: CHUNK_BYTES })) {
        signal?.throwIfAborted?.()
        // Chunked write: `written` is the file position of this chunk's first
        // byte. 分块写必须传 filePosition，否则覆写文件头（每个分块落在
        // 偏移 0，>CHUNK_BYTES 的上传文件被截断且内容错）。
        await deadline.step(() => sftpWriteHandle(sftp, handle, chunk, remotePath, written))
        written += chunk.length
        deadline.copied = written
        onProgress?.({ bytes: written, totalBytes: total })
      }
      await deadline.step(() => sftpCloseHandle(sftp, handle))
      handle = undefined
      // Publish last: until the rename the destination keeps its old content.
      await deadline.step(() => sftpPublishRename(sftp, staging, remotePath, remotePath))
    } catch (error) {
      if (handle !== undefined) { try { await deadline.bounded(() => sftpCloseHandle(sftp, handle)) } catch { /* already gone */ } }
      try { await deadline.bounded(() => sftpUnlink(sftp, staging)) } catch { /* staging never created */ }
      throw error
    }
  })
  return { bytes: total }
}

/**
 * Remote → local, staged then renamed.
 *
 * Reads to EOF rather than trusting the stat-time size, so a file that grows
 * while it is being pulled is copied in full instead of truncated.
 *
 * @param {import('./engine.js').SshWorkspaceEngine} engine - live engine.
 * @param {object} request - download request.
 * @returns {Promise<{bytes: number}>} bytes copied.
 */
async function downloadFile (engine, request) {
  const { alias, localPath, remotePath, signal, onProgress } = request
  const { stallTimeoutMs, timeoutMs } = transferTimeoutsOf(request)
  let copied = 0
  await engine.withSftp(alias, async (sftp) => {
    const deadline = transferDeadline(alias, remotePath, stallTimeoutMs, timeoutMs)
    const info = await deadline.step(() => sftpStatOrNull(sftp, remotePath))
    if (info === null) throw new Error(`remote file does not exist: ${remotePath}`)
    const total = typeof info.size === 'number' ? info.size : 0
    if (total > DEFAULT_MAX_BYTES) throw new Error(`refusing to download ${total} bytes (limit ${DEFAULT_MAX_BYTES})`)
    await mkdir(path.dirname(localPath), { recursive: true })
    const staging = `${localPath}.dsh-down-${process.pid}-${Date.now().toString(36)}`
    const out = createWriteStream(staging)
    // Drain before the first write so a fast reader never buffers unbounded.
    out.on('error', () => { /* surfaced through the awaited finish/close below */ })
    let handle
    try {
      handle = await deadline.step(() => sftpOpenHandle(sftp, remotePath, 'r', remotePath))
      for (;;) {
        signal?.throwIfAborted?.()
        const chunk = await deadline.step(() => sftpReadHandle(sftp, handle, copied, CHUNK_BYTES, remotePath))
        if (chunk.length === 0) break
        copied += chunk.length
        deadline.copied = copied
        if (!out.write(chunk)) {
          // The local backpressure wait rides the same deadlines: a stream
          // that errored mid-flight never fires `drain`, and without the race
          // that is one more forever-pending await.
          await deadline.step(() => new Promise((resolve) => out.once('drain', resolve)))
        }
        onProgress?.({ bytes: copied, totalBytes: total })
      }
      await deadline.step(() => sftpCloseHandle(sftp, handle))
      handle = undefined
      await deadline.step(() => new Promise((resolve, reject) => {
        out.once('error', reject)
        out.end(() => { resolve() })
      }))
    } catch (error) {
      if (handle !== undefined) { try { await deadline.bounded(() => sftpCloseHandle(sftp, handle)) } catch { /* already gone */ } }
      out.destroy()
      try { await unlink(staging) } catch { /* staging never created */ }
      throw error
    }
    await rename(staging, localPath)
  })
  return { bytes: copied }
}

/**
 * Copy a local directory tree up, preserving its shape.
 *
 * @param {import('./engine.js').SshWorkspaceEngine} engine - live engine.
 * @param {object} options - upload request.
 * @param {string} options.alias - host alias.
 * @param {string} options.localPath - local directory root.
 * @param {string} options.remotePath - remote directory root.
 * @param {Set<string>} [options.roots] - served workspace roots; every created directory and file is fenced against them.
 * @param {AbortSignal} [options.signal] - cancels mid-walk.
 * @param {Function} [options.onProgress] - called per file with `{files, bytes, path}`.
 * @param {number} [options.stallTimeoutMs] - the quiet window, budgeted PER FILE (default {@link DEFAULT_STALL_TIMEOUT_MS}).
 * @param {number} [options.timeoutMs] - the total ceiling per file, not for the whole walk (default {@link DEFAULT_TRANSFER_TIMEOUT_MS}).
 * @returns {Promise<{files: number, bytes: number}>} totals.
 */
export async function uploadTree (engine, options) {
  const { alias, localPath, remotePath, roots, signal, onProgress, stallTimeoutMs, timeoutMs } = options
  let files = 0
  let bytes = 0
  const walk = async (from, to) => {
    signal?.throwIfAborted?.()
    await engine.withSftp(alias, async (sftp) => {
      // The directory itself is fenced before it is created: a tree whose root
      // lies outside every served workspace must not leave even an empty
      // directory behind, and a single-file tree would otherwise only be caught
      // once its first file is written.
      await fenceUploadTarget(sftp, alias, to, roots, 'upload')
      await sftpMkdirp(sftp, to, to)
    })
    const entries = await readdir(from, { withFileTypes: true })
    // Stable order keeps a repeated upload from reshuffling its own progress.
    entries.sort((left, right) => left.name.localeCompare(right.name))
    for (const entry of entries) {
      signal?.throwIfAborted?.()
      const source = path.join(from, entry.name)
      const target = `${to.replace(/\/+$/u, '')}/${entry.name}`
      if (entry.isDirectory()) {
        await walk(source, target)
      } else if (entry.isFile()) {
        const result = await uploadFile(engine, { alias, localPath: source, remotePath: target, roots, signal, stallTimeoutMs, timeoutMs })
        files += 1
        bytes += result.bytes
        onProgress?.({ files, bytes, path: entry.name })
      }
    }
  }
  await walk(localPath, remotePath)
  return { files, bytes }
}

/** The remote parent of a remote path, without a trailing slash. */
export function remoteParentOf (remotePath) {
  const normalized = remotePath.replace(/\/+$/u, '')
  const index = normalized.lastIndexOf('/')
  if (index <= 0) return '/'
  return normalized.slice(0, index)
}

/** Unlink a remote path, ignoring a missing file. */
export async function sftpUnlink (sftp, target) {
  await new Promise((resolve) => {
    sftp.unlink(target, () => { resolve() })
  })
}
