/**
 * The Niubash load-path probe, presence cache, auto-deploy kick, and the
 * store record they rely on (cd212c3 + 4dc6202).
 *
 * Five contracts, each with its own section:
 *
 *   1. **niubashCandidates** — the ordered three-level default placements
 *      (project roots, then `%USERPROFILE%`, then the legacy store root), a
 *      recorded `bashProvisioned` suppressing the whole list;
 *   2. **buildNiubashProbeScript** — one cmd sweep, (`manifest.json` OR the
 *      `.provisioned.json` receipt) AND the bash executable per candidate,
 *      `@@<root>` markers only, cmd builtins exclusively; the rung-3a
 *      hit→candidate match then judges each echoed
 *      root by SUFFIX (`niubashPlacementOf` via `niubashCandidateOfHit`),
 *      because cmd expands `%VAR%` while PARSING the probe line — a real
 *      echo carries the CONCRETE root the `%USERPROFILE%` template candidate
 *      can never equal (999f24f) — with sibling directories
 *      (`\niubash-extra`, `\bash\<version>-old`) and unknown roots anchored
 *      out; a receipt-only tree (manifest lost, bash.exe + receipt present)
 *      is discoverable, which is the whole point of the OR;
 *   3. **the engine's presence cache** — `noteNiubashPresence` /
 *      `niubashPresenceOf` is the synchronous fact the injection gate reads;
 *      the project-placement bases come from the filesystem router's roots
 *      flipped into Windows spelling (`#projectRootsOf`);
 *   4. **kickNiubashAutoDeploy** — the gate matrix (win + `niubashAutoDeploy`
 *      + no record → one kick; concurrent second kick is a no-op; a record
 *      stands down; non-win/unconfigured/disposed are no-ops; a failure is
 *      recorded and clears the guard so the next connection can retry once)
 *      with the placement pinned to the user-directory default;
 *   5. **the job registry** — one run per alias, snapshots that carry exactly
 *      the documented fields (no controller, no promise), `cancel` as the ONE
 *      cancellation (settles as cancelled, no degraded diagnostic), `dispose`
 *      aborting an airborne run, and the auto-deploy kick sharing that same
 *      per-alias guard with a manual `startNiubashJob` in both directions;
 *   6. **acquire** — a NEW connection kicks exactly once (a scripted ssh2
 *      client takes the handshake's place — no socket), a cache hit never
 *      kicks.
 *
 * Everything runs offline: ssh2 is a scripted stand-in package that the
 * sandbox copy of lib/ resolves FIRST (its own node_modules wins over the
 * peer root), execs answer from scripts, and `globalThis.fetch` throws.
 *
 * Run: node tests/niubash-engine-smoke.mjs
 */

import { createRequire } from 'node:module'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// The engine chain resolves the DSH peer packages at module load (remote-fs.js
// via bash-payload.js); without an assembled (or generated stub) tree there is
// nothing to resolve against.
const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('\n=== niubash engine smoke ===\n')
  console.log('  SKIP  DSH_CORE_ROOT is not set (engine.js needs @deepseek-ai/dsh-fs)')
  console.log('\n=== 0 passed, 0 failed, 1 suite skipped ===')
  process.exit(0)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== niubash engine smoke ===\n')

// ---------------------------------------------------------------------------
// Sandbox: a lib/ copy plus a scripted ssh2 package. `requirePeer('ssh2')`
// tries the package tree next to the module first, so the COPY resolves the
// stand-in while the real ssh2 (a repo devDependency) is never loaded — and
// therefore never opens a socket.
// ---------------------------------------------------------------------------

const sandbox = mkdtempSync(path.join(tmpdir(), 'dsh-niubash-engine-'))
mkdirSync(path.join(sandbox, 'lib'), { recursive: true })
for (const file of readdirSync(path.join(pluginRoot, 'lib'))) copyFileSync(path.join(pluginRoot, 'lib', file), path.join(sandbox, 'lib', file))

const ssh2Stub = `\
'use strict'
const { EventEmitter } = require('node:events')
const instances = []
class Client extends EventEmitter {
  constructor () { super(); instances.push(this) }
  connect (config) {
    this.config = config
    setImmediate(() => this.emit('ready'))
  }
  sftp (callback) { setImmediate(() => callback(null, { __stubSftp: true })) }
  end () { setImmediate(() => this.emit('close')) }
  destroy () {}
}
module.exports = { Client, __instances: instances }
`
mkdirSync(path.join(sandbox, 'node_modules', 'ssh2'), { recursive: true })
writeFileSync(path.join(sandbox, 'node_modules', 'ssh2', 'package.json'), JSON.stringify({ name: 'ssh2', version: '0.0.0-stub', main: 'index.cjs' }))
writeFileSync(path.join(sandbox, 'node_modules', 'ssh2', 'index.cjs'), ssh2Stub)

const winBash = await import(pathToFileURL(path.join(sandbox, 'lib', 'win-bash.js')).href)
const { niubashCandidates, buildNiubashProbeScript, niubashPlacementOf, niubashCandidateOfHit, resolveWinBash } = winBash
const { BASH_PAYLOAD_PIN, BASH_STORE_RELATIVE, NIUBASH_RUNTIME_RELATIVE, resolvePayloadPin } = await import(pathToFileURL(path.join(sandbox, 'lib', 'bash-payload.js')).href)
const { SshWorkspaceEngine, windowsRemotePath, NIUBASH_JOB_TIMEOUT_MS, NIUBASH_JOB_TIMEOUT_MESSAGE } = await import(pathToFileURL(path.join(sandbox, 'lib', 'engine.js')).href)
const { KINDS } = await import(pathToFileURL(path.join(sandbox, 'lib', 'diagnostics.js')).href)
const { HostConfigStore } = await import(pathToFileURL(path.join(sandbox, 'lib', 'store.js')).href)
const { HostStore } = await import(pathToFileURL(path.join(sandbox, 'lib', 'hosts.js')).href)

const sandboxRequire = createRequire(path.join(sandbox, 'noop.cjs'))
const { __instances: ssh2Instances } = sandboxRequire('ssh2')

// No real network anywhere in this suite.
globalThis.fetch = (input) => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input)
  throw new Error(`no-network-in-test: fetch(${url})`)
}

