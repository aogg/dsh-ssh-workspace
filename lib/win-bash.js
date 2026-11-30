/**
 * Windows-host bash resolution: find a usable POSIX bash on a host whose login
 * shell is cmd.exe, verify it for real, and spell the cmd-side launch lines
 * that hand commands to it.
 *
 * Why this module exists: Windows OpenSSH defaults the login shell to cmd.exe,
 * and every remote command this plugin sends has to speak the LOGIN shell's
 * dialect. A Git Bash / MSYS2 / niubash bash on such a host is a far better
 * command dialect than cmd (the whole POSIX script machinery becomes
 * reusable), so the engine resolves one per connection and dispatches POSIX
 * whenever a bash answers. Resolution is three rungs, most explicit first:
 *
 * 1. `bashPath` — the host entry's pinned executable (editor field). The
 *    owner said what to run; it only has to actually work.
 * 2. a provisioned copy (`bashProvisioned`, deployed by bash-payload.js) —
 *    bytes this plugin digest-checked at deployment time. The record's
 *    `path` is what makes an INITIALIZATION survive a restart, whatever
 *    placement convention produced it (the niubash three-level placement,
 *    or the legacy `~/.dsh-ssh-workspace/bash/<version>` root — recorded
 *    paths are trusted either way).
 * 3. detection — fixed well-known install locations (adapted from dsh-ops's
 *    `wellKnownCandidates`: Git for Windows, scoop, chocolatey, MSYS2), then
 *    `where bash` over the remote PATH. BEFORE that sweep, an entry with no
 *    provisioned record is first probed at the niubash default placements
 *    (project workspaces mounted from this host, then the user profile
 *    directory, then the legacy store root — see {@link niubashCandidates}):
 *    a tree this plugin (or the panel's init dialog) deployed, whose record
 *    is missing for any reason, is rediscovered without redeploying. The
 *    WSL launcher spellings are excluded: `%SystemRoot%\System32\bash.exe`
 *    and the Store alias `%LOCALAPPDATA%\Microsoft\WindowsApps\bash.exe`
 *    run a Linux distribution's bash, not a shell over this filesystem, and
 *    selecting one would silently move commands to another machine.
 *
 * Existence is never enough: every candidate is executed remotely
 * (`<bash> --version`) before it is believed, so a stale shim or a broken
 * install cannot win by merely existing. The answer is cached on the pooled
 * connection record by the engine (see `SshWorkspaceEngine#remoteBash`) and
 * re-derived on reconnect, like the dialect probe.
 *
 * This module is spelled for the cmd.exe login shell ON PURPOSE: detection
 * runs while the host is still undispatched (`cmd /c`-style command lines),
 * and the red line for provisioning forbids relying on anything beyond the
 * login shell itself plus bash — `if exist` / `where` / `set` are cmd
 * builtins, not extra programs.
 *
 * The two quote helpers below are local twins of `engine.cmdQuote` /
 * `engine.shellQuote`: importing them back from engine.js would make the
 * engine ↔ win-bash edge a cycle (engine.js calls into this module), so the
 * four characters are defined here once, with a comment naming the twin.
 *
 * @module @shiqyka/dsh-ssh-workspace/win-bash
 */

import { KINDS } from './diagnostics.js'
import { BASH_RECEIPT_FILE, BASH_STORE_RELATIVE, NIUBASH_MANIFEST_FILE, NIUBASH_RUNTIME_RELATIVE, resolvePayloadPin } from './bash-payload.js'

/** Quote one argument for cmd.exe (local twin of `engine.cmdQuote`). */
function cmdArgQuote (value) {
  return `"${String(value)}"`
}

/**
 * Well-known bash install locations, as cmd spellings with env placeholders.
 *
 * cmd expands `%VAR%` on the command line before parsing, so one sweep
 * resolves per-user/per-machine roots remotely without a separate `echo`
 * round trip — and an undefined variable (32-bit Windows without
 * `ProgramFiles(x86)`) leaves the literal in place, which `if exist` simply
 * answers false for. The list is adapted from dsh-ops's bash
 * `wellKnownCandidates` (Git for Windows both layouts, the per-user install,
 * scoop shims, chocolatey, and the two MSYS2 roots); `%SystemRoot%\System32`
 * is deliberately absent — that spelling is the WSL launcher, filtered even
 * when `where bash` surfaces it.
 *
 * @type {readonly string[]}
 */
