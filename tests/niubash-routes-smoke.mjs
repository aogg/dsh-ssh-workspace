/**
 * The Niubash panel routes and the injected-content page (024b2d0, f39d997,
 * 4dc6202): `GET /niubash/status`, `POST /niubash/init`,
 * `POST /niubash/cancel`, `GET /injected`, plus the hostSave / hosts-list
 * wiring of the auto-deploy wish.
 *
 * The contracts under test:
 *
 *   1. **status answers from the record first** — an entry carrying a
 *      `bashProvisioned` record answers `initialized: true` with ONE store
 *      read and no probing at all; a bare entry pays exactly one three-level
 *      sweep and one `--version` execution, reports the probed placement and
 *      feeds the engine presence cache; a failed probe is the dialog's "not
 *      initialized" answer, not a route error; `job` is null for a host that
 *      never ran, the last snapshot afterwards, and a RUNNING job makes the
 *      probe be skipped outright (`probe.skipped: 'job'`) rather than race the
 *      deployment for the tree being published;
 *   2. **init validates before it starts** — alias/placement shapes, the
 *      editable-store gate (an ~/.ssh/config fallback cannot carry the
 *      record), the project/custom placement inputs; `placement: 'user'`
 *      rides through to the provisioner (the receipt stat names the
 *      `%USERPROFILE%` root); an ABSENT (or blank) placement defaults to
 *      'user' the same way (33515e5), a present-but-unknown value still
 *      answers 400, and a PRESENT non-string (123 / {} / null / true) answers
 *      its own 400 naming the offending value (9377717);
 *   3. **init is a trigger, not the run** — it answers 200 with
 *      `{ok, started, job}` BEFORE the deployment finishes; the snapshot has
 *      exactly the documented fields (never a controller or a promise); a
 *      second init while one is airborne is idempotent (`started: false,
 *      alreadyRunning: true`, same run); `req → close` aborts NOTHING (the
 *      old behaviour, and the reason the dialog could not be closed), while
 *      `POST /niubash/cancel` is the one cancellation and settles the job as
 *      `cancelled` rather than as a failure;
 *   4. **the injected-content page** shows exactly what the model sees — the
 *      announcement verbatim, one row per Windows-type host plus any host
 *      with a record (a mac host without one is absent), hit rows carrying
 *      the placement facts and the exact section text, unhit win rows
 *      present but marked;
 *   5. **the auto-deploy wish round-trips** — hostSave persists
 *      `niubashAutoDeploy` (store-normalized: only true lands on disk) and
 *      kicks the engine once per save; the hosts list echoes both prefill
 *      fields.
 *
 * The route handlers are driven with synthetic request/response doubles, and
 * the engine behind them is the REAL one (over a hermetic store) with only its
 * remote dependency surface scripted — the job registry is the thing the
 * routes were rewired onto, so a hand-written double would re-state the
 * implementation instead of exercising it.
 *
 * Handlers are driven with synthetic request/response doubles, so no server,
 * no SSH host, and no network are involved (`globalThis.fetch` throws; the
 * offline init paths are proven through the reuse gate and the stub's own
 * marker error). The suite imports lib/ from a sandbox COPY so a developer
 * checkout that already staged the real payload (`npm run stage:niubash`,
 * `prepack`) cannot flip the bundled-pin expectations — see below.
 *
 * Run: node tests/niubash-routes-smoke.mjs
 */

import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

// routes.js pulls the SFTP primitives from remote-fs.js, which resolves the
// DSH peer packages; the suite needs the assembled (or stub) tree even though
// it never opens a connection.
const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('\n=== niubash routes smoke ===\n')
  console.log('  SKIP  DSH_CORE_ROOT is not set (routes.js needs @deepseek-ai/dsh-fs)')
  console.log('\n=== 0 passed, 0 failed, 1 suite skipped ===')
  process.exit(0)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

// A sandbox COPY of lib/ keeps this suite hermetic against the repo tree it
// runs in: `resolvePayloadPin()` prefers `runtime/niubash/` NEXT TO the
// bash-payload module, and a checkout that already staged the real payload
// (a 33MB gitignored tree that `npm run stage:niubash` / `prepack` write)
// used to flip every "bare checkout → bundled pin" expectation to
// source:'manifest' — three false failures with the payload present, none
// without it. The copy (the same discipline niubash-payload-smoke uses)
// pins the suite to the bare-checkout contract on EVERY machine; the peer
// packages still resolve through DSH_PEER_ROOT, which is location-free.
const libSandbox = mkdtempSync(path.join(tmpdir(), 'dsh-niubash-routes-lib-'))
mkdirSync(path.join(libSandbox, 'lib'), { recursive: true })
for (const file of readdirSync(path.join(pluginRoot, 'lib'))) {
  copyFileSync(path.join(pluginRoot, 'lib', file), path.join(libSandbox, 'lib', file))
}
const libRoot = path.join(libSandbox, 'lib')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== niubash routes smoke ===\n')

const { makeRoutes, ROUTES } = await import(pathToFileURL(path.join(libRoot, 'routes.js')).href)
const { HostConfigStore } = await import(pathToFileURL(path.join(libRoot, 'store.js')).href)
const { HostStore } = await import(pathToFileURL(path.join(libRoot, 'hosts.js')).href)
const { BASH_PAYLOAD_PIN, NIUBASH_RUNTIME_RELATIVE, resolvePayloadPin } = await import(pathToFileURL(path.join(libRoot, 'bash-payload.js')).href)
const { SSH_WORKSPACE_GUIDANCE, niubashGuidanceSection } = await import(pathToFileURL(path.join(libRoot, 'guidance.js')).href)
const { SshWorkspaceEngine } = await import(pathToFileURL(path.join(libRoot, 'engine.js')).href)

