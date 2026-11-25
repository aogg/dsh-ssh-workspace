/**
 * Structural checks on the package manifest and the browser half.
 *
 * The client bundle is loaded by DSH's own front end through the
 * `window.__ModuleLoader__.load(...)` convention (no bundler), and the
 * discovery path depends entirely on package.json metadata — `dsh.client`,
 * `exports["./client"]` and `dsh.bundle.patch`. A wrong field silently keeps
 * the panel out of the boot graph, so this suite pins the shape that
 * discovery relies on. Pure Node, no dependencies: CI-safe.
 *
 * Run: node tests/client-shape-smoke.mjs
 */

import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const packageRoot = path.resolve(here, '..')

const passes = []
const failures = []
function check (name, condition, detail) {
  if (condition) {
    passes.push(name)
    console.log(`  PASS  ${name}`)
  } else {
    failures.push(`${name}${detail === undefined ? '' : ` — ${detail}`}`)
    console.log(`  FAIL  ${name}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== client shape smoke ===\n')
console.log(`[package root: ${packageRoot}]`)

const pkg = JSON.parse(readFileSync(path.join(packageRoot, 'package.json'), 'utf8'))

check('package is ESM', pkg.type === 'module', String(pkg.type))
check('main points at lib/index.js', pkg.main === 'lib/index.js', String(pkg.main))

console.log('\n[dsh.client]')
check('dsh.client is declared', typeof pkg.dsh?.client === 'object' && pkg.dsh.client !== null)
check('platform is web', pkg.dsh?.client?.platform === 'web', String(pkg.dsh?.client?.platform))
check('inject lists the client-side peers',
  Array.isArray(pkg.dsh?.client?.inject) && pkg.dsh.client.inject.length > 0
    && pkg.dsh.client.inject.every(entry => typeof entry === 'string' && entry.startsWith('@deepseek-ai/')),
  JSON.stringify(pkg.dsh?.client?.inject))

console.log('\n[dsh.bundle.patch]')
check('bundle patch is declared', typeof pkg.dsh?.bundle?.patch === 'string', String(pkg.dsh?.bundle?.patch))
const patchPath = path.join(packageRoot, String(pkg.dsh?.bundle?.patch ?? ''))
check('the patch file exists', existsSync(patchPath), patchPath)
if (existsSync(patchPath)) {
  const patch = readFileSync(patchPath, 'utf8')
  check('the patch inserts the plugin row by package name',
    patch.includes(pkg.name),
    patch.slice(0, 120))
}

console.log('\n[exports]')
const clientExport = pkg.exports?.['./client']
const clientRel = typeof clientExport === 'string' ? clientExport : clientExport?.default
check('exports["./client"] resolves to a string path', typeof clientRel === 'string', JSON.stringify(clientExport))
check('the client bundle exists', typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel)), String(clientRel))
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const clientPath = path.join(packageRoot, clientRel)
  check('the client bundle is non-empty', statSync(clientPath).size > 0, String(statSync(clientPath).size))
  const client = readFileSync(clientPath, 'utf8')
  check('the first line uses the __ModuleLoader__ convention', client.split('\n', 1)[0].includes('__ModuleLoader__'),
    client.split('\n', 1)[0].slice(0, 100))
  check('the bundle exports apply()', client.includes('exports.apply'), '(marker not found)')
} else {
  check('the client bundle is non-empty', false, 'bundle missing')
  check('the first line uses the __ModuleLoader__ convention', false, 'bundle missing')
  check('the bundle exports apply()', false, 'bundle missing')
}

console.log('\n[host half]')
check('lib/index.js exists', existsSync(path.join(packageRoot, 'lib/index.js')))
check('lib/client.js is excluded from the host entry points',
  pkg.exports?.['.']?.default !== './lib/client.js', JSON.stringify(pkg.exports?.['.']))

console.log('\n[five-row list cap]')
// Each long list is a scrolling viewport, not a truncation: dropping rows
// would hide a row's controls (a tunnel you cannot see is one you cannot turn
// off). The three viewports the cap applies to are pinned here, because losing
// one of the wrappers silently brings back a panel that scrolls for pages.
// 0.4.1 folded the page's mounted + detached sections into ONE list inside the
// per-host 「浏览工作区」dialog, so the four wrappers became three.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  check('LIST_CAP is 5', /const LIST_CAP = 5\b/.test(client))
  check('CappedList is defined', /function CappedList \(/.test(client))
  const capped = (client.match(/jsx\(CappedList, \{/g) ?? []).length
  check('all three lists are capped (hosts, forwards, host workspace dialog)', capped === 3, `found ${capped} wrappers`)
  check('the cap is measured, not assumed from a fixed row height',
    /getBoundingClientRect\(\)\.height/.test(client) && !/LIST_CAP \* \d+px/.test(client))
  check('a short list renders without a reserved scrollbar slot',
    /\.sshwsp-cap \{[^}]*\}/.test(client) && !/\.sshwsp-cap \{[^}]*overflow-y/.test(client),
    'an unconditional overflow-y reserves a gutter on lists that never scroll')
  check('overflow scrolls only once capped', /\.sshwsp-cap-scroll \{[^}]*overflow-y: auto/.test(client))
  check('capped rows drop their own bottom margin (flex does not collapse it)',
    /\.sshwsp-cap > \.sshwsp-card, \.sshwsp-cap > \.sshwsp-mount \{ margin-bottom: 0; \}/.test(client))
}

console.log('\n[stylesheet covers the classes the bundle renders]')
// A class can be rendered without ever being declared. That is invisible until
// someone reads the DOM: the layout pass that added the list cap deleted the
// `.sshwsp-empty` rule as collateral, and every empty / loading / error
// placeholder silently lost its padding and centring. Nothing failed, because
// no test compared what the bundle renders against what the sheet declares.
// Each entry below is a class the panel depends on for MEANING, not decoration.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  for (const className of ['sshwsp-empty', 'sshwsp-mount', 'sshwsp-mount-path', 'sshwsp-entry-meta', 'sshwsp-btn', 'sshwsp-input', 'sshwsp-mount-off', 'sshwsp-check']) {
    // Rendered either as its own class token or inside a multi-class list
    // ("sshwsp-mount sshwsp-mount-off"); the declaration is what this pins.
    check(`.${className} is rendered and declared`,
      client.includes(className) && new RegExp(`\\.${className}\\s*[,{]`).test(client),
      'used in the UI but missing from the injected stylesheet')
  }
} else {
  check('the client bundle is inspectable for declared classes', false, 'bundle missing')
}

console.log('\n[detached rows refuse interaction, not just attention]')
// A detached workspace's row must not only LOOK off — its buttons must stop
// responding. The mark alone is decoration; the pointer-events rule is what
// actually refuses the click, and it is easy to delete without noticing because
// the row still renders, merely greyed.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  check('a detached row declares its actions inert',
    /\[data-sshwsp-disabled="1"\]\s+button[^{]*\{[^}]*pointer-events:\s*none/.test(client),
    'a greyed row whose buttons still fire is a lie the user only discovers by clicking')
  check('...and the selector is generic, because those buttons belong to DSH',
    client.includes('[data-sshwsp-disabled="1"] button'),
    'naming our own class here would miss the sidebar row entirely')
  // The workspace HEADER must stay clickable: expanding it is how the sessions
  // a `detach` deliberately keeps stay reachable. Its own rule must therefore
  // not carry pointer-events. The session rows inside it are the opposite case
  // — the row IS the control that opens the session — and they are scoped by
  // the row key so the two can never be confused for one another.
  check('...while the workspace header itself stays clickable, so its group expands',
    !/(^|,)\s*\[data-sshwsp-disabled="1"\]\s*\{[^}]*pointer-events:\s*none/m.test(client),
    'disabling the header would hide which sessions the detach kept')
  check('...but a detached workspace\'s session rows are fully unreachable',
    /\[data-row-key\^="session:"\]\[data-sshwsp-disabled="1"\]\s*\{[^}]*pointer-events:\s*none/.test(client),
    'the row is the control that opens the session; dimming only its buttons leaves that action live')

  // CSS alone is not enough: `pointer-events: none` blocks the mouse but a row
  // reached with Tab still fires its actions on Enter. The keyboard path needs
  // `inert`, and the undo has to restore what was there rather than assuming
  // nothing was — DSH may have set its own tabindex or aria-disabled.
  check('the detached row also removes its buttons from the tab order',
    client.includes("control.setAttribute('inert', '')") && client.includes("control.setAttribute('tabindex', '-1')"),
    'a keyboard user could still trigger a disabled action')
  check('the undo remembers what it overwrote',
    client.includes('sshwspInertPrior') && /if \(was === null\) control\.removeAttribute\(name\)/.test(client),
    'blindly removing attributes would delete values DSH set itself')
}

console.log('\n[detached workspaces mark their sessions, not just their header]')
// A row keyed `session:<id>` carries no workspace at all, so the membership has
// to be resolved while the workspace is in hand. Greying only the group header
// leaves every session under it a live, clickable session whose workspace I/O
// fence is shut — the exact state the user reports as "sessions aren't greyed".
// This runs the real collector rather than grepping for a string, because the
// bug was a missing assignment, not a missing name.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  const start = client.indexOf('function collectRemoteWorkspaces')
  const end = client.indexOf('/** Update the mark source', start)
  check('the collector is extractable for a behaviour test', start !== -1 && end > start, 'collector not found')
  if (start !== -1 && end > start) {
    const sandbox = { remoteMarks: {}, knownDisabledPaths: new Set() }
    // The collector also maps each identity to the alias's pinned OS; an
    // EMPTY map keeps every row unpinned (the generic mark), which is the
    // baseline this behaviour test has always exercised.
    const factory = new Function('remoteMarks', 'knownDisabledPaths', 'hostOsByAlias',
      `${client.slice(start, end)}; return collectRemoteWorkspaces;`)
    const collect = factory(sandbox.remoteMarks, sandbox.knownDisabledPaths, new Map())
    collect([
      { id: 'ws-off', path: 'ssh://box/srv/off', title: 'off', sessionIds: ['s1', 's2'] },
      { id: 'ws-on', path: 'ssh://box/srv/on', title: 'on', sessionIds: ['s3'] },
      { id: 'ws-bare', path: 'ssh://box/srv/bare', title: 'bare' },
    ], ['ssh://box/srv/off'])
    check('a detached workspace\'s sessions are collected as disabled',
      JSON.stringify([...sandbox.remoteMarks.disabledSessionIds].sort()) === JSON.stringify(['s1', 's2']),
      JSON.stringify([...sandbox.remoteMarks.disabledSessionIds]))
    check('...a served workspace\'s sessions are not',
      !sandbox.remoteMarks.disabledSessionIds.has('s3'),
      'greyed a session whose workspace is still mounted')
    check('...and a workspace without a membership list does not throw',
      sandbox.remoteMarks.disabledSessionIds instanceof Set,
      'an older host may omit sessionIds entirely')
  }
}

console.log('\n[the unmount hint states BOTH outcomes, and only in the tooltip]')
// The two unmount modes have opposite consequences, so the hint has to name both
// rather than reassure about one: "the record and its sessions are kept" is true
// only while the checkbox is clear, and a user who ticks it and reads that line
// has been told the opposite of what will happen. It also lives in the tooltip
// alone — an always-on line under the row would have to be rewritten as the
// checkbox flips, and a second copy of the same sentence drifts from the first.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  const hints = [...client.matchAll(/'mounted\.detachHint': '([^']*)'/g)].map(match => match[1])
  const [zhHint = '', enHint = ''] = hints
  check('both locales define the unmount hint', hints.length === 2, `${hints.length} definition(s)`)
  check('the unmount hint names what happens WITHOUT the checkbox',
    /未勾选/.test(zhHint) && /保留/.test(zhHint),
    zhHint)
  check('...and what happens WITH it',
    /勾选/.test(zhHint) && /归档/.test(zhHint),
    zhHint)
  // The English hint is asserted on its own text, not on the bundle at large:
  // "archived" appears in unrelated keys, so a bundle-wide regex would pass even
  // if this one hint still described only the reversible branch.
  check('...in English too, so the two locales cannot diverge in meaning',
    /without/i.test(enHint) && /archived/i.test(enHint) && /deleted/i.test(enHint),
    enHint)
  // 0.4.1 moved the two unmount buttons into HostWorkspacesDialog, where the
  // arming callback is `armUnmount(wsPath)` and the confirmed one is
  // `unmount(wsPath, unmountMode)` — the tooltip contract is unchanged.
  check('the hint is carried by the unmount button',
    /title: t\('mounted\.detachHint'\),\s*\n\s*onClick: \(\) => armUnmount\(wsPath\)/
      .test(client),
    'the button that starts the flow lost its explanation')
  check('...and by the confirm button, which replaces it once armed',
    /title: t\('mounted\.detachHint'\),\s*\n\s*onClick: \(\) => unmount\(wsPath, unmountMode\)/
      .test(client),
    'the tooltip vanishes at the exact moment the click becomes irreversible')
  check('the hint is not duplicated as a standing line in the row',
    !/sshwsp-entry-meta', children: t\('mounted\.detachHint'\)/.test(client),
    'a second copy of the same sentence drifts from the tooltip')
}

console.log('\n[a deliberate disconnect looks like closing the tunnel by hand]')
// The user's requirement: disconnecting the SSH host while a tunnel is open must
// look and read exactly like closing that tunnel from the forward row. The two
// differences that matter are observable: the toast names the tunnels it shut
// down, and no "connection lost" failure line is left behind for a shutdown the
// user asked for. The panel's failure line is driven by the row's `error`, which
// is set only by the unplanned-drop path.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  const toasts = [...client.matchAll(/'hosts\.disconnectOkForwards': '([^']*)'/g)].map(match => match[1])
  const [zhToast = '', enToast = ''] = toasts
  check('both locales define the disconnect-with-forwards toast', toasts.length === 2, `${toasts.length} definition(s)`)
  check('the toast states how many tunnels went down',
    /\{n\}/.test(zhToast) && /转发/.test(zhToast), zhToast)
  check('...in English too', /\{n\}/.test(enToast) && /forward/i.test(enToast), enToast)
  check('the disconnect toast is chosen by the count the host reported',
    /closedForwards > 0\s*\n\s*\? t\('hosts\.disconnectOkForwards'\)\.replace\('\{n\}', String\(closedForwards\)\)/
      .test(client),
    'the toast would say the same thing whether or not tunnels were shut down')
  check('a disconnect with no tunnels keeps the plain message',
    /: t\('hosts\.disconnectOk'\)/.test(client),
    'one tunnel-free disconnect would otherwise announce "0 port forwards"')
}

console.log('\n[dialogs scroll their BODY, never their footer]')
// Selecting the Windows OS in the host editor adds two fields plus their hints,
// and the content simply overflowed the 80vh box: it painted past the bottom
// edge and covered the footer. The fix is structural — title, scrolling body,
// fixed footer — and it only holds if all three parts agree, so each one is
// pinned here (a max-height without a scrolling child is the same bug again).
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  const ruleOf = (selector) => {
    const match = client.match(new RegExp(`\\${selector}\\s*\\{[^}]*\\}`))
    return match === null ? '' : match[0]
  }
  const dialogRule = ruleOf('.sshwsp-dialog')
  const bodyRule = ruleOf('.sshwsp-dialog-body')
  const footerRule = ruleOf('.sshwsp-dialog-footer')
  check('the dialog clips its own overflow (content may not paint past the rounded box)',
    /overflow:\s*hidden/.test(dialogRule), dialogRule)
  check('the body is the scrolling part', /overflow-y:\s*auto/.test(bodyRule), bodyRule)
  check('...and may actually shrink: min-height:0 beats a flex item\'s content-sized minimum',
    /min-height:\s*0/.test(bodyRule),
    'without min-height the body refuses to shrink below its content, so the DIALOG scrolls and takes the footer with it')
  check('the footer never shrinks away', /flex:\s*0 0 auto/.test(footerRule), footerRule)

  // Structure, not just CSS: the two dialogs whose content grows with the form
  // must wrap it in a body element and keep the footer OUTSIDE it.
  const componentOf = (name) => {
    const start = client.indexOf(`function ${name} (`)
    if (start < 0) throw new Error(`client.js does not define ${name}()`)
    const next = client.indexOf('\n    function ', start + 1)
    return client.slice(start, next < 0 ? client.length : next)
  }
  for (const name of ['HostEditor', 'NiubashDialog']) {
    const body = componentOf(name)
    const bodyAt = body.indexOf("className: 'sshwsp-dialog-body'")
    const formAt = body.indexOf("className: 'sshwsp-form'")
    const footerAt = body.indexOf("className: 'sshwsp-dialog-footer'")
    check(`${name} wraps the form in a scrolling body`,
      bodyAt > 0 && formAt > bodyAt && /children:\s+jsxs\('div', \{ className: 'sshwsp-form'/.test(body),
      JSON.stringify({ body: bodyAt, form: formAt }))
    check(`${name} keeps the footer outside that body (so it stays visible)`,
      footerAt > bodyAt && footerAt > formAt, JSON.stringify({ body: bodyAt, footer: footerAt }))
  }
  check('the Windows-only rows really are conditional (the reason the form can grow)',
    /osKind === 'win' && field\(t\('editor\.bashPath'\)/.test(client)
    && /osKind === 'win' && checkbox\(/.test(client))
}

console.log('\n[the Niubash dialog follows a server-side job: closable, poll-while-running]')
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  const start = client.indexOf('function NiubashDialog (')
  const next = client.indexOf('\n    function ', start + 1)
  const dialog = client.slice(start, next < 0 ? client.length : next)

  check('closing is unconditional (the run is NOT the dialog\'s to lose)',
    dialog.includes('...backdropDismiss(onClose)') && !/if \(!running\) onClose\(\)/.test(dialog))
  check('the title bar is the shared DialogHead, wired to the same close',
    /jsx\(DialogHead, \{[\s\S]{0,400}?onClose/u.test(dialog)
    && /\(?:closeLabel|closeHint\): t\('dialog\.close'\)|closeLabel: t\('dialog\.close'\)/u.test(dialog),
    'the dialog grew its own title bar again instead of using dialog chrome')
  check('the footer keeps 关闭 AND 取消 while running',
    /onClick: onClose, children: t\('niubash\.close'\)/.test(dialog) && /t\('niubash\.cancel'\)/.test(dialog))
  check('cancel calls the dedicated route (never the fetch abort that used to own the run)',
    dialog.includes('API.niubashCancel') && !/\.abort\(\)/.test(dialog) && !/AbortController\(\)/.test(dialog))
  check('the running copy says the run continues in the background',
    /'niubash\.runningHint': '[^']*后台初始化/.test(client))

  const pollAt = dialog.indexOf('const tick = async () => {')
  check('polling is gated on a RUNNING job (no unconditional timer)',
    dialog.includes('if (!running) return undefined') && /React\.useEffect\(\(\) => \{\s*\n\s*if \(!running\) return undefined/.test(dialog),
    'an always-on timer would hit the host even while the dialog only displays a state')
  check('the interval is 1.5–2 s and single-flight (the next tick is scheduled after the answer)',
    /const NIUBASH_POLL_MS = 1800\b/.test(client) && pollAt > 0 && /timer = setTimeout\(tick/.test(dialog),
    'a setInterval would let a slow answer overlap the next request')
  check('...with no setInterval in this dialog at all', !/setInterval\(/.test(dialog))
  check('the timer is cleared on unmount / when the job settles',
    /clearTimeout\(timer\)/.test(dialog) && /return \(\) => \{\s*\n\s*stopped = true/.test(dialog))
  check('a settle toasts the verdict and asks the panel to refresh',
    dialog.includes('onChanged?.()') && /onToast\?\.\(\{ kind: 'err'/.test(dialog))
  check('the last settled job is rendered when the dialog is reopened',
    /settled !== null && jsxs\('div'/.test(dialog) && /'niubash\.lastRun'/.test(client))

  // The panel's job chip and its job-gated light poll both key off `/status`,
  // which only learns about a run after a refresh. If `start` did not tell the
  // panel, closing the dialog right after clicking would leave the panel blind:
  // no chip, and no completion toast — exactly the "background" promise this
  // feature makes. So the notification is part of the contract, not a courtesy.
  const startAt = dialog.indexOf('const start = async () => {')
  const cancelAt = dialog.indexOf('const cancel = async () => {')
  const startBody = startAt >= 0 && cancelAt > startAt ? dialog.slice(startAt, cancelAt) : ''
  {
    const acceptedAt = startBody.indexOf('await fetchJson(API.niubashInit')
    const notifyAt = startBody.indexOf('onChanged?.()')
    const catchAt = startBody.indexOf('} catch (err)')
    check('start notifies the panel the moment the run is accepted (one refresh, not only on settle)',
      acceptedAt > 0 && notifyAt > acceptedAt && (catchAt < 0 || notifyAt < catchAt),
      'the panel would otherwise never see a run that was started and then hidden by closing the dialog')
  }
  check('...and the start button stays disabled until the state query has landed',
    /const startDisabled = status === null \|\| statusError !== null/.test(dialog))
  check('a job that was ALREADY settled when the dialog opened does not toast (history is not news)',
    /if \(!watchedRef\.current\) return/.test(dialog) && dialog.includes('watchedRef'))
}

console.log('\n[the panel shows background jobs without unconditional polling]')
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  const start = client.indexOf('function RemoteWorkspacePanel (')
  const next = client.indexOf('\n    function ', start + 1)
  const panel = client.slice(start, next < 0 ? client.length : next)
  check('the panel reads the job list from /status',
    panel.includes('status.niubashJobs') && panel.includes('jobByAlias'))
  check('the light poll is gated on a running job and stops when the list is clear',
    /const jobsRunning = \[\.\.\.jobByAlias\.values\(\)\]\.some\(job => job\.running === true\)/.test(panel)
    && /if \(!jobsRunning\) return undefined/.test(panel))
  check('...and it is one /status query per tick (the heavy refresh stays event-driven)',
    /const next = await fetchJson\(API\.status\)/.test(panel))
  check('a settle toasts once, tracked by the previous running set (not by status identity)',
    panel.includes('runningJobsRef') && /setToast\(\{ kind: 'err'/.test(panel))
  check('...but stays quiet for the host whose dialog is open (the dialog already said it)',
    /finished\.filter\(job => !\(niubashHost !== null && niubashHost\.alias === job\.alias\)\)/.test(panel))
  check('the host card shows a background chip while a job is airborne',
    /niubashRunning && jsx\('span', \{/.test(client) && client.includes('data-sshwsp-niubash-job'))
  const labels = [...client.matchAll(/'niubash\.jobRunning': '([^']*)'/g)].map(match => match[1])
  check('the chip has both locales', labels.length === 2 && labels.some(text => text.includes('初始化中')), JSON.stringify(labels))
}

console.log('\n[checkbox hints wrap; the panel one-liners do not]')
// The e2e run failed exactly here (twice, at 1440 and 1280): the auto-deploy
// hint's scrollWidth was 863px inside a 407px box — the base `.sshwsp-check`
// is nowrap for the panel's one-line checkboxes, and the dialog label inherited
// it. The fix is scoped, so both behaviours must be pinned.
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  check('the dialog checkbox text may wrap', /\.sshwsp-check-text \{[^}]*white-space:\s*normal/u.test(client),
    'a nowrap inherited from .sshwsp-check clips every long dialog hint')
  check('...and the hint under it wraps anywhere with a readable line height',
    /\.sshwsp-check \.sshwsp-field-hint \{[^}]*white-space:\s*normal[^}]*overflow-wrap:\s*anywhere[^}]*line-height:\s*1\.55/u.test(client))
  check('...while the base checkbox row keeps nowrap (panel checkboxes stay one line)',
    /\.sshwsp-check \{[^}]*white-space:\s*nowrap/u.test(client))
  check('a checkbox row aligns to its first line and nudges only the box',
    /\.sshwsp-check\.sshwsp-field \{[^}]*align-items:\s*flex-start/u.test(client)
    && /\.sshwsp-check\.sshwsp-field > input\[type="checkbox"\] \{[^}]*margin-top:\s*3px/u.test(client))
  check('the auto-deploy hint still spells the default target (docs requirement)',
    client.includes('<用户目录>') && client.includes('放置路径可在') && client.includes('dsh-ssh-workspace'),
    'shortening the hint would satisfy the pixel test and lose the documentation')
}

console.log('\n[key/value rows make long paths readable]')
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  check('.sshwsp-kvrow is declared (label line + value line)',
    /\.sshwsp-kvrow \{[^}]*display:\s*flex[^}]*flex-direction:\s*column/u.test(client))
  check('.sshwsp-mount-path-wrap wraps anywhere in monospace 12px',
    /\.sshwsp-mount-path-wrap \{[^}]*font-family:[^}]*font-size:\s*12px[^}]*overflow-wrap:\s*anywhere[^}]*word-break:\s*break-all/u.test(client))
  check('the Niubash record rows use the wrapping value + a full-text title',
    /className: 'sshwsp-mount-path-wrap', title: String\(value\)/u.test(client))
  check('only the 远端路径 row offers a copy button (the rest are readable, not chrome)',
    /const recordRow = \(label, value, copyable = false\)/u.test(client)
    && /recordRow\(t\('niubash\.recordRoot'\), record\.root, true\)/u.test(client)
    && /recordRow\(t\('niubash\.recordRoot'\), probed\.root, true\)/u.test(client)
    && (client.match(/recordRow\(.*?, true\)/gu) ?? []).length === 2,
    'a copy button on every record row turns the block into a wall of buttons')
  check('the mounted-workspace rows carry the full path as a title',
    (client.match(/className: 'sshwsp-mount-path', title: wsPath/gu) ?? []).length === 2,
    'mounted and detached rows must both be inspectable without widening the panel')
  check('the forward row carries the full mapping as a title',
    /className: 'sshwsp-mount-path',\s*\n\s*\/\/ The row ellipsizes[\s\S]{0,220}?title: `\$\{forward\.localHost\}/u.test(client))
  check('...without disturbing the shared .sshwsp-mount layout',
    /\.sshwsp-mount \{[^}]*display:\s*flex/u.test(client))
}

console.log('\n[Niubash dialog: current state vs last run, source, reuse]')
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  const start = client.indexOf('function NiubashDialog (')
  const next = client.indexOf('\n    function ', start + 1)
  const dialog = client.slice(start, next < 0 ? client.length : next)
  const zhOf = (key) => {
    const match = client.match(new RegExp(`'${key.replaceAll('.', '\\.')}': '([^']*)'`))
    return match === null ? '' : match[1]
  }
  // The e2e contract literals must not move.
  check('the last-run labels keep their exact wording',
    zhOf('niubash.lastRun').includes('上次初始化结果')
    && zhOf('niubash.recordRoot').includes('远端路径')
    && zhOf('niubash.recordVersion').includes('版本')
    && zhOf('niubash.recordAt').includes('初始化时间')
    && zhOf('niubash.recordPlacement').includes('放置方式'))
  check('the state block names itself 当前状态 (state ≠ last run)',
    /t\('niubash\.sectionState'\)/u.test(dialog) && zhOf('niubash.sectionState').includes('当前状态'))
  check('the last run names its SOURCE and time',
    /t\('niubash\.lastRunSource'/u.test(dialog) && /\{source\}/u.test(zhOf('niubash.lastRunSource'))
    && /\{at\}/u.test(zhOf('niubash.lastRunSource'))
    && zhOf('niubash.sourceAuto').includes('自动部署') && zhOf('niubash.sourceManual').includes('手动'))
  check('the reused-without-record contradiction is explained',
    /recordMissing && jsx\('div'/u.test(dialog) && zhOf('niubash.recordMissing').includes('没有写入初始化记录'))
  check('a REUSED run hides the upload counts (0 files/bytes reads as "nothing happened")',
    /settled\.result\?\.reused !== true && recordRow\(t\('niubash\.resultFiles'\)/u.test(dialog)
    && /settled\.result\?\.reused !== true && recordRow\(t\('niubash\.resultBytes'\)/u.test(dialog))
  check('a running job shows a spinner, an indeterminate bar and elapsed seconds',
    dialog.includes("className: 'sshwsp-spinner'")
    && dialog.includes("className: 'sshwsp-progress'")
    && /t\('niubash\.runningElapsed', \{ s: elapsedSeconds \}\)/u.test(dialog)
    && /\{s\}/u.test(zhOf('niubash.runningElapsed')))
  check('...and the full background hint literal survives',
    zhOf('niubash.runningHint').includes('后台初始化中') && dialog.includes("t('niubash.runningHint')"))
  // R3: at 3px the gradient bar was invisible in a static frame. 4px + solid
  // fill on a bordered track is the minimum that reads as "something moves".
  check('the progress bar is visible: 4px, solid info fill, bordered track',
    /\.sshwsp-progress \{ height:\s*4px;[^}]*background:\s*var\(--dsw-alias-border-l2/u.test(client)
    && /\.sshwsp-progress-bar \{[^}]*background:\s*var\(--dsw-alias-button-info-fill/u.test(client)
    && !/\.sshwsp-progress-bar \{[^}]*linear-gradient/u.test(client),
    'a gradient flash at 3px does not read as progress in a screenshot')
  check('cancel is secondary while running; only the explicit click aborts',
    /title: t\('niubash\.cancelHint'\)/u.test(dialog) && zhOf('niubash.cancelHint').includes('关闭窗口不会中止'))
}

console.log('\n[dialog chrome: one title bar, aria wiring, conservative focus]')
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  // 0.4.1 added HostWorkspacesDialog (the per-host workspace list) as the tenth.
  check('every dialog uses the shared DialogHead', (client.match(/jsx\(DialogHead, \{/gu) ?? []).length === 10,
    `found ${(client.match(/jsx\(DialogHead, \{/gu) ?? []).length} call(s)`)
  check('DialogHead renders .sshwsp-dlg-head h2 with a stable id and the × control',
    /function DialogHead \(\{ title, id, onClose, closeLabel, closeHint \}\)/u.test(client)
    && /jsx\('h2', \{ id, children: title \}\)/u.test(client)
    && /className: 'sshwsp-icon-btn'/u.test(client))
  check('every backdrop is a labelled modal dialog',
    (client.match(/role: 'dialog'/gu) ?? []).length === 10
    && (client.match(/'aria-modal': 'true'/gu) ?? []).length === 10
    && (client.match(/'aria-labelledby': headingId/gu) ?? []).length === 10,
    'screen readers cannot name a dialog that never points at its heading')
  check('the footer wraps instead of clipping buttons on a narrow dialog',
    /\.sshwsp-dialog-footer \{[^}]*flex-wrap:\s*wrap[^}]*row-gap:\s*8px/u.test(client))
  check('the scrolling dialog body uses the host scrollbar variables, not a painted bar',
    /\.sshwsp-dialog-body \{[^}]*scrollbar-gutter:\s*stable[^}]*--dsh-scrollbar-thumb:\s*var\(--dsw-alias-scrollbar-bg-l2\)[^}]*--dsh-scrollbar-thumb-hover:\s*var\(--dsw-alias-scrollbar-hover-l2\)/u.test(client)
    && !/\.sshwsp-[^\s{]*::-webkit-scrollbar/u.test(client),
    'a hand-drawn scrollbar drifts from the host palette and vanishes on dark themes')
  check('focus handling is limited to the three dialogs that asked for it',
    (client.match(/useDialogFocus\(dialogRef\)/gu) ?? []).length === 3,
    'a blanket focus policy would fight native selects / the OS file picker')
  check('...and it focuses the CONTAINER (tabIndex -1), not an input',
    /ref: dialogRef,\s*\n\s*tabIndex: -1/u.test(client) && /typeof node\.focus === 'function'/u.test(client))
  // R3: the container is a keyboard STARTING POINT, not a control. Its focus
  // ring drew a 2px outline around the whole panel (looked "selected"); the
  // visible indicator belongs to the actual controls.
  check('the dialog container focus paints no ring over the whole panel',
    /\.sshwsp-dialog:focus, \.sshwsp-dialog:focus-visible \{ outline:\s*none; \}/u.test(client),
    'a focus ring on the container reads as a persistent selected state')
  const chromeStart = client.indexOf('function DialogHead (')
  const chromeEnd = client.indexOf('function HostCard (', chromeStart)
  const chrome = chromeStart >= 0 && chromeEnd > chromeStart ? client.slice(chromeStart, chromeEnd) : ''
  check('no focus trap and no Escape handler were added (deliberate scope)',
    !/focusTrap|trapFocus/u.test(client) && chrome !== '' && !/onKeyDown|Escape/u.test(chrome)
    && !/useDialogFocus[\s\S]{0,600}?onKeyDown/u.test(client),
    'the conservative a11y boundary is documented; a half-working trap is worse than none')
}

console.log('\n[the host editor groups its fields]')
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  check('.sshwsp-form-group draws a separator only between groups',
    /\.sshwsp-form-group \+ \.sshwsp-form-group \{[^}]*border-top/u.test(client))
  check('...with a readable 12px/700 primary-colour title and a stronger separator',
    /\.sshwsp-form-group-title \{[^}]*font-size:\s*12px[^}]*font-weight:\s*700[^}]*letter-spacing:\s*0[^}]*--dsw-alias-label-primary/u.test(client)
    && /\.sshwsp-form-group \+ \.sshwsp-form-group \{[^}]*--dsw-alias-border-l2[^}]*padding-top:\s*16px/u.test(client))
  for (const key of ['editor.group.conn', 'editor.group.auth', 'editor.group.os', 'editor.group.optional']) {
    check(`${key} exists in both locales`,
      (client.match(new RegExp(`'${key.replaceAll('.', '\\.')}': '[^']+'`, 'gu')) ?? []).length === 2)
  }
  // 0.4.1: the editor is now four groups (connection / auth / OS / optional),
  // and the two retired group keys must be gone from BOTH dictionaries with no
  // call site left behind — a leftover row is how a removed surface returns.
  for (const key of ['editor.group.behavior', 'editor.group.advanced']) {
    check(`${key} is deleted from both dictionaries and unreferenced`,
      (client.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'gu')) ?? []).length === 0
      && !client.includes(`t('${key}')`))
  }
  // Required fields keep their label text verbatim and append the marker; the
  // control carries aria-required. The label text itself is what e2e anchors on.
  check('required labels append a .sshwsp-field-req marker after the text',
    client.includes("const requiredMark = () => jsx('span', {")
    && client.includes("className: 'sshwsp-field-req'")
    && client.includes("'aria-hidden': 'true'")
    && /\.sshwsp-field-req \{ margin-left:\s*3px; color:\s*var\(--dsw-alias-state-error-primary/u.test(client),
    'the marker must be appended, never interleaved into the label text')
  check('required controls carry aria-required and their fields pass required=true',
    (client.match(/'aria-required': 'true'/gu) ?? []).length >= 4
    && /field\(t\('editor\.alias'\),[\s\S]{0,200}?\), true\)/u.test(client)
    && /field\(t\('editor\.host'\),[\s\S]{0,200}?\), true\)/u.test(client)
    && /field\(t\('editor\.user'\),[\s\S]{0,200}?\), true\)/u.test(client)
    && /field\(t\('editor\.keyPath'\),[\s\S]{0,200}?\), true\)/u.test(client)
    && /field\(t\('editor\.password'\),[\s\S]{0,200}?\), true\)/u.test(client),
    'aria-required + the trailing marker are what make a field required')
  check('the optional group is a real disclosure button, collapsed by default',
    client.includes("const [optionalOpen, setOptionalOpen] = React.useState(false)")
    && client.includes("className: 'sshwsp-collapse-head'")
    && client.includes("type: 'button',")
    && client.includes("'aria-expanded': optionalOpen,")
    && client.includes("...(optionalOpen ? { 'aria-controls': OPTIONAL_BODY_ID } : {}),")
    && client.includes("children: jsx(ChevronIcon, {})")
    && client.includes('optionalOpen && jsxs(\'div\', {')
    && client.includes("'data-sshwsp-collapse': 'optional',"),
    'aria-expanded / aria-controls / render-on-expand are the contract')
  check('the optional header badges only when something is set',
    client.includes("optionalSetCount > 0 && jsx('span', {")
    && client.includes("className: 'sshwsp-collapse-badge'")
    && client.includes("t('editor.optionalSet', { n: optionalSetCount })"))
  // The old nested disclosure (a second button + collapse/expand labels) is
  // retired: the prompt rows render straight inside 「可选设置」, and the three
  // keys that only that button used are gone from both dictionaries.
  check('the nested prompt disclosure is gone (rows render inside 可选设置)',
    !client.includes("'prompts.hostConfig':") && !client.includes("t('prompts.hostConfig')")
    && !client.includes("'prompts.collapse':") && !client.includes("t('prompts.collapse')")
    && !client.includes("t('prompts.expandHint')")
    && /'data-sshwsp-collapse': 'optional',[\s\S]{0,4000}?PromptEntryRows/u.test(client))
  check('the collapse stylesheet uses host theme variables only',
    /\.sshwsp-collapse-head:focus-visible \{[^}]*box-shadow:/u.test(client)
    && /\.sshwsp-collapse-chevron \{[^}]*transition:\s*transform 120ms ease-out/u.test(client)
    && /\.sshwsp-collapse-chevron\.is-open \{ transform:\s*rotate\(90deg\); \}/u.test(client)
    && /\.sshwsp-collapse-body \{ display:\s*flex; flex-direction:\s*column; gap:\s*12px; \}/u.test(client)
    && /prefers-reduced-motion: reduce\)[\s\S]{0,400}?\.sshwsp-collapse-chevron \{ transition:\s*none; \}/u.test(client))
  check('the port field is a class, not an inline flex-basis (so ≤560px can unpin it)',
    client.includes("className: 'sshwsp-field sshwsp-field-port'") && !client.includes("style: { flex: '0 0 110px' }")
    && /\.sshwsp-field-port \{[^}]*flex:\s*0 0 110px/u.test(client))
  // R3: the default-directory input and its 选择… button share one baseline
  // INSIDE the field (the old flex-end pushed the button below the hint).
  check('the default-path input and its pick button share one baseline',
    /\.sshwsp-field-row \{ display:\s*flex; gap:\s*8px; align-items:\s*center; \}/u.test(client)
    && /\.sshwsp-field-row \.sshwsp-input \{ flex:\s*1; min-width:\s*0; \}/u.test(client)
    && client.includes("className: 'sshwsp-field-row'")
    && !client.includes("style: { flex: '0 0 auto', alignSelf: 'flex-end' }"),
    'the companion button must not float to the hint bottom')
  check('a ≤560px layout turns form rows into one column and shrinks the dialog',
    /@media \(max-width: 560px\)[\s\S]{0,500}?\.sshwsp-form-row \{ flex-direction: column; \}/u.test(client)
    && /@media \(max-width: 560px\)[\s\S]{0,300}?\.sshwsp-dialog, \.sshwsp-dialog-narrow \{ width: calc\(100vw - 24px\)/u.test(client))
}