const WIN_BASH_CANDIDATES = Object.freeze([
  '%ProgramFiles%\\Git\\bin\\bash.exe',
  '%ProgramFiles%\\Git\\usr\\bin\\bash.exe',
  '%ProgramFiles(x86)%\\Git\\bin\\bash.exe',
  '%LOCALAPPDATA%\\Programs\\Git\\bin\\bash.exe',
  '%USERPROFILE%\\scoop\\shims\\bash.exe',
  '%USERPROFILE%\\scoop\\apps\\git\\current\\bin\\bash.exe',
  'C:\\ProgramData\\chocolatey\\bin\\bash.exe',
  'C:\\tools\\msys64\\usr\\bin\\bash.exe',
  'C:\\msys64\\usr\\bin\\bash.exe',
])

/** How many detected candidates get the real `--version` execution, in list order. */
export const WIN_BASH_VERIFY_LIMIT = 4

/** How many recent verification failures a resolution summary keeps for diagnosis. */
export const BASH_VERIFY_FAILURE_KEEP = 5

/** The stderr tail length a failure record keeps (long output truncated at the end). */
const VERIFY_STDERR_TAIL_CHARS = 200

/**
 * Verify one candidate by actually running it, and return the FULL outcome —
 * including the failure detail a bare `undefined` used to swallow.
 *
 * Why the detailed shape: every verify failure used to vanish into
 * `undefined` (win-bash.js:341 checked `success && /bash/` and returned
 * nothing else), so a host that silently fell back to cmd.exe left no trace
 * of WHICH candidate was tried, what it exited, or what it printed. The
 * outcome carries exactly the fields a failure record needs: the exit code,
 * the stderr tail ({@link VERIFY_STDERR_TAIL_CHARS} characters, the END of
 * the output — where shells put their actual complaint), the wall time and
 * the timeout flag.
 *
 * @param {object} engine - the live engine (any object with an `exec`).
 * @param {string} alias - host alias.
 * @param {string} bashPath - candidate executable (Windows spelling).
 * @param {object} [options] - run options.
 * @param {string} [options.prefix] - cmd prefix line (PATH setup for a
 *   provisioned tree whose bash shim locates its engine through PATH).
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @param {number} [options.timeoutMs] - exec budget (default 15000).
 * @returns {Promise<{ok: true, version: string, durationMs: number} | {ok: false, exitCode: number | null, stderrTail: string, durationMs: number, timedOut: boolean}>}
 *   the verification outcome.
 */
export async function verifyBashOutcome (engine, alias, bashPath, options = {}) {
  const prefix = typeof options.prefix === 'string' ? options.prefix : ''
  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 15_000
  const startedAt = Date.now()
  const outcome = await engine.exec(alias, `${prefix}${cmdArgQuote(bashPath)} --version`, { timeoutMs, signal: options.signal })
  const durationMs = Date.now() - startedAt
  if (outcome.success === true && /bash/iu.test(outcome.stdout)) {
    const version = outcome.stdout.split(/\r?\n/u).find(line => line.trim() !== '')
    return { ok: true, version: typeof version === 'string' ? version.trim() : '', durationMs }
  }
  return {
    ok: false,
    exitCode: typeof outcome.exitCode === 'number' ? outcome.exitCode : null,
    stderrTail: String(outcome.stderr ?? outcome.error ?? '').trimEnd().slice(-VERIFY_STDERR_TAIL_CHARS),
    durationMs,
    timedOut: outcome.timedOut === true,
  }
}

/** The short reason phrase a failure contributes to a diagnostics message. */
function verifyFailurePhrase (outcome) {
  if (outcome.timedOut === true) return 'timed out'
  const tail = outcome.stderrTail !== undefined && outcome.stderrTail !== '' ? `: ${outcome.stderrTail}` : ''
  return `exit ${outcome.exitCode ?? 'n/a'}${tail}`
}