// What a real cmd.exe echoes for the user level: %VAR% expands while cmd
// PARSES the probe line, so the hit marker carries the CONCRETE root — the
// `%USERPROFILE%` template spelling the candidate list was built with can
// never equal it, and the route must recognize the hit through the same
// suffix judgment resolveWinBash uses (999f24f).
const CONCRETE_USER_ROOT = `C:\\Users\\ao\\${NIUBASH_RUNTIME_RELATIVE}`

// No real network anywhere in this suite.
const fetchAttempts = []
globalThis.fetch = (input) => {
  const url = typeof input === 'string' ? input : String(input?.url ?? input)
  fetchAttempts.push(url)
  return Promise.reject(new Error('no-network-in-test'))
}

// ---------------------------------------------------------------------------
// Doubles, shaped like probe-route-smoke's.
// ---------------------------------------------------------------------------

/** A response double that records what the handler wrote. */
function fakeRes () {
  const state = { status: undefined, headers: undefined, body: '', headersSent: false }
  const res = {
    get headersSent () { return state.headersSent },
    writeHead (status, headers) { state.status = status; state.headers = headers; state.headersSent = true; return res },
    write (chunk) { state.body += String(chunk); return true },
    end (chunk) { if (chunk !== undefined) state.body += String(chunk); return res },
    on () {},
  }
  return { res, state }
}

/** A request double; returns a `fire` so tests can raise `close` mid-handler. */
function fakeReq (options = {}) {
  const handlers = new Map()
  const req = {
    method: options.method ?? 'POST',
    url: options.url ?? '/',
    headers: options.headers ?? { host: 'localhost:4074', 'content-type': 'application/json' },
    socket: { remoteAddress: options.remoteAddress ?? '127.0.0.1', localPort: options.localPort ?? 4074 },
    on (event, handler) {
      handlers.set(event, handler)
      if (options.body !== undefined && event === 'end') {
        setImmediate(() => {
          const dataHandler = handlers.get('data')
          if (dataHandler !== undefined) dataHandler(Buffer.from(JSON.stringify(options.body)))
          handler()
        })
      }
    },
  }
  return { req, fire: event => { const handler = handlers.get(event); if (handler !== undefined) handler() } }
}

async function call (route, options = {}) {
  const { res, state } = fakeRes()
  const { req, fire } = fakeReq(options)
  const done = route.handler(req, res)
  return { done, fire, state, get reply () { return done.then(() => {
    let parsed
    try { parsed = JSON.parse(state.body) } catch { parsed = undefined }
    return { status: state.status, body: parsed, raw: state.body }
  }) } }
}

async function callJson (route, options = {}) {
  const outcome = await call(route, options)
  return await outcome.reply
}

// ---------------------------------------------------------------------------
// A seeded hermetic store shared by the route halves.
// ---------------------------------------------------------------------------

const home = mkdtempSync(path.join(tmpdir(), 'dsh-niubash-routes-'))
const entryStore = new HostConfigStore(path.join(home, 'dsh-ssh.json'))
entryStore.create({ alias: 'win-record', host: '10.0.0.1', port: 22, user: 'ao', auth: { kind: 'agent' }, os: 'win' })
entryStore.create({ alias: 'win-bare', host: '10.0.0.2', port: 22, user: 'ao', auth: { kind: 'agent' }, os: 'win' })
entryStore.create({ alias: 'mac-host', host: '10.0.0.3', port: 22, user: 'ao', auth: { kind: 'agent' }, os: 'mac' })
const WIN_RECORD = { path: 'C:\\Users\\ao\\.dsh\\runtimes\\plugins\\dsh-ssh-workspace\\niubash\\winuxcmd\\usr\\bin\\bash.exe', root: 'C:\\Users\\ao\\.dsh\\runtimes\\plugins\\dsh-ssh-workspace\\niubash', version: '1.5.0', sha256: BASH_PAYLOAD_PIN.sha256, provisionedAt: 1_700_000_000_000, releaseTag: 'v1.5.0', placement: 'user' }
entryStore.mutateHosts(entries => entries.map(entry => entry.alias === 'win-record' ? { ...entry, bashProvisioned: WIN_RECORD } : entry))

// An alias that exists ONLY in the ~/.ssh/config fallback (never editable).
writeFileSync(path.join(home, 'ssh-config'), 'Host config-only\n  HostName 10.0.0.9\n  User deploy\n')
const hostStore = new HostStore(path.join(home, 'ssh-config'), entryStore)

const router = { listRoots: () => ['ssh://win-record/D:/repo', 'ssh://win-bare/D:/other'] }

// ---------------------------------------------------------------------------
// The REAL engine, over the hermetic store. The job registry is the thing these
// routes were rewired onto, so testing it through a hand-written double would
// re-state the implementation instead of exercising it: only loginDialect /
// execRaw / withSftp / exec (the provisioner's remote dependency surface) are
// scripted, and every job they see is the production one.
// ---------------------------------------------------------------------------
const engines = []
/** A real engine with scripted remote dependencies; sections extend it. */
function routeEngine (overrides = {}) {
  const engine = new SshWorkspaceEngine({ store: hostStore })
  engine.execCalls = []
  engine.kickCalls = []
  engine.kickNiubashAutoDeploy = (alias) => { engine.kickCalls.push(alias); return true }
  // The save route drops the cached connection for a changed record.
  engine.forget = () => {}
  engine.exec = async (_alias, command, options) => {
    engine.execCalls.push({ command, options })
    const step = engine.steps?.shift()
    if (step === undefined) throw new Error(`unexpected exec: ${command}`)
    return { success: step.success ?? true, exitCode: step.exitCode ?? 0, stdout: step.stdout ?? '', stderr: '', timedOut: false, truncated: false, durationMs: 0 }
  }
  Object.assign(engine, overrides)
  engines.push(engine)
  return engine
}