const NIUBASH_USER_ROOT = `%USERPROFILE%\\${NIUBASH_RUNTIME_RELATIVE}`
const NIUBASH_LEGACY_ROOT = `%USERPROFILE%\\${BASH_STORE_RELATIVE}\\${resolvePayloadPin().version}`
// What a real cmd.exe echoes back: %VAR% expands while cmd PARSES the probe
// line, so a hit marker carries the CONCRETE root — never the template
// spelling the candidate list was built with. Every probe-echo fake in this
// suite uses these concrete spellings (a template-spelled echo could only
// ever self-prove through the exact-match branch, which real cmd never
// exercises for the user/legacy levels).
const CONCRETE_USER_ROOT = `C:\\Users\\ao\\${NIUBASH_RUNTIME_RELATIVE}`
const CONCRETE_LEGACY_ROOT = `C:\\Users\\ao\\${BASH_STORE_RELATIVE}\\${resolvePayloadPin().version}`

/** Poll until the predicate holds (the kick is fire-and-forget by design). */
async function until (predicate, { timeoutMs = 2000 } = {}) {
  const started = Date.now()
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('condition not met within the timeout')
    await new Promise(resolve => setImmediate(resolve))
  }
}

/** A hermetic host store (never the developer's real dsh-ssh.json). */
function hermeticStore (label) {
  const home = mkdtempSync(path.join(tmpdir(), `dsh-niubash-engine-store-${label}-`))
  return { home, store: new HostStore(path.join(home, 'ssh-config'), new HostConfigStore(path.join(home, 'store.json'))) }
}

// ---------------------------------------------------------------------------
console.log('[niubashCandidates: the ordered three-level default placements]')

{
  const candidates = niubashCandidates(undefined, [])
  check('an unconfigured host gets the user placement first',
    candidates.length === 2 && candidates[0].root === NIUBASH_USER_ROOT && candidates[0].placement === 'user',
    JSON.stringify(candidates))
  check('the legacy store root (pin version) is probed last',
    candidates[1].root === NIUBASH_LEGACY_ROOT && candidates[1].placement === 'legacy',
    JSON.stringify(candidates[1]))

  const withProjects = niubashCandidates(undefined, ['D:\\repo', 'D:/two/', '', '   '])
  // Only TRAILING separators are stripped: the Windows spelling is the
  // caller's contract (#projectRootsOf maps through windowsRemotePath), so
  // interior separators pass through verbatim.
  check('project roots come first, one candidate per mounted workspace, trailing separators stripped',
    withProjects.length === 4
    && withProjects[0].root === `D:\\repo\\${NIUBASH_RUNTIME_RELATIVE}` && withProjects[0].placement === 'project'
    && withProjects[1].root === `D:/two\\${NIUBASH_RUNTIME_RELATIVE}` && withProjects[1].placement === 'project',
    JSON.stringify(withProjects))
  check('blank project roots are filtered out', withProjects.slice(2).every(candidate => candidate.placement !== 'project'))

  const recorded = { bashProvisioned: { path: 'C:\\x\\bash.exe', root: 'C:\\x', version: '9', sha256: 'a'.repeat(64), provisionedAt: 1 } }
  check('a recorded bashProvisioned suppresses the whole default list (rung 2 owns it)',
    niubashCandidates(recorded, ['D:\\repo']).length === 0)
}

// ---------------------------------------------------------------------------
console.log('\n[buildNiubashProbeScript: one cmd sweep, markers only]')

{
  const candidates = niubashCandidates(undefined, ['D:\\repo'])
  const script = buildNiubashProbeScript(candidates)
  const exeRelative = resolvePayloadPin().executableRelativePath.replaceAll('/', '\\')
  check('every candidate checks (manifest OR the receipt) AND its bash executable, then echoes the root',
    candidates.every(candidate => script.includes(
      `if exist "${candidate.root}\\manifest.json" if exist "${candidate.root}\\${exeRelative}" echo @@${candidate.root}`,
    ) && script.includes(
      `if exist "${candidate.root}\\.provisioned.json" if exist "${candidate.root}\\${exeRelative}" echo @@${candidate.root}`,
    )), script)
  check('each candidate emits exactly two clauses (manifest / receipt), joined with cmd & in candidate order',
    script.split(' & ').length === candidates.length * 2
    && script.indexOf('manifest.json') < script.indexOf('.provisioned.json'), script)
  check('the probe EXECUTES nothing (if exist / echo only — the cmd red line)',
    !/where |dir |type |bash --/u.test(script), script)
  check('the executable relative path rides in Windows spelling',
    !script.includes('/') || !script.includes('winuxcmd/usr'), script)
}

// ---------------------------------------------------------------------------
console.log('\n[resolveWinBash rung 3a: probe, then verify, then believe]')

/** An engine double with scripted exec answers and a presence spy. */
function probeEngine (steps) {
  const calls = []
  const presence = []
  const diagnostics = []
  const engine = {
    diagnostics: { record: (kind, message, meta) => { diagnostics.push({ kind, message, meta }) } },
    noteNiubashPresence (alias, info) { presence.push({ alias, info }) },
    async exec (_alias, command, options) {
      calls.push({ command, options })
      const step = steps.shift()
      if (step === undefined) throw new Error(`unexpected exec: ${command}`)
      return { success: step.success ?? true, exitCode: step.exitCode ?? 0, stdout: step.stdout ?? '', stderr: '', timedOut: false, truncated: false, durationMs: 0 }
    },
  }
  return { engine, calls, presence, diagnostics }
}