/**
 * Verify one candidate by actually running it: `<bash> --version` through
 * the host's login shell, exit 0, and output that names bash.
 *
 * A file that merely exists (an abandoned shim, a corrupt install) fails
 * here and the next candidate gets its turn. The version line travels back
 * for display; `prefix` (see {@link bashLaunchPrefix}) is prepended when the
 * caller says so. Failure detail lives in {@link verifyBashOutcome}; this
 * wrapper keeps the historical boolean-ish contract for callers that only
 * want the version.
 *
 * @param {object} engine - the live engine (any object with an `exec`).
 * @param {string} alias - host alias.
 * @param {string} bashPath - candidate executable (Windows spelling).
 * @param {object} [options] - run options.
 * @param {string} [options.prefix] - cmd prefix line (PATH setup for a
 *   provisioned tree whose bash shim locates its engine through PATH).
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @param {number} [options.timeoutMs] - exec budget (default 15000).
 * @returns {Promise<{version: string} | undefined>} the version line, or
 *   undefined when the executable did not prove itself.
 */
export async function verifyBashExecutable (engine, alias, bashPath, options = {}) {
  const outcome = await verifyBashOutcome(engine, alias, bashPath, options)
  return outcome.ok === true ? { version: outcome.version } : undefined
}

/**
 * The ordered niubash default placements probed when a host entry records no
 * provisioned copy — the "未记录时按 1→2→3 探测" half of the load-path
 * convention (a RECORDED path skips this entirely: rung 2 already trusts it).
 *
 * 1. `project` — every project workspace mounted from this host gets one
 *    candidate `<projectRoot>\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash`.
 * 2. `user` — `%USERPROFILE%\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash`
 *    (the default placement; the `%VAR%` spelling lets one cmd sweep resolve
 *    the concrete profile remotely, exactly like the well-known candidates).
 * 3. `legacy` — `%USERPROFILE%\.dsh-ssh-workspace\bash\<pin version>`: the
 *    store root pre-niubash deployments used. A deployment there is only
 *    TRUSTED via its record (rung 2), but probing it keeps an old install
 *    discoverable when the record was lost — and it is tried last so a
 *    niubash-convention tree always wins.
 *
 * The `user`/`legacy` roots above are `%VAR%` TEMPLATE spellings on purpose;
 * cmd expands `%VAR%` while PARSING the probe line, so a hit's echo carries
 * the CONCRETE path (`@@C:\Users\…`), and matching an echo back to these
 * candidates therefore goes through {@link niubashCandidateOfHit}'s suffix
 * judgment ({@link niubashPlacementOf}) — string equality against the
 * template can never hit. The `project` roots are concrete already (built
 * from the mounted roots) and match exactly.
 *
 * A `custom` placement exists only through its record (a user-chosen
 * directory is remembered nowhere else), so it is intentionally absent from
 * this probe list.
 *
 * @param {object | undefined} entry - the host store entry.
 * @param {string[]} [projectRoots] - mounted project roots on this host,
 *   Windows spellings, most relevant first.
 * @returns {Array<{root: string, placement: 'project'|'user'|'legacy'}>}
 *   ordered candidates; empty when a record already covers the host.
 */
export function niubashCandidates (entry, projectRoots = []) {
  // A recorded path outranks every default placement: rung 2 verifies it.
  if (entry?.bashProvisioned !== null && typeof entry?.bashProvisioned === 'object') return []
  const pin = resolvePayloadPin()
  const candidates = []
  for (const projectRoot of projectRoots) {
    if (typeof projectRoot === 'string' && projectRoot.trim() !== '') {
      candidates.push({ root: `${projectRoot.replace(/[\\/]+$/u, '')}\\${NIUBASH_RUNTIME_RELATIVE}`, placement: 'project' })
    }
  }
  candidates.push({ root: `%USERPROFILE%\\${NIUBASH_RUNTIME_RELATIVE}`, placement: 'user' })
  candidates.push({ root: `%USERPROFILE%\\${BASH_STORE_RELATIVE}\\${pin.version}`, placement: 'legacy' })
  return candidates
}