/** Poll a job until it settles (the run is background work by design). */
async function untilSettled (engine, alias, timeoutMs = 5000) {
  const started = Date.now()
  for (;;) {
    const job = engine.niubashJobOf(alias)
    if (job !== null && job.running !== true) return job
    if (Date.now() - started > timeoutMs) throw new Error(`the job for ${alias} never settled (${JSON.stringify(job)})`)
    await new Promise((resolve) => setImmediate(resolve))
  }
}

function routesOf (engine) {
  return makeRoutes({ engine, router, forwards: { list: () => [] }, ctx: { get: () => undefined } })
}

// ---------------------------------------------------------------------------
console.log('[GET /niubash/status: the record answers, the bare host probes]')

{
  const engine = routeEngine({ steps: [] })
  engine.exec = async () => { throw new Error('a recorded host must not be probed') }
  const routes = routesOf(engine)
  const status = routes.find(route => route.path === ROUTES.niubashStatus)
  const reply = await callJson(status, { method: 'GET', url: `${ROUTES.niubashStatus}?alias=win-record`, headers: { host: 'localhost:4074' } })
  check('the route is registered', status !== undefined, String(status))
  check('a recorded host answers initialized without any probe',
    reply.status === 200 && reply.body.initialized === true && reply.body.probe.ran === false, reply.raw)
  check('the record travels verbatim (path/root/version/releaseTag/placement)',
    reply.body.record?.path === WIN_RECORD.path && reply.body.record?.placement === 'user' && reply.body.record?.releaseTag === 'v1.5.0',
    JSON.stringify(reply.body.record))
  check('the mounted project placements ride along (canonical ssh:// path + Windows root)',
    reply.body.placements?.[0]?.workspacePath === 'ssh://win-record/D:/repo'
    && reply.body.placements?.[0]?.root === 'D:\\repo', JSON.stringify(reply.body.placements))
  check('the payload summary names the pin source (bare checkout → bundled)',
    reply.body.payload?.source === 'bundled' && reply.body.payload?.version === BASH_PAYLOAD_PIN.version, JSON.stringify(reply.body.payload))
  check('lastVerify rides on the recorded answer too (honest ran:false — this process never probed)',
    reply.body.lastVerify?.ran === false, JSON.stringify(reply.body.lastVerify))
  check('bad requests answer 400 (missing alias / unknown alias)',
    (await callJson(status, { method: 'GET', url: ROUTES.niubashStatus, headers: { host: 'localhost:4074' } })).status === 400
    && (await callJson(status, { method: 'GET', url: `${ROUTES.niubashStatus}?alias=nobody`, headers: { host: 'localhost:4074' } })).status === 400)
}

{
  // The echo spells the CONCRETE root cmd expanded (never the template the
  // candidate was built with), so the hit must be matched into the sweep's
  // three-level candidates through the suffix judgment — a template-vs-
  // concrete equality would silently skip it and answer not-initialized.
  const engine = routeEngine({ steps: [
    { stdout: `@@${CONCRETE_USER_ROOT}\r\n` },
    { stdout: 'GNU bash, version 5.2.26(1)-release (x86_64-pc-msys)\r\n' },
  ] })
  const routes = routesOf(engine)
  const status = routes.find(route => route.path === ROUTES.niubashStatus)
  const reply = await callJson(status, { method: 'GET', url: `${ROUTES.niubashStatus}?alias=win-bare`, headers: { host: 'localhost:4074' } })
  const sweep = engine.execCalls[0]?.command ?? ''
  check('a bare host pays exactly one sweep plus one --version',
    reply.body.initialized === true && engine.execCalls.length === 2
    && sweep.includes('manifest.json') && !sweep.includes('where bash')
    && engine.execCalls[1].command.includes('--version'), JSON.stringify(engine.execCalls.map(call => call.command)))
  check('the sweep offered all three levels (project, user, legacy) for this host',
    sweep.includes(`if exist "D:\\other\\${NIUBASH_RUNTIME_RELATIVE}\\manifest.json"`)
    && sweep.includes(`if exist "%USERPROFILE%\\${NIUBASH_RUNTIME_RELATIVE}\\manifest.json"`)
    && sweep.includes(`if exist "%USERPROFILE%\\.dsh-ssh-workspace\\bash\\${BASH_PAYLOAD_PIN.version}\\manifest.json"`), sweep)
  check('the concrete hit line is matched into the sweep\'s three-level candidates (placement recognized, never by template equality)',
    reply.body.probe.found === true && reply.body.probed?.placement === 'user'
    && reply.body.probed?.root === CONCRETE_USER_ROOT
    && reply.body.probed?.root !== `%USERPROFILE%\\${NIUBASH_RUNTIME_RELATIVE}`
    && reply.body.probed?.path === `${CONCRETE_USER_ROOT}\\${resolvePayloadPin().executableRelativePath.replaceAll('/', '\\')}`
    && reply.body.probed?.releaseTag === BASH_PAYLOAD_PIN.releaseTag,
    JSON.stringify(reply.body))
  check('the probe-proven runtime feeds the engine presence cache with the concrete root',
    engine.niubashPresenceOf('win-bare')?.source === 'probe' && engine.niubashPresenceOf('win-bare')?.placement === 'user'
    && engine.niubashPresenceOf('win-bare')?.root === CONCRETE_USER_ROOT, JSON.stringify(engine.niubashPresenceOf('win-bare')))
  check('the probe records its own lastVerify: ran, hit, tried, no failures',
    reply.body.lastVerify?.ran === true && reply.body.lastVerify.hit?.source === 'probe'
    && reply.body.lastVerify.hit?.path === reply.body.probed?.path
    && reply.body.lastVerify.tried?.length === 1 && reply.body.lastVerify.tried[0].ok === true
    && reply.body.lastVerify.failures?.length === 0
    && engine.bashVerifyOf('win-bare')?.ran === true, JSON.stringify(reply.body.lastVerify))
}