const BASH_VERSION = 'GNU bash, version 5.2.26(1)-release (x86_64-pc-msys)\r\n'
{
  // The echo carries the CONCRETE root (cmd expands %VAR% while parsing the
  // probe line), so this hit pairs with its candidate through the suffix
  // judgment — the `%USERPROFILE%` spelling below is what the candidate list
  // was built with, and equality against it could never match this echo.
  const { engine, calls, presence } = probeEngine([
    { stdout: `@@${CONCRETE_USER_ROOT}\r\n` },
    { stdout: BASH_VERSION },
  ])
  const bash = await resolveWinBash(engine, 'w', { entry: {} })
  const exeRelative = resolvePayloadPin().executableRelativePath.replaceAll('/', '\\')
  check('a concrete-echo placement hit is verified by real execution before it is believed',
    calls.length === 2 && calls[0].command.includes('if exist') && !calls[0].command.includes('where bash')
    && calls[1].command.endsWith(`"${CONCRETE_USER_ROOT}\\${exeRelative}" --version`),
    JSON.stringify(calls.map(call => call.command)))
  check('the verified placement answers as detected, with its PATH prefix built from the echoed CONCRETE root',
    bash?.source === 'detected' && bash.path === `${CONCRETE_USER_ROOT}\\${exeRelative}`
    && bash.prefix === `set "PATH=${CONCRETE_USER_ROOT};${CONCRETE_USER_ROOT}\\winuxcmd\\usr\\bin;%PATH%" & `,
    JSON.stringify(bash))
  check('the hit reached its candidate WITHOUT equality (echo ≠ the template root the candidate was built with)',
    CONCRETE_USER_ROOT !== NIUBASH_USER_ROOT && bash !== undefined,
    JSON.stringify({ echo: CONCRETE_USER_ROOT, candidate: NIUBASH_USER_ROOT }))
  check('the probe-proven placement lands in the engine presence cache with the concrete root (the injection gate reads it)',
    presence.length === 1 && presence[0].info.root === CONCRETE_USER_ROOT
    && presence[0].info.placement === 'user' && presence[0].info.source === 'probe'
    && presence[0].info.releaseTag === resolvePayloadPin().releaseTag && presence[0].info.version === BASH_VERSION.trim(),
    JSON.stringify(presence))
}

{
  // Both placement hits echo their concrete roots; each fails its own
  // --version verification, so neither is cached or returned and resolution
  // falls through to the well-known sweep.
  const { engine, calls, presence } = probeEngine([
    { stdout: `@@${CONCRETE_USER_ROOT}\r\n@@${CONCRETE_LEGACY_ROOT}\r\n` },
    { stdout: '', success: false, exitCode: 1 },
    { stdout: '', success: false, exitCode: 1 },
    { stdout: '' },
  ])
  const bash = await resolveWinBash(engine, 'w', { entry: {} })
  check('a placement whose bash stops verifying is skipped, the next candidate gets its turn',
    calls.length === 4 && calls[1].command.includes(`${CONCRETE_USER_ROOT}\\winuxcmd`)
    && calls[2].command.includes(CONCRETE_LEGACY_ROOT),
    JSON.stringify(calls.map(call => call.command)))
  check('the failed verifications ran against the echoed CONCRETE roots (never a template spelling)',
    calls[1].command.includes(CONCRETE_USER_ROOT) && !calls[1].command.includes('%USERPROFILE%')
    && calls[2].command.includes(CONCRETE_LEGACY_ROOT) && !calls[2].command.includes('%USERPROFILE%'),
    JSON.stringify(calls.map(call => call.command)))
  check('no unverifiable candidate is cached or returned', presence.length === 0 && bash === undefined, JSON.stringify({ presence, bash }))
}

{
  // The other two levels, each with the echo real cmd would produce:
  //  - `legacy` — the concrete store root carrying the pinned version;
  //  - `project` — the candidate roots are already concrete (built from the
  //    mounted roots), so cmd echoes them verbatim and the match is the
  //    designed exact branch (normalized key, not raw string equality).
  const legacy = await (async () => {
    const { engine, calls, presence } = probeEngine([
      { stdout: `@@${CONCRETE_LEGACY_ROOT}\r\n` },
      { stdout: BASH_VERSION },
    ])
    return { bash: await resolveWinBash(engine, 'w', { entry: {} }), calls, presence }
  })()
  const exeRelative = resolvePayloadPin().executableRelativePath.replaceAll('/', '\\')
  check('a legacy-store hit is matched by its pinned-version tail and verified',
    legacy.bash?.source === 'detected' && legacy.bash.path === `${CONCRETE_LEGACY_ROOT}\\${exeRelative}`
    && legacy.calls.length === 2 && legacy.calls[1].command.includes(CONCRETE_LEGACY_ROOT),
    JSON.stringify(legacy))
  check('the legacy hit records presence with the concrete root and the legacy placement',
    legacy.presence.length === 1 && legacy.presence[0].info.placement === 'legacy'
    && legacy.presence[0].info.root === CONCRETE_LEGACY_ROOT && legacy.presence[0].info.root !== NIUBASH_LEGACY_ROOT,
    JSON.stringify(legacy.presence))

  const projectRoot = `D:\\repo\\${NIUBASH_RUNTIME_RELATIVE}`
  const project = await (async () => {
    const { engine, calls, presence } = probeEngine([
      { stdout: `@@${projectRoot}\r\n` },
      { stdout: BASH_VERSION },
    ])
    return { bash: await resolveWinBash(engine, 'w', { entry: {}, projectRoots: ['D:\\repo'] }), calls, presence }
  })()
  check('a project-placement hit (echo = the concrete candidate root) matches exactly and is verified',
    project.bash?.source === 'detected' && project.bash.path === `${projectRoot}\\${exeRelative}`
    && project.calls.length === 2 && project.calls[1].command.includes(projectRoot),
    JSON.stringify(project))
  check('the project hit records presence with the project placement',
    project.presence.length === 1 && project.presence[0].info.placement === 'project'
    && project.presence[0].info.root === projectRoot, JSON.stringify(project.presence))
}

{
  // A concrete root that is NONE of the candidates and carries neither
  // placement layout (it merely ends in `\niubash`, not the full user tail)
  // is skipped: no verification, no presence — resolution falls to the
  // well-known sweep.
  const { engine, calls, presence } = probeEngine([
    { stdout: '@@C:\\Users\\ao\\tools\\niubash\r\n' },
    { stdout: '' },
  ])
  const bash = await resolveWinBash(engine, 'w', { entry: {} })
  check('a concrete echo naming no probed placement is skipped without a verification',
    calls.length === 2 && calls[1].command.includes('where bash')
    && calls.every(call => !call.command.includes('C:\\Users\\ao\\tools')),
    JSON.stringify(calls.map(call => call.command)))
  check('the unknown root is neither cached nor returned', presence.length === 0 && bash === undefined, JSON.stringify({ presence, bash }))
}

// ---------------------------------------------------------------------------
console.log('\n[rung 3a with a receipt-only tree: the OR keeps a manifest-less deployment discoverable]')