/**
 * The one-line cmd probe for the niubash default placements: per candidate, a
 * pair of `if exist` clauses — (`manifest.json` OR `.provisioned.json`) AND
 * the bash executable — each hit echoing the root, candidates in probe order.
 *
 * Why the OR: the tree's manifest copy is a build artifact, so a git-checkout
 * deployment (no pack-time stage) used to publish trees with bash.exe + the
 * `.provisioned.json` receipt but NO manifest — and the strict AND made those
 * trees permanently invisible to rediscovery (a record loss then fell back to
 * cmd.exe silently). A tree carrying either marker plus the executable is a
 * deployment this plugin made; its actual usability is still decided by the
 * real `--version` execution every hit must pass, so the widened EXISTENCE
 * check loosens nothing about trust.
 *
 * Nested `if exist` is the cmd AND; the two marker clauses per candidate are
 * joined with `&`, so one command line sweeps every placement with no extra
 * program beyond the login shell, mirroring {@link buildBashProbeScript}'s
 * red line. A tree carrying BOTH markers echoes twice — the parser
 * de-duplicates by path key and keeps the first hit, so the doubled echo is
 * harmless. The marker payload is ONLY the root, so the parser reads hits in
 * candidate order.
 *
 * Note what the echo actually carries: cmd expands `%VAR%` while PARSING
 * the line — BEFORE `if exist` runs — so a hit prints the marker followed
 * by the CONCRETE root (`@@C:\Users\ao\.dsh\…`), never the `%USERPROFILE%`
 * template spelling a candidate was built with. Matching echoes back to
 * candidates is {@link niubashCandidateOfHit}'s job, not equality.
 *
 * @param {Array<{root: string, placement: string}>} candidates - from
 *   {@link niubashCandidates}.
 * @returns {string} the probe command for the cmd.exe login shell.
 */
export function buildNiubashProbeScript (candidates) {
  const pin = resolvePayloadPin()
  const exeRelative = pin.executableRelativePath.replaceAll('/', '\\')
  return candidates
    .map(candidate => [
      `if exist "${candidate.root}\\${NIUBASH_MANIFEST_FILE}" if exist "${candidate.root}\\${exeRelative}" echo @@${candidate.root}`,
      `if exist "${candidate.root}\\${BASH_RECEIPT_FILE}" if exist "${candidate.root}\\${exeRelative}" echo @@${candidate.root}`,
    ].join(' & '))
    .join(' & ')
}

/**
 * The comparable key for a Windows path: separators unified to backslashes,
 * case-folded, trailing separators stripped (Windows paths are case- and
 * separator-insensitive; a trailing separator never distinguishes roots).
 *
 * @param {string} value - a Windows path in any spelling.
 * @returns {string} the normalized comparison key.
 */
function winPathKey (value) {
  return String(value).replaceAll('/', '\\').toLowerCase().replace(/[\\/]+$/u, '')
}

/**
 * Which niubash placement level a probed hit root belongs to, judged by
 * SUFFIX — never by equality against {@link niubashCandidates}' roots.
 *
 * Why suffix: cmd expands `%VAR%` while PARSING the probe line, before `if
 * exist` even runs, so `echo @@%USERPROFILE%\…` prints the CONCRETE path
 * (`@@C:\Users\ao\.dsh\…`) while the `user`/`legacy` candidate roots stay
 * template spellings — equality against the template can never hit. A
 * concrete echo is instead recognized by its fixed trailing layout:
 *
 * - `user`   — the path ends with
 *   `\.dsh\runtimes\plugins\dsh-ssh-workspace\niubash`
 *   ({@link NIUBASH_RUNTIME_RELATIVE} under the expanded profile directory);
 * - `legacy` — the path ends with `\.dsh-ssh-workspace\bash\<pinVersion>`
 *   ({@link BASH_STORE_RELATIVE} plus the pinned version directory the
 *   probe itself was spelled with, so the tail always matches the echoed
 *   tree).
 *
 * Separators, case and trailing separators are normalized first, so mixed
 * spellings still match. The `project` placement never enters this
 * judgment: its candidates are concrete (built from the mounted roots) and
 * match by exact key — see {@link niubashCandidateOfHit}, which tries
 * equality first and consults this judgment only for the template roots.
 * The two suffix tails are disjoint (`…\niubash` vs `…\bash\<version>`),
 * and each is boundary-anchored by its leading backslash, so a sibling
 * directory (`…\niubash-extra`) cannot false-match.
 *
 * @param {string} hitRoot - the concrete root a probe echoed back.
 * @param {string} pinVersion - the payload pin's version the probe was
 *   spelled with (the legacy tail carries it).
 * @returns {'user'|'legacy'|undefined} the placement level, or undefined
 *   when the path matches neither layout.
 */