{
  const engine = routeEngine({ steps: [] })
  engine.exec = async () => { throw new Error('host unreachable') }
  const routes = routesOf(engine)
  const status = routes.find(route => route.path === ROUTES.niubashStatus)
  const reply = await callJson(status, { method: 'GET', url: `${ROUTES.niubashStatus}?alias=win-bare`, headers: { host: 'localhost:4074' } })
  check('a failed probe is the not-initialized answer, not a route error',
    reply.status === 200 && reply.body.ok === true && reply.body.initialized === false
    && reply.body.probe.ran === true && reply.body.probe.found === false && reply.body.probe.error.includes('host unreachable'),
    reply.raw)
}

// ---------------------------------------------------------------------------
console.log('\n[POST /niubash/init: validation, the job snapshot, idempotency]')

{
  const engine = routeEngine()
  const routes = routesOf(engine)
  const init = routes.find(route => route.path === ROUTES.niubashInit)
  const missingAlias = await callJson(init, { body: { placement: 'user' } })
  const badPlacement = await callJson(init, { body: { alias: 'win-bare', placement: 'legacy' } })
  const configOnly = await callJson(init, { body: { alias: 'config-only', placement: 'user' } })
  const unknown = await callJson(init, { body: { alias: 'nobody', placement: 'user' } })
  const noProject = await callJson(init, { body: { alias: 'win-bare', placement: 'project', projectPath: 'ssh://mac-host/none' } })
  const noCustom = await callJson(init, { body: { alias: 'win-bare', placement: 'custom' } })
  check('the route is registered', init !== undefined, String(init))
  check('a missing alias answers 400', missingAlias.status === 400)
  check('a placement outside the closed set answers 400', badPlacement.status === 400 && badPlacement.body.error.includes('project, user, custom'), badPlacement.raw)
  check('an ~/.ssh/config fallback names the real limitation (it cannot carry the record)',
    configOnly.status === 400 && configOnly.body.error.includes('~/.ssh/config fallback'), configOnly.raw)
  check('an unknown alias answers 400 with its own wording',
    unknown.status === 400 && unknown.body.error.includes('not in the editable host store'), unknown.raw)
  check('a project placement naming no mounted workspace answers 400',
    noProject.status === 400 && noProject.body.error.includes('not a workspace mounted from this host'), noProject.raw)
  check('a custom placement without a directory answers 400',
    noCustom.status === 400 && noCustom.body.error.includes('customRoot is required'), noCustom.raw)
  const upperPlacement = await callJson(init, { body: { alias: 'win-bare', placement: 'USER' } })
  check('a present-but-unknown placement answers 400 even case-shifted (the trim only normalizes blanks, not case)',
    upperPlacement.status === 400 && upperPlacement.body.error.includes('project, user, custom'), upperPlacement.raw)

  // The 9377717 tightening: a PRESENT placement must be a string. The old
  // `typeof === 'string' ? trim : ''` ternary let a number, an object, null,
  // or a boolean fall through the blank → 'user' default SILENTLY; each
  // shape now answers its own 400 whose message names the offending value
  // (a regression would fall back to the default and start a job anyway).
  const nonStringPlacements = [[123, '123'], [{}, '{}'], [null, 'null'], [true, 'true']]
  for (const [value, spelling] of nonStringPlacements) {
    const reply = await callJson(init, { body: { alias: 'win-bare', placement: value } })
    check(`a non-string placement (${spelling}) answers 400 naming the type, never the user default`,
      reply.status === 400 && reply.body.error.includes('is not a string')
      && reply.body.error.includes(spelling), reply.raw)
  }
}

{
  // The background contract itself. The init reply must arrive BEFORE the
  // provisioner finishes (that is what makes the dialog closable: nothing in
  // the browser is holding the run up), carry a plain snapshot, and a second
  // POST while the first is airborne must be idempotent instead of publishing
  // a second tree beside the first.
  const engine = routeEngine()
  let releaseLogin
  engine.loginDialect = () => new Promise((resolve) => { releaseLogin = resolve })
  const init = routesOf(engine).find(route => route.path === ROUTES.niubashInit)

  const first = await callJson(init, { body: { alias: 'win-bare', placement: 'user' } })
  check('init answers 200 immediately while the provisioner is still waiting',
    first.status === 200 && first.body.ok === true && first.body.started === true
    && first.body.job?.running === true, first.raw)
  check('the reply carries the job snapshot, not the deployment outcome (result is null while running)',
    first.body.job?.result === null && first.body.job?.finishedAt === null
    && first.body.job?.alias === 'win-bare' && first.body.job?.placement === 'user'
    && first.body.job?.source === 'manual' && first.body.job?.startedAt > 0, JSON.stringify(first.body.job))
  check('the snapshot exposes exactly the documented fields (no AbortController, no promise)',
    JSON.stringify(Object.keys(first.body.job ?? {}).sort())
      === JSON.stringify(['alias', 'cancelled', 'error', 'finishedAt', 'installRoot', 'ok', 'placement', 'result', 'running', 'source', 'startedAt'].sort()),
    JSON.stringify(Object.keys(first.body.job ?? {})))

  const second = await callJson(init, { body: { alias: 'win-bare', placement: 'user' } })
  check('a second init while one is airborne is idempotent (started:false, alreadyRunning:true)',
    second.status === 200 && second.body.ok === true && second.body.started === false
    && second.body.alreadyRunning === true && second.body.job?.running === true, second.raw)
  check('...and it names the SAME run (no second provisioner started)',
    second.body.job?.startedAt === first.body.job?.startedAt, JSON.stringify([first.body.job?.startedAt, second.body.job?.startedAt]))

  releaseLogin('posix')
  const settled = await untilSettled(engine, 'win-bare')
  check('the detached run settles on its own (a POSIX host is refused, not cancelled)',
    settled.running === false && settled.cancelled === false && settled.ok === false
    && settled.error.includes('cmd.exe login shell'), JSON.stringify(settled))
}