console.log('\n[the host card is two-row, with destructive actions grouped away]')
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  check('the card stacks info above actions',
    /\.sshwsp-host \{[^}]*flex-direction:\s*column[^}]*align-items:\s*stretch/u.test(client))
  check('actions start at the left and wrap',
    /\.sshwsp-host-actions \{[^}]*flex-wrap:\s*wrap[^}]*justify-content:\s*flex-start/u.test(client))
  check('delete / forget-key live in their own danger group',
    client.includes("className: 'sshwsp-host-danger'")
    && /\.sshwsp-host-danger \{[^}]*margin-left:\s*auto/u.test(client)
    && /@media \(max-width: 640px\) \{ \.sshwsp-host-danger \{ margin-left: 0; \} \}/u.test(client))
  check('forget-key is styled destructive too',
    /className: 'sshwsp-btn sshwsp-btn-danger',\s*\n\s*onClick: \(\) => setConfirming\('forget'\)/u.test(client))
  check('the test button is no longer the card primary', /key: 'test',\s*\n\s*className: 'sshwsp-btn',/u.test(client))
  check('the danger group stays inside .sshwsp-host-actions (e2e targets its buttons)',
    /className: 'sshwsp-host-actions', children: actions/u.test(client))
  check('the running chip sits in the alias row',
    /className: 'sshwsp-host-alias'[\s\S]{0,1400}?data-sshwsp-niubash-job/u.test(client))
}