export function niubashPlacementOf (hitRoot, pinVersion) {
  const key = winPathKey(hitRoot)
  if (key.endsWith(winPathKey(`\\${NIUBASH_RUNTIME_RELATIVE}`))) return 'user'
  const legacyTail = typeof pinVersion === 'string' && pinVersion.trim() !== ''
    ? winPathKey(`\\${BASH_STORE_RELATIVE}\\${pinVersion.trim()}`)
    : ''
  if (legacyTail !== '' && key.endsWith(legacyTail)) return 'legacy'
  return undefined
}

/**
 * The niubash candidate one probed hit root belongs to.
 *
 * Concrete roots (the `project` candidates, and any caller that passes
 * already-expanded spellings) match by exact normalized equality; the
 * template-spelled `user`/`legacy` candidates match through
 * {@link niubashPlacementOf}'s suffix judgment — cmd expands `%VAR%` at
 * line-parse time, so the echo carries the concrete path the template can
 * never equal. `path`/`prefix` are built from the echoed root itself by the
 * callers, so the matched placement is all this returns.
 *
 * @param {string} hitRoot - the root a probe echoed back (concrete on a
 *   real cmd host).
 * @param {Array<{root: string, placement: string}>} candidates - from
 *   {@link niubashCandidates}.
 * @param {string} pinVersion - the payload pin's version the probe was
 *   spelled with.
 * @returns {{root: string, placement: string} | undefined} the matched
 *   candidate, or undefined when the hit names no probed placement.
 */
export function niubashCandidateOfHit (hitRoot, candidates, pinVersion) {
  const list = Array.isArray(candidates) ? candidates : []
  const key = winPathKey(hitRoot)
  const exact = list.find(candidate => winPathKey(candidate.root) === key)
  if (exact !== undefined) return exact
  const placement = niubashPlacementOf(hitRoot, pinVersion)
  return placement === undefined ? undefined : list.find(candidate => candidate.placement === placement)
}

/**
 * Whether a candidate path is a WSL launcher rather than a POSIX bash over
 * this filesystem. Both spellings are normalized to backslashes and
 * lowercased first, so `%SystemRoot%` variants and mixed separators still
 * match. `System32\bash.exe` is the WSL distribution launcher; the Store
 * alias under `WindowsApps` resolves to the same program.
 *
 * @param {string} value - candidate path.
 * @returns {boolean} true when the path must not be selected.
 */
export function isWslBashPath (value) {
  const normalized = String(value).replaceAll('/', '\\').toLowerCase()
  return normalized.endsWith('\\windows\\system32\\bash.exe')
    || normalized.endsWith('\\microsoft\\windowsapps\\bash.exe')
}

/**
 * The one-line cmd probe for detection: an `if exist` per candidate (each
 * hit echoes its concrete path behind a marker) followed by `where bash`.
 *
 * The marker is the echo's ONLY payload, so the parser reads candidates in
 * list order before the PATH hits. `where` exits non-zero when it finds
 * nothing and prints an INFO line to stdout — the whole probe therefore
 * judges by CONTENT (`@@` markers and path-shaped lines), never by exit
 * status.
 *
 * @returns {string} the probe command for the cmd.exe login shell.
 */