// ---------------------------------------------------------------------------
console.log('\n[POST /niubash/init: placement is optional and defaults to user (33515e5)]')

{
  // The offline reuse path is the assertion surface: placementOf(options)
  // echoes the placement into `result.placement`, and ONLY the 'user'
  // placement steers the receipt stat to the %USERPROFILE% niubash root — a
  // legacy fall-through (no placement riding through at all) would stat the
  // `.dsh-ssh-workspace/bash/<version>` store instead. So both observations
  // together prove the default 'user' actually reached the provisioner.
  const engine = routeEngine()
  engine.loginDialect = async () => 'cmd'
  engine.execRaw = async (_alias, command) => ({
    success: true, exitCode: 0,
    stdout: command.includes('--version') ? 'GNU bash, version 5.2.26(1)-release (x86_64-pc-msys)\r\n' : 'C:\\Users\\ao\r\n',
    stderr: '', timedOut: false, truncated: false, durationMs: 0,
  })
  const receipt = Buffer.from(JSON.stringify({ schemaVersion: 1, name: 'bash', version: BASH_PAYLOAD_PIN.version, sha256: BASH_PAYLOAD_PIN.sha256 }))
  const statPaths = []
  engine.withSftp = async (_alias, operation) => await operation({
    stat (target, callback) { statPaths.push(target); callback(null, { isFile: () => true }) },
    open (target, flags, callback) { callback(null, { __handle: target }) },
    read (handle, buffer, _offset, length, position, callback) {
      if (position === 0 && handle.__handle !== undefined) {
        buffer.set(receipt.subarray(0, Math.min(length, receipt.length)))
        callback(null, receipt.length)
      } else callback(null, 0)
    },
    close (handle, callback) { callback(null) },
  })
  const routes = routesOf(engine)
  const init = routes.find(route => route.path === ROUTES.niubashInit)
  const userRootReceipt = `/C:/Users/ao/${NIUBASH_RUNTIME_RELATIVE.replaceAll('\\', '/')}/.provisioned.json`

  const noPlacement = await callJson(init, { body: { alias: 'win-bare' } })
  check('a body without placement at all is a valid init (started, job running)',
    noPlacement.body.ok === true && noPlacement.body.started === true && noPlacement.body.job?.running === true, noPlacement.raw)
  const settledDefault = await untilSettled(engine, 'win-bare')
  check('the absent placement reached the provisioner as user (echoed in the outcome)',
    settledDefault.ok === true && settledDefault.result?.placement === 'user', JSON.stringify(settledDefault))
  check('the default steered the receipt stat to the %USERPROFILE% niubash root (not the legacy version store)',
    statPaths.at(-1) === userRootReceipt, JSON.stringify(statPaths))

  const beforeBlank = statPaths.length
  const blank = await callJson(init, { body: { alias: 'win-bare', placement: '   ' } })
  const settledBlank = await untilSettled(engine, 'win-bare')
  check('a blank placement falls back to user too (trimmed to empty, then defaulted)',
    blank.body.started === true && settledBlank.ok === true && settledBlank.result?.placement === 'user'
    && statPaths.length === beforeBlank + 1 && statPaths.at(-1) === userRootReceipt,
    JSON.stringify({ body: blank.body, stat: statPaths.at(-1) }))
}