{
  // 部署副本缺清单（git 检出没有暂存 manifest、旧版本部署没写清单）而
  // `.provisioned.json` 回执在：探测脚本从回执子句命中同一个 @@ 标记，
  // 解析、验证、presence 写入的路径与清单命中完全一致——后续的
  // `--version` 实测照旧把关，放宽的只是存在性判据。
  const exeRelative = resolvePayloadPin().executableRelativePath.replaceAll('/', '\\')
  const { engine, calls, presence } = probeEngine([
    { stdout: `@@${CONCRETE_USER_ROOT}\r\n` },
    { stdout: BASH_VERSION },
  ])
  const bash = await resolveWinBash(engine, 'w', { entry: {} })
  check('the sweep still carries BOTH marker clauses (manifest first, receipt second)',
    calls[0].command.includes(`if exist "${NIUBASH_USER_ROOT}\\manifest.json"`)
    && calls[0].command.includes(`if exist "${NIUBASH_USER_ROOT}\\.provisioned.json"`)
    && calls[0].command.indexOf('manifest.json') < calls[0].command.indexOf('.provisioned.json'),
    calls[0].command)
  check('a receipt-only tree verifies and answers as detected (the record-loss case is recovered)',
    bash?.source === 'detected' && bash.path === `${CONCRETE_USER_ROOT}\\${exeRelative}`, JSON.stringify(bash))
  check('the receipt-only discovery still lands in the presence cache (no trust shortcut)',
    presence.length === 1 && presence[0].info.root === CONCRETE_USER_ROOT, JSON.stringify(presence))
}

// ---------------------------------------------------------------------------
console.log('\n[niubashPlacementOf / niubashCandidateOfHit: the suffix judgment and its boundaries]')

{
  const pinVersion = resolvePayloadPin().version
  const candidates = niubashCandidates(undefined, ['D:\\repo'])
  check('the concrete user layout judges as user', niubashPlacementOf(CONCRETE_USER_ROOT, pinVersion) === 'user')
  check('separator, case and trailing-separator spellings normalize into the judgment',
    niubashPlacementOf(`c:/users/ao/${NIUBASH_RUNTIME_RELATIVE.replaceAll('\\', '/')}/`, pinVersion) === 'user'
    && niubashPlacementOf(CONCRETE_USER_ROOT.toUpperCase(), pinVersion) === 'user',
    `forward-slash → ${niubashPlacementOf(`c:/users/ao/${NIUBASH_RUNTIME_RELATIVE.replaceAll('\\', '/')}/`, pinVersion)}, upper → ${niubashPlacementOf(CONCRETE_USER_ROOT.toUpperCase(), pinVersion)}`)
  check('the concrete legacy layout judges as legacy', niubashPlacementOf(CONCRETE_LEGACY_ROOT, pinVersion) === 'legacy')
  check('a legacy tail carrying a foreign version never judges as legacy',
    niubashPlacementOf(`C:\\Users\\ao\\${BASH_STORE_RELATIVE}\\0.0.0-not-the-pin`, pinVersion) === undefined)
  check('the niubash sibling directory is boundary-anchored (never judges as user)',
    niubashPlacementOf(`${CONCRETE_USER_ROOT}-extra`, pinVersion) === undefined)
  check('the version sibling directory is boundary-anchored (never judges as legacy)',
    niubashPlacementOf(`${CONCRETE_LEGACY_ROOT}-old`, pinVersion) === undefined)
  check('a bare trailing \\niubash without the .dsh layout judges as nothing',
    niubashPlacementOf('C:\\tools\\niubash', pinVersion) === undefined)

  check('candidateOfHit: the concrete user echo maps to the user candidate',
    niubashCandidateOfHit(CONCRETE_USER_ROOT, candidates, pinVersion)?.placement === 'user')
  check('candidateOfHit: the concrete legacy echo maps to the legacy candidate',
    niubashCandidateOfHit(CONCRETE_LEGACY_ROOT, candidates, pinVersion)?.placement === 'legacy')
  check('candidateOfHit: the project echo (already concrete) maps by the normalized exact key',
    niubashCandidateOfHit(`d:/repo/${NIUBASH_RUNTIME_RELATIVE.replaceAll('\\', '/')}`, candidates, pinVersion)?.placement === 'project')
  check('candidateOfHit: sibling and unknown concrete roots map to nothing',
    niubashCandidateOfHit(`${CONCRETE_USER_ROOT}-extra`, candidates, pinVersion) === undefined
    && niubashCandidateOfHit(`${CONCRETE_LEGACY_ROOT}-old`, candidates, pinVersion) === undefined
    && niubashCandidateOfHit('C:\\nowhere\\at\\all', candidates, pinVersion) === undefined)
  check('candidateOfHit: a judged placement with no candidate of that level maps to nothing',
    niubashCandidateOfHit(CONCRETE_USER_ROOT, [], pinVersion) === undefined
    && niubashCandidateOfHit(CONCRETE_LEGACY_ROOT, candidates.filter(candidate => candidate.placement !== 'legacy'), pinVersion) === undefined)
}

{
  const { engine, calls } = probeEngine([{ stdout: BASH_VERSION }])
  await resolveWinBash(engine, 'w', { entry: { bashProvisioned: { path: 'C:\\x\\bash.exe', root: 'C:\\x', version: '9', sha256: 'a'.repeat(64), provisionedAt: 1 } } })
  check('a recorded deployment skips the niubash probe entirely (rung 2 already owns it)',
    calls.length === 1 && !calls[0].command.includes('manifest.json'), JSON.stringify(calls.map(call => call.command)))
}

// ---------------------------------------------------------------------------
console.log('\n[the engine presence cache and the project-placement bases]')