export function buildBashProbeScript () {
  const probes = WIN_BASH_CANDIDATES.map(candidate => `if exist "${candidate}" echo @@${candidate}`)
  return `${probes.join(' & ')} & where bash`
}

/**
 * Parse the detection probe's output into ordered, de-duplicated candidates.
 *
 * `@@`-marked lines are the well-known hits (list order preserved);
 * remaining lines are `where bash` output, kept only when they look like an
 * absolute Windows path naming bash. WSL launcher spellings are dropped
 * here — the single choke point both probe halves flow through — and
 * duplicates collapse case-insensitively (Windows paths).
 *
 * @param {string} stdout - the probe's collected stdout.
 * @returns {string[]} concrete candidate paths, most preferred first.
 */
export function parseBashProbeOutput (stdout) {
  const found = []
  const seen = new Set()
  for (const rawLine of String(stdout ?? '').split(/\r?\n/u)) {
    const line = rawLine.trim()
    if (line === '') continue
    let candidate
    if (line.startsWith('@@')) candidate = line.slice(2)
    else if (/^[A-Za-z]:[\\/]/u.test(line) && /bash(\.exe)?$/iu.test(line)) candidate = line
    else continue
    if (isWslBashPath(candidate)) continue
    const key = candidate.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    found.push(candidate)
  }
  return found
}

/**
 * The cmd prefix a provisioned payload's bash needs in front of its launch
 * line.
 *
 * The niubash `bash.exe` shim locates its engine (`niu.exe`, parked at the
 * tree root) through `NIU_SHELL` or PATH; a bare invocation from an arbitrary
 * cwd would answer "cannot locate niu.exe". Prepending the tree root and its
 * `winuxcmd\usr\bin` to PATH fixes that — and, as a deliberate side effect,
 * puts the payload's own git/rg/awk on the PATH of every script that bash
 * runs, which is what makes remote glob/grep and git tracking work on a
 * host that had neither. `set` is a cmd builtin, so the prefix adds no
 * program call beyond the login shell itself.
 *
 * @param {string} installRoot - the provisioned tree's root (Windows spelling).
 * @returns {string} a cmd prefix ending in `& `, safe to prepend.
 */
export function bashLaunchPrefix (installRoot) {
  const root = String(installRoot).replace(/[\\/]+$/u, '')
  return `set "PATH=${root};${root}\\winuxcmd\\usr\\bin;%PATH%" & `
}

/**
 * The cwd spelling a win host's bash script should `cd` into.
 *
 * Session paths on Windows hosts travel as SFTP absolutes (`/D:/code`), and
 * the drive-letter spelling is what a native-Windows bash resolves: strip
 * the SFTP leading slash and keep forward separators (`D:/code`). Anything
 * else passes through with separators unified.
 *
 * @param {string} value - a remote absolute path (SFTP or Windows spelling).
 * @returns {string} the path as bash on Windows should see it.
 */
export function bashCwdOf (value) {
  const slashed = String(value).replaceAll('\\', '/')
  const drive = /^\/([A-Za-z]):(.*)$/u.exec(slashed)
  if (drive !== null) return `${drive[1]}:${drive[2] === '' ? '/' : drive[2]}`
  return slashed
}