{
  // The offline SUCCESS path: a matching receipt + a live verification reuses
  // the tree — no payload download, no publish, one store read.
  const engine = routeEngine()
  engine.loginDialect = async () => 'cmd'
  engine.execRaw = async (_alias, command) => {
    engine.execCalls.push(command)
    const stdout = command.includes('--version')
      ? 'GNU bash, version 5.2.26(1)-release (x86_64-pc-msys)\r\n'
      : 'C:\\Users\\ao\r\n'
    return { success: true, exitCode: 0, stdout, stderr: '', timedOut: false, truncated: false, durationMs: 0 }
  }
  const receipt = Buffer.from(JSON.stringify({ schemaVersion: 1, name: 'bash', version: BASH_PAYLOAD_PIN.version, sha256: BASH_PAYLOAD_PIN.sha256 }))
  const statPaths = []
  engine.withSftp = async (_alias, operation) => await operation({
    stat (target, callback) { statPaths.push(target); callback(null, { isFile: () => true }) },
    open (target, flags, callback) { callback(null, { __handle: target }) },
    read (handle, buffer, _offset, length, position, callback) {
      if (position === 0 && handle.__handle !== undefined) {
        buffer.set(receipt.subarray(0, Math.min(length, receipt.length)))
        callback(null, receipt.length)
      } else callback(null, 0)
    },
    close (handle, callback) { callback(null) },
  })
  const routes = routesOf(engine)
  const init = routes.find(route => route.path === ROUTES.niubashInit)
  const reply = await callJson(init, { body: { alias: 'win-bare', placement: 'user' } })
  const settled = await untilSettled(engine, 'win-bare')
  check('the user placement stats the receipt at the %USERPROFILE% conventional root',
    statPaths[0] === `/C:/Users/ao/.dsh/runtimes/plugins/dsh-ssh-workspace/niubash/.provisioned.json`
    && statPaths[0].includes(NIUBASH_RUNTIME_RELATIVE.replaceAll('\\', '/')), JSON.stringify(statPaths))
  check('a matching receipt reuses the tree: ok, placement echoed, offline',
    reply.body.started === true && settled.ok === true && settled.result?.reused === true
    && settled.result?.placement === 'user' && settled.result?.version === BASH_PAYLOAD_PIN.version
    && settled.result?.releaseTag === BASH_PAYLOAD_PIN.releaseTag, JSON.stringify(settled))
  check('the reuse path fetched nothing', fetchAttempts.length === 0, JSON.stringify(fetchAttempts))

  // A5: a reuse is an ADOPTION, not a no-op. Before this the host kept
  // answering initialized:false / record:null while a verified tree sat on
  // disk, and the injection gate stayed closed — the e2e run reproduced it.
  const adopted = hostStore.entry('win-bare')?.bashProvisioned
  check('reuse WRITES bashProvisioned (adoption time = now, version/sha/placement recorded)',
    adopted !== undefined && adopted.version === BASH_PAYLOAD_PIN.version
    && adopted.sha256 === BASH_PAYLOAD_PIN.sha256 && adopted.placement === 'user'
    && typeof adopted.provisionedAt === 'number' && Date.now() - adopted.provisionedAt < 60_000,
    JSON.stringify(adopted))
  check('reuse notes the engine presence fact the injection gate reads',
    engine.niubashPresenceOf('win-bare')?.source === 'provisioned'
    && engine.niubashPresenceOf('win-bare')?.version === BASH_PAYLOAD_PIN.version,
    JSON.stringify(engine.niubashPresenceOf('win-bare')))
  const status = routes.find(route => route.path === ROUTES.niubashStatus)
  const adoptedState = await callJson(status, { method: 'GET', url: `${ROUTES.niubashStatus}?alias=win-bare`, headers: { host: 'localhost:4074' } })
  check('the adopted record makes the status route answer initialized WITHOUT a probe',
    adoptedState.body.initialized === true && adoptedState.body.record?.version === BASH_PAYLOAD_PIN.version
    && adoptedState.body.probe?.ran === false, adoptedState.raw)
  // Later blocks assert "no record" states for the same alias: adoption is
  // sticky by design, so the fixture puts it back rather than weakening them.
  entryStore.mutateHosts(entries => entries.map(entry => {
    if (entry.alias !== 'win-bare' || entry.bashProvisioned === undefined) return entry
    const { bashProvisioned, ...rest } = entry
    return rest
  }))
  engine.niubashPresence.delete('win-bare')
}

{
  // Nothing staged and no reuse → the provisioner reaches for the pin URL, the
  // stub catches it, and the JOB records the failure (the HTTP reply already
  // happened; the outcome is read back from the registry).
  fetchAttempts.length = 0
  const engine = routeEngine()
  engine.loginDialect = async () => 'cmd'
  engine.execRaw = async (_alias, command) => ({ success: true, exitCode: 0, stdout: command.includes('--version') ? 'GNU bash\r\n' : 'C:\\Users\\ao\r\n', stderr: '', timedOut: false, truncated: false, durationMs: 0 })
  engine.withSftp = async (_alias, operation) => await operation({
    stat (_target, callback) { callback(null, null) },
  })
  const routes = routesOf(engine)
  const init = routes.find(route => route.path === ROUTES.niubashInit)
  const reply = await callJson(init, { body: { alias: 'win-bare', placement: 'user' } })
  const settled = await untilSettled(engine, 'win-bare')
  check('without reuse the run falls through to the download (the documented last resort)',
    reply.body.started === true && fetchAttempts.at(-1) === BASH_PAYLOAD_PIN.url, JSON.stringify(fetchAttempts))
  check('the failed background run carries the reason in the job snapshot',
    settled.ok === false && settled.cancelled === false && settled.error.includes('no-network-in-test'), JSON.stringify(settled))
}

// ---------------------------------------------------------------------------
console.log('\n[closing the request does NOT cancel; only the cancel route does]')

{
  // The regression this pins: the init route used to abort the deployment from
  // `req.on('close')`, so closing the dialog (or reloading the page) killed a
  // 33 MB upload mid-flight. The request is now just a trigger; the socket
  // closing afterwards changes nothing.
  const engine = routeEngine()
  const seenSignals = []
  let releaseLogin
  engine.loginDialect = (alias, options) => new Promise((resolve, reject) => {
    seenSignals.push(options?.signal)
    releaseLogin = resolve
    options?.signal?.addEventListener('abort', () => reject(options.signal.reason ?? new Error('aborted')))
  })
  const routes = routesOf(engine)
  const init = routes.find(route => route.path === ROUTES.niubashInit)
  const pending = await call(init, { body: { alias: 'win-bare', placement: 'user' } })
  await pending.done
  check('the init reply was already written before the socket closes', pending.state.status === 200)
  pending.fire('close')
  check('closing the request aborts nothing (the signal is untouched)',
    seenSignals.length === 1 && seenSignals[0].aborted === false, JSON.stringify(seenSignals.map(signal => signal.aborted)))
  check('...and the job is still airborne after the close', engine.niubashJobOf('win-bare')?.running === true)
  releaseLogin('posix')
  const settled = await untilSettled(engine, 'win-bare')
  check('the run ends on its own merits, never as "cancelled"', settled.cancelled === false && settled.ok === false, JSON.stringify(settled))
}