console.log('\n[empty states are prose, not centered placeholders]')
if (typeof clientRel === 'string' && existsSync(path.join(packageRoot, clientRel))) {
  const client = readFileSync(path.join(packageRoot, clientRel), 'utf8')
  check('.sshwsp-hint is declared for explanatory prose',
    /\.sshwsp-hint \{[^}]*font-size:\s*12px[^}]*line-height:\s*1\.55/u.test(client))
  check('.sshwsp-empty is left-aligned with room for a sentence',
    /\.sshwsp-empty \{[^}]*text-align:\s*left[^}]*padding:\s*10px 2px 12px[^}]*font-size:\s*12px/u.test(client))
  check('the panel prose actually uses .sshwsp-hint',
    (client.match(/className: 'sshwsp-hint'/gu) ?? []).length >= 5)
  check('the empty-forward line points at the next action',
    client.includes('还没有端口转发') && client.includes('保存并转发'))
  // 0.4.1 removed the page's two workspace sections: the lists live in the
  // per-host 「浏览工作区」dialog now, so the empty case must be answered THERE —
  // in prose, like every other empty state in this panel. The keys themselves
  // are deleted, so a leftover section cannot silently come back.
  check('the detached page section and its keys are gone (entry moved into the host workspace dialog)',
    !client.includes("t('detached.title')") && !client.includes("t('detached.none')"),
    `detached.title=${client.includes("t('detached.title')")} detached.none=${client.includes("t('detached.none')")}`)
  // 0.4.1 review fix: the workspace dialog now serves two sources (one host /
  // no host at all), so the empty line is the caller's `emptyText` — the dialog
  // hard-codes neither key, and both callers must still hand over prose.
  check('the host workspace dialog answers "nothing mounted here" as prose, not a placeholder',
    /className: 'sshwsp-empty', children: emptyText/u.test(client)
    && !client.includes("className: 'sshwsp-empty', children: t('workspaces.none')"),
    'expected the dialog to render its emptyText prop')
  check('both dialog sources supply a real empty text (a host / the host-less group)',
    client.includes("emptyText: activeWorkspaceHost !== null ? t('workspaces.none') : t('orphans.none'),"))
}