/**
 * Resolve the bash runtime for one Windows-type host: pinned, provisioned,
 * then detected, each rung verified by real execution.
 *
 * The caller (the engine) owns caching; this function is the one network
 * conversation. A pinned `bashPath` that fails verification does NOT fail
 * the host — it degrades to the next rung with a diagnostics entry, because
 * a stale pin must not turn every remote command into a hard error while a
 * working bash sits one rung below. The same applies to a provisioned copy
 * that stopped verifying.
 *
 * Every verification attempt is RECORDED as it happens: each failure becomes
 * a structured entry (`path`, `source`, `exitCode`, `stderrTail` ≤200
 * characters, `durationMs`, `timedOut`, `at`) and the resolution's verdict
 * carries a summary — the last {@link BASH_VERIFY_FAILURE_KEEP} failures, the
 * ordered `tried` list, and the final hit with its rung and cost. The summary
 * rides on the returned bash object (`verify`) AND lands in the engine's
 * per-alias cache via {@link noteBashVerify}, so the detect tool, the panel's
 * status route and the diagnostics stream can all show WHY a host fell back
 * to cmd instead of leaving the failure invisible (the「验证失败无痕迹」bug
 * this replaces: an `undefined` used to swallow everything).
 *
 * @param {object} engine - the live engine (`exec`, `diagnostics`,
 *   `noteBashVerify`).
 * @param {string} alias - host alias.
 * @param {object} [options] - resolution inputs.
 * @param {object} [options.entry] - the host store entry (`bashPath`,
 *   `bashProvisioned`), when one exists.
 * @param {string[]} [options.projectRoots] - mounted project roots on this
 *   host (Windows spellings), feeding the niubash `project` placement probe.
 * @param {AbortSignal} [options.signal] - caller cancellation.
 * @returns {Promise<{path: string, source: 'pinned'|'provisioned'|'detected', version?: string, prefix?: string, verify?: object} | undefined>}
 *   the verified bash, or undefined when the host has none (cmd fallback).
 */