{
  const { store, home } = hermeticStore('presence')
  const engine = new SshWorkspaceEngine({ store })
  try {
    check('a fresh engine reports no presence', engine.niubashPresenceOf('w') === undefined)
    engine.noteNiubashPresence('w', { root: 'C:\\x\\niubash', version: '9.9.9', placement: 'user', source: 'provisioned' })
    const cached = engine.niubashPresenceOf('w')
    check('noteNiubashPresence retains the fact with its arrival time',
      cached?.root === 'C:\\x\\niubash' && cached?.placement === 'user' && Number.isInteger(cached?.at), JSON.stringify(cached))
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

{
  // lastVerify 缓存：与 presence 同一套内存纪律（到达时间打点、不进
  // store schema），是 detect 工具与面板 /niubash/status 共读的事实。
  const { store, home } = hermeticStore('bashverify')
  const engine = new SshWorkspaceEngine({ store })
  try {
    check('a fresh engine has no bash verification at all', engine.bashVerifyOf('w') === undefined)
    engine.noteBashVerify('w', { ran: true, hit: { path: 'C:\\x\\bash.exe', source: 'provisioned' }, tried: [], failures: [] })
    const cached = engine.bashVerifyOf('w')
    check('noteBashVerify keeps the summary and stamps its arrival time',
      cached?.ran === true && cached?.hit?.source === 'provisioned' && Number.isInteger(cached?.at), JSON.stringify(cached))
    engine.noteBashVerify('w', { ran: true, tried: [{ path: 'C:\\dead\\bash.exe', source: 'pinned', ok: false }], failures: [{ path: 'C:\\dead\\bash.exe', exitCode: 1, timedOut: false }] })
    const latest = engine.bashVerifyOf('w')
    check('the newest verification replaces the previous one per alias',
      latest?.hit === undefined && latest?.failures?.[0]?.exitCode === 1, JSON.stringify(latest))
    check('another alias is untouched', engine.bashVerifyOf('other') === undefined)
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

{
  // #projectRootsOf feeds rung 3a its level-1 bases: the router's served roots
  // for THIS host, flipped into Windows spelling.
  const { store, home } = hermeticStore('roots')
  const entryStore = store.entryStore
  entryStore.create({ alias: 'w', host: 'w.example', user: 'u', auth: { kind: 'agent' }, os: 'win' })
  const engine = new SshWorkspaceEngine({ store })
  const steps = []
  const calls = []
  const client = {
    exec (command, _options, callback) {
      calls.push(command)
      const step = steps.shift() ?? { stdout: '' }
      const stream = {
        stderr: { on () {} },
        on (event, handler) {
          if (event === 'data' && step.stdout !== '') handler(Buffer.from(step.stdout))
          else if (event === 'close') handler(step.code ?? 0)
        },
        signal () {},
        close () {},
        end () {},
      }
      callback(undefined, stream)
    },
    end () {},
  }
  engine.pool.set('w', { alias: 'w', client, sftp: undefined, streamSftp: undefined, idleAt: Date.now(), inFlight: 0, holds: 0, broken: false, agentForward: false, dialect: undefined, loginDialect: undefined, bash: undefined, resolvingBash: false })
  engine.fs = { listRoots: () => ['ssh://w/D:/repo', 'ssh://other/X', '/local/path'] }
  steps.push({ stdout: '' }, { stdout: '' }) // niubash sweep, well-known sweep — both silent
  try {
    const bash = await engine.remoteBash('w')
    check('a pinned win with silent sweeps resolves to none', bash === undefined, JSON.stringify(bash))
    check('the niubash sweep carries the mounted project root in Windows spelling',
      calls[0]?.includes(`if exist "D:\\repo\\${NIUBASH_RUNTIME_RELATIVE}\\manifest.json"`), calls[0])
    check('the sweep carries the user and legacy levels after the project level',
      calls[0]?.includes(`if exist "${NIUBASH_USER_ROOT}\\manifest.json"`)
      && calls[0]?.indexOf(`D:\\repo\\${NIUBASH_RUNTIME_RELATIVE}`) < calls[0]?.indexOf(NIUBASH_USER_ROOT)
      && calls[0]?.includes(`if exist "${NIUBASH_LEGACY_ROOT}\\manifest.json"`), calls[0])
    check('other hosts\' roots and non-ssh paths never reach the sweep',
      !calls[0]?.includes('other') && !calls[0]?.includes('/local/path'), calls[0])
    check('windowsRemotePath flips the SFTP drive spelling', windowsRemotePath('/D:/repo') === 'D:\\repo')
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
console.log('\n[kickNiubashAutoDeploy: the gate matrix]')

/** A real engine wired for kick observation: everything behind the gate is a double. */
function kickHarness (storeLabel) {
  const { store, home } = hermeticStore(storeLabel)
  const engine = new SshWorkspaceEngine({ store })
  const touched = { execRaw: [], statPaths: [], withSftp: 0 }
  let loginGate = Promise.resolve('cmd')
  engine.loginDialect = () => loginGate
  engine.execRaw = async (_alias, command) => {
    touched.execRaw.push(command)
    return { success: true, exitCode: 0, stdout: command.includes('--version') ? 'GNU bash, version 5.2.26(1)-release\r\n' : 'C:\\Users\\u\r\n', stderr: '', timedOut: false, truncated: false, durationMs: 0 }
  }
  engine.withSftp = async (_alias, operation) => {
    touched.withSftp += 1
    return await operation({
      stat (target, callback) { touched.statPaths.push(target); callback(null, null) },
    })
  }
  return { engine, store, home, touched, setLoginGate: maker => { loginGate = maker() } }
}

{
  const { engine, store, home, touched } = kickHarness('matrix')
  try {
    store.entryStore.create({ alias: 'auto-win', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win', niubashAutoDeploy: true })
    const kicked = engine.kickNiubashAutoDeploy('auto-win')
    check('win + niubashAutoDeploy + no record → the kick starts', kicked === true, String(kicked))
    check('the kick is registered as a running JOB immediately (the shared guard)',
      engine.niubashJobOf('auto-win')?.running === true)
    await until(() => engine.niubashJobOf('auto-win')?.running !== true)
    check('the kicked deployment targets the user-directory placement (the receipt stat names it)',
      touched.statPaths[0] === `/C:/Users/u/.dsh/runtimes/plugins/dsh-ssh-workspace/niubash/.provisioned.json`
      && touched.statPaths[0].includes(NIUBASH_RUNTIME_RELATIVE.replaceAll('\\', '/')),
      JSON.stringify(touched.statPaths))
    check('the offline failure is recorded as a degraded diagnostic (never silent)',
      engine.diagnostics.list().some(entry => entry.kind === KINDS.degraded && entry.message.includes('niubash auto-deploy failed')),
      JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))
    check('the guard cleared after the failure (the next connection may retry once)',
      engine.niubashJobOf('auto-win')?.running === false)
    check('a kick after a failure starts again (键删后可再补一次)', engine.kickNiubashAutoDeploy('auto-win') === true)
    await until(() => engine.niubashJobOf('auto-win')?.running !== true)

    // A record that raced in (a dialog init finishing first) stands the kick down.
    const record = { path: 'C:\\Users\\u\\x\\bash.exe', root: 'C:\\Users\\u\\x', version: '9', sha256: 'a'.repeat(64), provisionedAt: Date.now() }
    store.entryStore.mutateHosts(entries => entries.map(entry => entry.alias === 'auto-win' ? { ...entry, bashProvisioned: record } : entry))
    check('a bashProvisioned record stands the kick down (the recorded target owns the deployment)',
      engine.kickNiubashAutoDeploy('auto-win') === false && engine.niubashJobOf('auto-win')?.running === false)
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

{
  const { engine, store, home } = kickHarness('gates')
  try {
    store.entryStore.create({ alias: 'mac-auto', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'mac', niubashAutoDeploy: true })
    store.entryStore.create({ alias: 'win-manual', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win' })
    check('a non-win host never kicks', engine.kickNiubashAutoDeploy('mac-auto') === false)
    check('a win host without the wish never kicks (absent reads false)',
      engine.kickNiubashAutoDeploy('win-manual') === false)
    check('an unknown alias never kicks', engine.kickNiubashAutoDeploy('nobody') === false)
    engine.dispose()
    check('a disposed engine never kicks', engine.kickNiubashAutoDeploy('win-manual') === false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

{
  const { engine, store, home } = kickHarness('concurrent')
  try {
    store.entryStore.create({ alias: 'auto-win', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win', niubashAutoDeploy: true })
    let release
    engine.loginDialect = () => new Promise(resolve => { release = resolve })
    const first = engine.kickNiubashAutoDeploy('auto-win')
    const second = engine.kickNiubashAutoDeploy('auto-win')
    check('a second kick while one is airborne is a no-op', first === true && second === false, `${first}/${second}`)
    check('exactly one run is in flight', engine.niubashJobOf('auto-win')?.running === true)
    release('cmd')
    await until(() => engine.niubashJobOf('auto-win')?.running !== true)
    check('the airborne run settled (failure recorded; the guard is one-deep, not sticky)',
      engine.diagnostics.list().some(entry => entry.message.includes('niubash auto-deploy failed')))
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
console.log('\n[the job registry: one run per alias, snapshots, cancel, shared guard]')

/** A real engine whose provisioner dependency surface is scripted. */
function jobHarness (label) {
  const { store, home } = hermeticStore(label)
  const engine = new SshWorkspaceEngine({ store })
  const held = { signals: [], release: undefined }
  engine.loginDialect = (alias, options) => new Promise((resolve, reject) => {
    held.signals.push(options?.signal)
    held.release = resolve
    options?.signal?.addEventListener('abort', () => reject(options.signal.reason ?? new Error('aborted')))
  })
  return { engine, store, home, held }
}

{
  const { engine, store, home, held } = jobHarness('job-shape')
  try {
    store.entryStore.create({ alias: 'jwin', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win' })
    check('a host that never ran has no job at all', engine.niubashJobOf('jwin') === null)
    const started = engine.startNiubashJob('jwin', { placement: 'custom', installRoot: 'D:\\runtimes\\niubash', source: 'manual' })
    check('startNiubashJob reports the run it started', started.started === true && started.alreadyRunning === false)
    const job = engine.niubashJobOf('jwin')
    check('the snapshot carries the placement, the install root and the source',
      job.placement === 'custom' && job.installRoot === 'D:\\runtimes\\niubash'
      && job.source === 'manual' && job.running === true && job.finishedAt === null, JSON.stringify(job))
    check('the snapshot exposes exactly the documented fields (no controller / promise leaks)',
      JSON.stringify(Object.keys(job).sort())
        === JSON.stringify(['alias', 'cancelled', 'error', 'finishedAt', 'installRoot', 'ok', 'placement', 'result', 'running', 'source', 'startedAt'].sort()),
      JSON.stringify(Object.keys(job)))
    const list = engine.niubashJobList()
    check('the panel-facing list is snapshots too (same shape, one entry here)',
      list.length === 1 && JSON.stringify(Object.keys(list[0]).sort()) === JSON.stringify(Object.keys(job).sort()),
      JSON.stringify(list))
    const second = engine.startNiubashJob('jwin', { placement: 'user', source: 'manual' })
    check('a second start while one is airborne is a no-op naming the SAME run',
      second.started === false && second.alreadyRunning === true && second.job.startedAt === job.startedAt,
      JSON.stringify(second))
    held.release('posix')
    await until(() => engine.niubashJobOf('jwin')?.running !== true)
    const settled = engine.niubashJobOf('jwin')
    check('a refused host settles as a FAILURE (never as a cancel) with the reason kept',
      settled.ok === false && settled.cancelled === false && settled.error.includes('cmd.exe login shell')
      && typeof settled.finishedAt === 'number', JSON.stringify(settled))
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

{
  // The shared guard is the whole point of one registry: an auto-deploy kick and
  // a manual init can never publish two trees against the same host.
  const { engine, store, home, held } = jobHarness('job-shared')
  try {
    store.entryStore.create({ alias: 'share', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win', niubashAutoDeploy: true })
    const started = engine.startNiubashJob('share', { placement: 'user', source: 'manual' })
    check('a manual run is airborne', started.started === true)
    check('an auto-deploy kick stands down behind the manual run (one guard, not two)',
      engine.kickNiubashAutoDeploy('share') === false)
    held.release('posix')
    await until(() => engine.niubashJobOf('share')?.running !== true)

    let release
    engine.loginDialect = (alias, options) => new Promise((resolve, reject) => {
      release = resolve
      options?.signal?.addEventListener('abort', () => reject(options.signal.reason ?? new Error('aborted')))
    })
    check('the auto kick starts once the manual run settled', engine.kickNiubashAutoDeploy('share') === true)
    const manual = engine.startNiubashJob('share', { placement: 'user', source: 'manual' })
    check('...and a manual init while the auto run is airborne joins it instead of racing it',
      manual.started === false && manual.alreadyRunning === true && manual.job?.source === 'auto',
      JSON.stringify(manual))
    release('posix')
    await until(() => engine.niubashJobOf('share')?.running !== true)
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

{
  // Cancel: the ONLY cancellation. It aborts the provisioner through the job's
  // own signal, settles as `cancelled` (not as a failure), and leaves NO
  // degraded diagnostic — a user's decision is not a fault.
  const { engine, store, home, held } = jobHarness('job-cancel')
  try {
    store.entryStore.create({ alias: 'cwin', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win' })
    engine.startNiubashJob('cwin', { placement: 'user', source: 'manual' })
    const verdict = engine.cancelNiubashJob('cwin')
    check('cancel reports the running job and aborts it',
      verdict.cancelled === true && verdict.job.cancelled === true
      && held.signals.length === 1 && held.signals[0].aborted === true, JSON.stringify(verdict))
    // A1: the reply itself must already be SETTLED. The e2e run returned
    // {cancelled:true, job:{running:true, finishedAt:null}} — the job only
    // reacted if the provisioner noticed the abort, and a parked SFTP write
    // never did. The snapshot must say "stopped" the moment the call returns.
    check('cancel settles the snapshot SYNCHRONOUSLY (running:false, finishedAt set, error null)',
      verdict.job.running === false && typeof verdict.job.finishedAt === 'number'
      && verdict.job.cancelled === true && verdict.job.ok === false && verdict.job.error === null,
      JSON.stringify(verdict.job))
    await until(() => engine.niubashJobOf('cwin')?.running !== true)
    const settled = engine.niubashJobOf('cwin')
    check('a cancelled job settles as cancelled with no error message',
      settled.cancelled === true && settled.ok === false && settled.error === null, JSON.stringify(settled))
    check('a cancellation records NO degraded diagnostic (the user asked for it)',
      !engine.diagnostics.list().some(entry => entry.kind === KINDS.degraded && entry.message.includes('niubash')),
      JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))
    const again = engine.cancelNiubashJob('cwin')
    check('cancelling nothing is a no-op that still reports the settled snapshot',
      again.cancelled === false && again.job.running === false, JSON.stringify(again))
    check('an alias that never ran cancels to a null job',
      engine.cancelNiubashJob('nobody').cancelled === false && engine.cancelNiubashJob('nobody').job === null)
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

{
  // A LATE provisioner settle must not overwrite a verdict the user already
  // saw. The double's loginDialect deliberately IGNORES the abort signal —
  // exactly the shape of the e2e failure, where the provisioner sat in an SFTP
  // callback long after POST /niubash/cancel had answered.
  const { store, home } = hermeticStore('job-late')
  const engine = new SshWorkspaceEngine({ store })
  try {
    store.entryStore.create({ alias: 'late', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win' })
    let release
    engine.loginDialect = () => new Promise(resolve => { release = resolve })
    const started = engine.startNiubashJob('late', { placement: 'user', source: 'manual', timeoutMs: 60_000 })
    check('the harness starts a run that will ignore the abort', started.started === true)
    const verdict = engine.cancelNiubashJob('late')
    const settledAt = verdict.job.finishedAt
    check('cancel settles even though the provisioner has not reacted yet',
      verdict.job.running === false && typeof settledAt === 'number' && verdict.job.cancelled === true,
      JSON.stringify(verdict.job))
    release('posix')
    // Let the provisioner's promise chain run to completion.
    await new Promise(resolve => setTimeout(resolve, 25))
    const after = engine.niubashJobOf('late')
    check('a late provisioner settle cannot resurrect or rewrite the cancelled verdict',
      after.running === false && after.cancelled === true && after.ok === false
      && after.error === null && after.finishedAt === settledAt, JSON.stringify(after))
    check('a cancellation records NO degraded diagnostic (still a decision, not a fault)',
      !engine.diagnostics.list().some(entry => entry.kind === KINDS.degraded && entry.message.includes('niubash')),
      JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))
    // A1: the guard is released synchronously, so the next start is legal even
    // while the old promise is still unwinding.
    const restarted = engine.startNiubashJob('late', { placement: 'user', source: 'manual', timeoutMs: 60_000 })
    check('the same alias can start a new run immediately after a cancel',
      restarted.started === true && restarted.alreadyRunning === false
      && restarted.job.running === true && restarted.job.startedAt !== verdict.job.startedAt,
      JSON.stringify(restarted.job))
    engine.cancelNiubashJob('late')
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

{
  // A2: the total-time watchdog. A 15-minute wait is not a test, so the job
  // takes the ceiling as an option; the production constant is pinned
  // separately below.
  const { engine, store, home, held } = jobHarness('job-timeout')
  try {
    store.entryStore.create({ alias: 'twin', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win' })
    check('the production ceiling is 15 minutes', NIUBASH_JOB_TIMEOUT_MS === 15 * 60_000, String(NIUBASH_JOB_TIMEOUT_MS))
    const started = engine.startNiubashJob('twin', { placement: 'user', source: 'manual', timeoutMs: 20 })
    check('a job with a tiny injected ceiling starts normally', started.job.running === true)
    await until(() => engine.niubashJobOf('twin')?.running !== true)
    const timedOut = engine.niubashJobOf('twin')
    check('the watchdog settles the job as a failure with the documented timeout message',
      timedOut.running === false && timedOut.ok === false && timedOut.cancelled === false
      && timedOut.error === NIUBASH_JOB_TIMEOUT_MESSAGE && typeof timedOut.finishedAt === 'number',
      JSON.stringify(timedOut))
    check('the watchdog aborts the provisioner too (no orphaned upload)',
      held.signals[0]?.aborted === true, JSON.stringify(held.signals.map(signal => signal.aborted)))
    check('a timeout is recorded under KINDS.degraded (the channel a user can read)',
      engine.diagnostics.list().some(entry => entry.kind === KINDS.degraded && entry.message.includes('初始化超时')),
      JSON.stringify(engine.diagnostics.list().map(entry => entry.message)))
    const restarted = engine.startNiubashJob('twin', { placement: 'user', source: 'manual', timeoutMs: 60_000 })
    check('a timed-out alias can be restarted immediately', restarted.started === true && restarted.job.running === true,
      JSON.stringify(restarted.job))
    engine.cancelNiubashJob('twin')
  } finally {
    engine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

{
  // A3/A4/A5 source contracts. These are not testable through the offline
  // routes harness (they are about WHAT IS AWAITED on a real, possibly dying
  // SFTP link), so the exact shapes the fix depends on are pinned here.
  const payloadSource = readFileSync(path.join(pluginRoot, 'lib', 'bash-payload.js'), 'utf8')
  check('the previous tree is removed in the background, never awaited before the result',
    payloadSource.includes('removeRemoteTreeInBackground(engine, alias, previous') &&
      !/await engine\.withSftp\(alias, \(sftp\) => sftpRmTree\(sftp, previous\)\)/u.test(payloadSource))
  check('a failed publish sweeps its own stage sibling in the background',
    /if \(!published\) removeRemoteTreeInBackground\(engine, alias, stageSiblingSftp/u.test(payloadSource))
  check('the next publish sweeps stale .stage-* siblings (bounded, fire-and-forget)',
    payloadSource.includes('sweepStaleStageTrees(engine, alias, parentSftp, stageSiblingSftp)')
      && payloadSource.includes('STAGE_SWEEP_LIMIT'), 'stale stage residue has no cleaner')
  check('the stale sweep only touches this module\'s .stage-* prefix',
    /STAGE_DIR_PREFIX = '\.stage-'/u.test(payloadSource) && /name\.startsWith\(STAGE_DIR_PREFIX\)/u.test(payloadSource))
  // The sweep is fire-and-forget BESIDE the publish, so it must never mistake
  // the run's own sibling (or another live sibling) for residue.
  check('the sweep excludes this run\'s own stage sibling by name',
    /full === currentStageSftp/u.test(payloadSource) && /sweepStaleStageTrees\(engine, alias, parentSftp, stageSiblingSftp\)/u.test(payloadSource))
  check('...and only sweeps siblings old enough to be abandoned',
    /STAGE_SWEEP_MIN_AGE_MS = 10 \* 60_000/u.test(payloadSource)
      && /now - mtime \* 1000 < STAGE_SWEEP_MIN_AGE_MS/u.test(payloadSource)
      && /Number\.isFinite\(mtime\)/u.test(payloadSource),
    'a fresh sibling of a concurrent publish would be deleted mid-upload')
  check('both branches write the host record through the ONE record helper (reuse adopts too)',
    (payloadSource.match(/recordProvisionedBash\(engine, alias, \{/gu) ?? []).length === 2
      && /recordProvisionedBash\(engine, alias, \{[\s\S]{0,240}?reused: true/u.test(payloadSource)
      && /recordProvisionedBash\(engine, alias, \{[\s\S]{0,240}?reused: false/u.test(payloadSource),
    'a branch that skips the record is how "uninitialized + working tree" happens')
}

{
  // A HOST THAT IS DISPOSED must not keep provisioning against a torn-down pool.
  const { engine, store, home, held } = jobHarness('job-dispose')
  let disposedEngine = engine
  try {
    store.entryStore.create({ alias: 'dwin', host: 'h.example', user: 'u', auth: { kind: 'agent' }, os: 'win' })
    engine.startNiubashJob('dwin', { placement: 'user', source: 'manual' })
    engine.dispose()
    check('disposing the engine aborts the airborne job', held.signals[0]?.aborted === true)
    await until(() => disposedEngine.niubashJobOf('dwin')?.running !== true)
    check('...which settles as cancelled, and no new run starts on a disposed engine',
      disposedEngine.niubashJobOf('dwin')?.cancelled === true
      && disposedEngine.startNiubashJob('dwin', { placement: 'user' }).started === false,
      JSON.stringify(disposedEngine.niubashJobOf('dwin')))
  } finally {
    disposedEngine.dispose()
    rmSync(home, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
console.log('\n[acquire: a new connection kicks once, a cache hit never kicks]')

{
  const { store, home } = hermeticStore('acquire')
  try {
    store.entryStore.create({ alias: 'kickwin', host: '10.0.0.42', port: 22, user: 'ao', auth: { kind: 'password', password: 'kick-secret' }, os: 'win', niubashAutoDeploy: true })
    const engine = new SshWorkspaceEngine({ store })
    const kicks = []
    engine.kickNiubashAutoDeploy = alias => { kicks.push(alias); return true }
    try {
      const record = await engine.acquire('kickwin')
      check('a new connection is established through the scripted ssh2 client',
        record?.client === ssh2Instances.at(-1) && record?.sftp?.__stubSftp === true, JSON.stringify({ stubs: ssh2Instances.length }))
      check('a NEW connection kicks the auto-deploy exactly once',
        kicks.length === 1 && kicks[0] === 'kickwin', JSON.stringify(kicks))
      const again = await engine.acquire('kickwin')
      check('a cache hit reuses the record without another kick',
        again === record && kicks.length === 1, JSON.stringify(kicks))
    } finally {
      engine.dispose()
    }
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
console.log('\n[store: the niubashAutoDeploy wish]')

{
  const { store, home } = hermeticStore('store')
  const entryStore = store.entryStore
  try {
    entryStore.create({ alias: 'a', host: 'h.example', user: 'u', auth: { kind: 'agent' }, niubashAutoDeploy: true })
    check('an explicit true is stored (and only true)',
      entryStore.find('a').niubashAutoDeploy === true)
    entryStore.create({ alias: 'b', host: 'h.example', user: 'u', auth: { kind: 'agent' }, niubashAutoDeploy: false })
    check('an explicit false never lands on disk (absent reads false everywhere)',
      !Object.hasOwn(entryStore.find('b'), 'niubashAutoDeploy'))
    entryStore.create({ alias: 'c', host: 'h.example', user: 'u', auth: { kind: 'agent' } })
    check('an absent wish keeps the entry byte-identical to an older version\'s',
      !Object.hasOwn(entryStore.find('c'), 'niubashAutoDeploy'))

    entryStore.update('c', { alias: 'c', host: 'h.example', user: 'u', auth: { kind: 'agent' }, niubashAutoDeploy: true })
    check('checking the box stores the wish', entryStore.find('c').niubashAutoDeploy === true)
    entryStore.update('c', { alias: 'c', host: 'h.example', user: 'u', auth: { kind: 'agent' }, niubashAutoDeploy: false })
    check('unchecking deletes the key (勾掉即删键)', !Object.hasOwn(entryStore.find('c'), 'niubashAutoDeploy'))

    // The rejection boundary: a hand-edited store carrying a non-boolean must
    // fail the next update loudly instead of being read as false.
    entryStore.mutateHosts(entries => entries.map(entry => entry.alias === 'a' ? { ...entry, niubashAutoDeploy: 'yes' } : entry))
    let threw
    try { entryStore.update('a', { alias: 'a', host: 'h.example', user: 'u', auth: { kind: 'agent' } }) } catch (error) { threw = error.message }
    check('a non-boolean niubashAutoDeploy is rejected by the validator',
      threw?.includes('niubashAutoDeploy must be a boolean when present'), String(threw))
    check('a non-boolean patch value cannot sneak past mergeEntry (only booleans merge)',
      !Object.hasOwn(entryStore.find('a'), 'unused') && entryStore.find('a').niubashAutoDeploy === 'yes')
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}

rmSync(sandbox, { recursive: true, force: true })

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