{
  // The cancel route: the ONLY cancellation path.
  const engine = routeEngine()
  const seenSignals = []
  engine.loginDialect = (alias, options) => new Promise((resolve, reject) => {
    seenSignals.push(options?.signal)
    options?.signal?.addEventListener('abort', () => reject(options.signal.reason ?? new Error('aborted')))
  })
  const routes = routesOf(engine)
  const init = routes.find(route => route.path === ROUTES.niubashInit)
  const cancel = routes.find(route => route.path === ROUTES.niubashCancel)
  check('the cancel route is registered', cancel !== undefined, String(cancel))
  check('a cancel body without an alias answers 400',
    (await callJson(cancel, { body: {} })).status === 400)

  const started = await callJson(init, { body: { alias: 'win-bare', placement: 'user' } })
  const replied = await callJson(cancel, { body: { alias: 'win-bare' } })
  check('cancel names a running job and aborts it',
    started.body.started === true && replied.status === 200 && replied.body.ok === true
    && replied.body.cancelled === true && replied.body.job?.cancelled === true, replied.raw)
  // A1 at the HTTP boundary: the e2e run got {cancelled:true,
  // job:{running:true,finishedAt:null}} here, so the browser had no way to
  // tell a stopped run from a stuck one. The reply must already be settled.
  check('the cancel REPLY is already settled (running:false, finishedAt set, cancelled:true)',
    replied.body.job?.running === false && typeof replied.body.job?.finishedAt === 'number'
    && replied.body.job?.cancelled === true && replied.body.job?.error === null, replied.raw)
  check('the cancel reached the provisioner through the job\'s own signal',
    seenSignals.length === 1 && seenSignals[0].aborted === true, JSON.stringify(seenSignals.map(signal => signal.aborted)))
  const settled = await untilSettled(engine, 'win-bare')
  check('an aborted run settles as cancelled, not as a failure',
    settled.running === false && settled.cancelled === true && settled.ok === false && settled.error === null,
    JSON.stringify(settled))
  const again = await callJson(cancel, { body: { alias: 'win-bare' } })
  check('cancelling nothing is a no-op that still reports the settled snapshot',
    again.body.ok === true && again.body.cancelled === false && again.body.job?.running === false,
    again.raw)
  // A1: the per-alias guard is released by the settle, so a fresh init runs
  // immediately rather than joining (or refusing) the cancelled run.
  const restarted = await callJson(init, { body: { alias: 'win-bare', placement: 'user' } })
  check('the same alias can start a NEW run immediately after a cancel',
    restarted.body.started === true && restarted.body.alreadyRunning !== true
    && restarted.body.job?.running === true, restarted.raw)
  await callJson(cancel, { body: { alias: 'win-bare' } })
  await untilSettled(engine, 'win-bare')
}

// ---------------------------------------------------------------------------
console.log('\n[GET /niubash/status carries the job, and never probes under one]')

{
  // A host that never ran: `job` is null (so the dialog knows "no history").
  const engine = routeEngine()
  const status = routesOf(engine).find(route => route.path === ROUTES.niubashStatus)
  engine.exec = async () => { throw new Error('host unreachable') }
  const reply = await callJson(status, { method: 'GET', url: `${ROUTES.niubashStatus}?alias=win-bare`, headers: { host: 'localhost:4074' } })
  check('a host that never ran a job answers job: null', reply.body.job === null, reply.raw)
}

{
  // While a job is airborne, the status route must NOT run the three-level
  // probe: it would race the deployment for the very tree being published and
  // leave the dialog waiting on a `--version` it cannot win.
  const engine = routeEngine()
  engine.exec = async () => { throw new Error('a probe must not run while a job is airborne') }
  let releaseLogin
  engine.loginDialect = () => new Promise((resolve) => { releaseLogin = resolve })
  const routes = routesOf(engine)
  const init = routes.find(route => route.path === ROUTES.niubashInit)
  const status = routes.find(route => route.path === ROUTES.niubashStatus)
  await callJson(init, { body: { alias: 'win-bare', placement: 'user' } })
  const reply = await callJson(status, { method: 'GET', url: `${ROUTES.niubashStatus}?alias=win-bare`, headers: { host: 'localhost:4074' } })
  check('a running job answers initialized:false with the job and an explicitly skipped probe',
    reply.status === 200 && reply.body.initialized === false
    && reply.body.probe?.ran === false && reply.body.probe?.skipped === 'job'
    && reply.body.job?.running === true, reply.raw)
  check('the skipped probe issued no exec at all', engine.execCalls.length === 0, JSON.stringify(engine.execCalls))
  releaseLogin('posix')
  await untilSettled(engine, 'win-bare')
}