export async function resolveWinBash (engine, alias, options = {}) {
  const entry = options.entry ?? undefined
  const startedAt = Date.now()
  /** @type {Array<object>} every verification failure, in attempt order. */
  const failures = []
  /** @type {Array<{path: string, source: string, ok: boolean}>} every attempt, in order. */
  const tried = []
  const noteFailure = (path, source, outcome) => {
    failures.push({
      path,
      source,
      exitCode: outcome.exitCode ?? null,
      stderrTail: outcome.stderrTail ?? '',
      durationMs: outcome.durationMs ?? 0,
      timedOut: outcome.timedOut === true,
      at: Date.now(),
    })
  }
  const noteTry = (path, source, ok) => { tried.push({ path, source, ok }) }
  // The resolution's verification summary: the hit (with its rung and cost),
  // the ordered attempt list, and the last few failures — trimmed so a host
  // with many dead candidates cannot grow this without bound.
  const summarize = (hit) => ({
    ran: true,
    durationMs: Date.now() - startedAt,
    ...(hit === undefined ? {} : { hit }),
    tried,
    failures: failures.slice(-BASH_VERIFY_FAILURE_KEEP),
  })
  // Both exits report: the summary lands in the engine's per-alias cache
  // (status route / detect read it there), and rides on the bash object too.
  const finish = (hit) => {
    const summary = summarize(hit)
    engine.noteBashVerify?.(alias, summary)
    return summary
  }
  // Rung 1: the entry's pinned executable. The owner's word counts, but the
  // verification still runs — a pin names a file, not a working shell.
  const pinned = typeof entry?.bashPath === 'string' ? entry.bashPath.trim() : ''
  if (pinned !== '') {
    const outcome = await verifyBashOutcome(engine, alias, pinned, { signal: options.signal })
    noteTry(pinned, 'pinned', outcome.ok === true)
    if (outcome.ok === true) {
      const summary = finish({ path: pinned, source: 'pinned', version: outcome.version, durationMs: outcome.durationMs })
      return { path: pinned, source: 'pinned', version: outcome.version, verify: summary }
    }
    noteFailure(pinned, 'pinned', outcome)
    engine.diagnostics?.record?.(KINDS.degraded, `pinned bashPath did not verify (${pinned} — ${verifyFailurePhrase(outcome)}); falling back to the provisioned copy / detection`, { alias })
  }
  // Rung 2: the copy this plugin deployed, with its PATH prefix so the shim
  // finds its engine. A deployment-time digest check plus this live run is
  // the same two-step proof the provisioner itself applies.
  const provisioned = entry?.bashProvisioned
  if (provisioned !== null && typeof provisioned === 'object' && typeof provisioned.path === 'string' && provisioned.path !== '') {
    const prefix = typeof provisioned.root === 'string' && provisioned.root !== '' ? bashLaunchPrefix(provisioned.root) : ''
    const outcome = await verifyBashOutcome(engine, alias, provisioned.path, { prefix, signal: options.signal })
    noteTry(provisioned.path, 'provisioned', outcome.ok === true)
    if (outcome.ok === true) {
      const summary = finish({ path: provisioned.path, source: 'provisioned', version: outcome.version, durationMs: outcome.durationMs })
      return { path: provisioned.path, source: 'provisioned', prefix, version: outcome.version, verify: summary }
    }
    noteFailure(provisioned.path, 'provisioned', outcome)
    // 结构化降级诊断：主机记录里的部署 bash 实测失败是对用户可见的状态变化
    // （面板弹窗 / detect 输出 / 这条 degraded 都要能对上），不再是静默回落。
    engine.diagnostics?.record?.(KINDS.degraded, `provisioned bash did not verify (${provisioned.path} — ${verifyFailurePhrase(outcome)}); falling back to detection`, { alias })
  }
  // Rung 3a: the niubash default placements (only when no record names a
  // tree). One sweep exec for (manifest.json OR the deployment receipt) +
  // `bash.exe` existence, then real executions in placement order until one
  // candidate answers for itself — identical trust discipline to the
  // well-known sweep below.
  const niubash = niubashCandidates(entry, Array.isArray(options.projectRoots) ? options.projectRoots : [])
  if (niubash.length > 0) {
    const pin = resolvePayloadPin()
    const exeRelative = pin.executableRelativePath.replaceAll('/', '\\')
    const outcome = await engine.exec(alias, buildNiubashProbeScript(niubash), { timeoutMs: 15_000, signal: options.signal })
    const hitRoots = parseBashProbeOutput(outcome.stdout)
    for (const hitRoot of hitRoots) {
      // cmd expands %VAR% at line-parse time, so a hit's echo is the
      // CONCRETE root (`C:\Users\…`), while the user/legacy candidate roots
      // are `%USERPROFILE%` templates — equality can never hit. Match
      // through the suffix judgment (project stays exact-equality).
      const candidate = niubashCandidateOfHit(hitRoot, niubash, pin.version)
      if (candidate === undefined) continue
      const path = `${hitRoot.replace(/[\\/]+$/u, '')}\\${exeRelative}`
      const prefix = bashLaunchPrefix(hitRoot)
      const verified = await verifyBashOutcome(engine, alias, path, { prefix, signal: options.signal })
      noteTry(path, 'detected', verified.ok === true)
      if (verified.ok !== true) {
        noteFailure(path, 'detected', verified)
        continue
      }
      // Cache the presence fact for the injection gate: a probed-and-working
      // niubash placement is exactly "探测到三级路径之一存在且可用".
      engine.noteNiubashPresence?.(alias, {
        root: hitRoot.replace(/[\\/]+$/u, ''),
        path,
        version: verified.version,
        releaseTag: pin.releaseTag,
        placement: candidate.placement,
        source: 'probe',
      })
      const summary = finish({ path, source: 'detected', version: verified.version, durationMs: verified.durationMs })
      return { path, source: 'detected', prefix, version: verified.version, verify: summary }
    }
  }
  // Rung 3: detection. One sweep exec for existence, then real executions in
  // list order until one candidate answers for itself.
  const outcome = await engine.exec(alias, buildBashProbeScript(), { timeoutMs: 15_000, signal: options.signal })
  const candidates = parseBashProbeOutput(outcome.stdout)
  for (const candidate of candidates.slice(0, WIN_BASH_VERIFY_LIMIT)) {
    const verified = await verifyBashOutcome(engine, alias, candidate, { signal: options.signal })
    noteTry(candidate, 'detected', verified.ok === true)
    if (verified.ok !== true) {
      noteFailure(candidate, 'detected', verified)
      continue
    }
    const summary = finish({ path: candidate, source: 'detected', version: verified.version, durationMs: verified.durationMs })
    return { path: candidate, source: 'detected', version: verified.version, verify: summary }
  }
  finish(undefined)
  return undefined
}