console.log('\n[the bundles parse]')
// Every other check in this file reads the bundle as TEXT, so a file that does
// not even parse still passes them all: the string it greps for is present in a
// broken file just as readily. That happened for real — a stray backtick inside
// a CSS template literal ended the literal early and the whole client bundle
// became a syntax error, while this suite reported against it successfully.
// `node --check` is a parse, not an execution, so it stays dependency-free.
{
  const { spawnSync } = await import('node:child_process')
  const targets = [pkg.main, clientRel, pkg.dsh?.bundle?.patch]
    .filter(entry => typeof entry === 'string' && entry.endsWith('.js'))
  for (const target of targets) {
    const file = path.join(packageRoot, target)
    if (!existsSync(file)) continue
    const result = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' })
    check(`${target} parses`, result.status === 0,
      (result.stderr ?? '').split('\n').find(line => line.trim() !== '') ?? `exit ${result.status}`)
  }
}

console.log('\n[publish whitelist]')
const files = pkg.files ?? []
check('lib/ ships in the tarball', files.includes('lib/'), JSON.stringify(files))
check('cordis.patch.yml ships in the tarball', files.includes('cordis.patch.yml'), JSON.stringify(files))
check('tests are not shipped in the tarball', !files.some(entry => String(entry).startsWith('tests')), JSON.stringify(files))

console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