{
  // A settled job rides along with the ordinary state answer, so a reopened
  // dialog can show the last outcome without any extra route.
  const engine = routeEngine()
  engine.exec = async () => { throw new Error('host unreachable') }
  engine.loginDialect = async () => 'cmd'
  engine.execRaw = async () => ({ success: false, exitCode: 1, stdout: '', stderr: 'boom', timedOut: false, truncated: false, durationMs: 0 })
  engine.withSftp = async (_alias, operation) => await operation({ stat (_target, callback) { callback(null, null) } })
  const routes = routesOf(engine)
  const init = routes.find(route => route.path === ROUTES.niubashInit)
  const status = routes.find(route => route.path === ROUTES.niubashStatus)
  await callJson(init, { body: { alias: 'win-bare', placement: 'user' } })
  await untilSettled(engine, 'win-bare')
  const reply = await callJson(status, { method: 'GET', url: `${ROUTES.niubashStatus}?alias=win-bare`, headers: { host: 'localhost:4074' } })
  check('a settled job is returned with the state (running:false + the failure)',
    reply.body.job !== null && reply.body.job?.running === false && reply.body.job?.ok === false
    && typeof reply.body.job?.error === 'string', reply.raw)
  check('a settled job leaves the probe enabled again (the run is over)', reply.body.probe?.ran === true, reply.raw)
}

// ---------------------------------------------------------------------------
console.log('\n[GET /injected: the page shows exactly what the model sees]')

{
  const engine = routeEngine()
  engine.noteNiubashPresence('win-presence', { root: 'C:\\Users\\ao\\.dsh\\runtimes\\plugins\\dsh-ssh-workspace\\niubash', path: 'C:\\Users\\ao\\.dsh\\runtimes\\plugins\\dsh-ssh-workspace\\niubash\\winuxcmd\\usr\\bin\\bash.exe', version: 'GNU bash, version 5.2.26(1)-release', releaseTag: 'v1.5.0', placement: 'user', source: 'probe', at: Date.now() })
  entryStore.create({ alias: 'win-presence', host: '10.0.0.4', port: 22, user: 'ao', auth: { kind: 'agent' }, os: 'win' })
  const routes = routesOf(engine)
  const injected = routes.find(route => route.path === ROUTES.injected)
  const reply = await callJson(injected, { method: 'GET', url: ROUTES.injected, headers: { host: 'localhost:4074' } })
  check('the route is registered', injected !== undefined, String(injected))
  check('the announcement travels verbatim', reply.body.guidance === SSH_WORKSPACE_GUIDANCE)
  const rows = reply.body.niubash.hosts
  const byAlias = Object.fromEntries(rows.map(row => [row.alias, row]))
  check('a mac host without a record is absent from the page', byAlias['mac-host'] === undefined, JSON.stringify(rows.map(row => row.alias)))
  check('a record hit carries the placement facts and the exact section text',
    byAlias['win-record'].hit === true && byAlias['win-record'].source === 'record'
    && byAlias['win-record'].root === WIN_RECORD.root && byAlias['win-record'].placement === 'user'
    && byAlias['win-record'].text === niubashGuidanceSection(WIN_RECORD, 'win-record'), JSON.stringify(byAlias['win-record']))
  check('a presence-only hit is marked with its probe source',
    byAlias['win-presence'].hit === true && byAlias['win-presence'].source === 'probe'
    && byAlias['win-presence'].text === niubashGuidanceSection(engine.niubashPresenceOf('win-presence'), 'win-presence'), JSON.stringify(byAlias['win-presence']))
  check('an unhit win host stays listed but marked and textless',
    byAlias['win-bare'].hit === false && byAlias['win-bare'].text === undefined && byAlias['win-bare'].root === undefined, JSON.stringify(byAlias['win-bare']))
}

// ---------------------------------------------------------------------------
console.log('\n[hostSave: the auto-deploy wish round-trips and kicks]')

{
  const engine = routeEngine()
  const routes = routesOf(engine)
  const save = routes.find(route => route.path === ROUTES.hostSave)
  const hosts = routes.find(route => route.path === ROUTES.hosts)

  const created = await callJson(save, { body: { alias: 'saved-win', host: '10.0.0.20', port: 22, user: 'ao', auth: { kind: 'agent' }, os: 'win', niubashAutoDeploy: true, description: '' } })
  check('a new win host with the wish saves ok', created.body.ok === true && created.body.created === true, created.raw)
  check('the wish is stored', hostStore.entry('saved-win').niubashAutoDeploy === true)
  check('a save kicks the engine once', engine.kickCalls.length === 1 && engine.kickCalls[0] === 'saved-win', JSON.stringify(engine.kickCalls))

  // An edit carries originalAlias (the editor's update spelling).
  const unchecked = await callJson(save, { body: { originalAlias: 'saved-win', alias: 'saved-win', host: '10.0.0.20', port: 22, user: 'ao', auth: { kind: 'agent' }, os: 'win', niubashAutoDeploy: false, description: '' } })
  check('unchecking saves ok and deletes the stored key (勾掉即删键)',
    unchecked.body.ok === true && !Object.hasOwn(hostStore.entry('saved-win'), 'niubashAutoDeploy'), unchecked.raw)
  check('the save route kicks again (the engine gate owns stand-down)',
    engine.kickCalls.length === 2, JSON.stringify(engine.kickCalls))

  const rows = await callJson(hosts, { method: 'GET', url: ROUTES.hosts, headers: { host: 'localhost:4074' } })
  const byAlias = Object.fromEntries(rows.body.hosts.map(row => [row.alias, row]))
  check('the hosts list echoes the prefill pair (wish + provisioned)',
    byAlias['saved-win']?.niubashAutoDeploy === false && byAlias['saved-win']?.niubashProvisioned === false
    && byAlias['win-record']?.niubashAutoDeploy === false && byAlias['win-record']?.niubashProvisioned === true
    && byAlias['win-bare']?.niubashProvisioned === false, JSON.stringify({ saved: byAlias['saved-win'], record: byAlias['win-record'] }))
}

for (const engine of engines) engine.dispose()
rmSync(home, { recursive: true, force: true })
rmSync(libSandbox, { recursive: true, force: true })

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
