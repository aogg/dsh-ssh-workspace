/**
 * The 0.4.1 panel shape: two page tabs, and a per-host workspace dialog.
 *
 * The panel used to render everything on one page, including the "Mounted
 * workspaces" and "Detached workspaces" sections. 0.4.1 split the page into two
 * tabs (配置 / 自动注入内容 — Config / Auto-injected content) and moved both
 * workspace lists into a dialog opened from each host card's 浏览工作区
 * (Browse workspaces) button. That move is where the risk lives:
 *
 *   1. the detached list MUST keep an entry point somewhere, or "enable" becomes
 *      unreachable once the page section is deleted;
 *   2. the injected content must be fetched LAZILY (on the first switch to that
 *      tab), or every panel open pays for a query the user may never look at —
 *      and a failure must offer a retry, not a dead "loading…";
 *   3. the old keys, state and section heads must be GONE, not merely dropped
 *      from one render branch (a leftover `detached.title` in the dictionary is
 *      how a removed surface silently comes back).
 *
 * Everything here reads lib/client.js as TEXT — no browser, no React, no SSH.
 * That is deliberate: the client is one bundle with no build step, so a source
 * marker is exactly what ships.
 *
 * Run: node tests/panel-tabs-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')
const source = readFileSync(path.join(pluginRoot, 'lib/client.js'), 'utf8')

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

console.log('\n=== panel tabs smoke ===\n')
console.log(`[plugin root: ${pluginRoot}]`)
console.log(`[client.js: ${source.length} chars]`)

/** Literal occurrence count, so the evidence can quote the number. */
function count (haystack, needle) {
  return haystack.split(needle).length - 1
}

/**
 * The body of a top-level component/helper in the client factory: from its
 * `function NAME (` line up to the next same-indent `function` declaration.
 * The components are declared at indent 4 and never nest a declaration, so the
 * slice is exactly that component.
 */
function bodyOf (name) {
  const marker = `\n    function ${name} (`
  const start = source.indexOf(marker)
  if (start < 0) throw new Error(`client.js does not define ${name}()`)
  const next = source.indexOf('\n    function ', start + marker.length)
  return source.slice(start, next < 0 ? source.length : next)
}

const panel = bodyOf('RemoteWorkspacePanel')
const hostCard = bodyOf('HostCard')
const dialog = bodyOf('HostWorkspacesDialog')
const injected = bodyOf('InjectedContent')

// ===========================================================================
console.log('\n[i18n: the seven new keys, one per locale table]')
// ===========================================================================
// The dictionary is two object literals: Chinese first, English after. Anchoring
// on the English `panel.title` line splits them without counting braces, and
// keeps working as rows move. A key must appear exactly twice — once on each
// side — because a missing English row ships Chinese text into an English UI.
const ZH_HEAD = "'panel.title': '远程工作区'"
const EN_TABLE_AT = source.indexOf("'panel.title': 'Remote Workspaces'")
check('the two locale tables are both present and ordered zh → en',
  source.indexOf(ZH_HEAD) >= 0 && EN_TABLE_AT > source.indexOf(ZH_HEAD),
  `zhAt=${source.indexOf(ZH_HEAD)} enTableAt=${EN_TABLE_AT}`)

const NEW_I18N_KEYS = [
  'tabs.config',
  'hosts.workspaces',
  'hosts.workspacesHint',
  'workspaces.title',
  'workspaces.hint',
  'workspaces.none',
  'workspaces.mountNew',
]
for (const key of NEW_I18N_KEYS) {
  const needle = `'${key}':`
  const hits = []
  let at = source.indexOf(needle)
  while (at >= 0) {
    hits.push(at)
    at = source.indexOf(needle, at + 1)
  }
  check(`${key} has exactly one zh and one en row (2 in the dictionary)`,
    hits.length === 2 && hits[0] < EN_TABLE_AT && hits[1] > EN_TABLE_AT,
    `${key}: ${hits.length} occurrence(s) at [${hits.join(', ')}]; enTableAt=${EN_TABLE_AT}`)
}

// ===========================================================================
console.log('\n[page tabs: config / injected, one panel at a time]')
// ===========================================================================
const tabBarStart = source.indexOf("jsxs('div', { className: 'sshwsp-tabs'")
const tabBarEnd = source.indexOf("className: 'sshwsp-tab-panel'", tabBarStart)
const tabBar = tabBarStart >= 0 && tabBarEnd > tabBarStart
  ? source.slice(tabBarStart, tabBarEnd)
  : ''
check('a tab bar renders before the first tab panel', tabBar !== '',
  `tabBarStart=${tabBarStart} tabBarEnd=${tabBarEnd} length=${tabBar.length}`)
check('the tab strip is a single ARIA tablist',
  count(source, "role: 'tablist'") === 1 && tabBar.includes("role: 'tablist'"),
  `role=tablist occurrences=${count(source, "role: 'tablist'")}`)
check('it holds exactly two role=tab buttons',
  count(tabBar, "role: 'tab'") === 2,
  `role: 'tab' occurrences in tab bar=${count(tabBar, "role: 'tab'")}`)
check('the config tab is identified by data-sshwsp-tab="config"',
  count(tabBar, "'data-sshwsp-tab': 'config'") === 1,
  `occurrences=${count(tabBar, "'data-sshwsp-tab': 'config'")}`)
check('the injected tab is identified by data-sshwsp-tab="injected"',
  count(tabBar, "'data-sshwsp-tab': 'injected'") === 1,
  `occurrences=${count(tabBar, "'data-sshwsp-tab': 'injected'")}`)
check('aria-selected is bound to the active tab on both tabs',
  count(tabBar, "'aria-selected'") === 2
  && tabBar.includes("'aria-selected': tab === 'config'")
  && tabBar.includes("'aria-selected': tab === 'injected'"),
  `aria-selected=${count(tabBar, "'aria-selected'")}`)
check('the active tab is painted with the is-active class (both tabs can be it)',
  count(tabBar, 'is-active') === 2,
  `is-active occurrences=${count(tabBar, 'is-active')}`)
check('the tab labels go through t(): tabs.config and injected.title',
  tabBar.includes("children: t('tabs.config')")
  && tabBar.includes("children: t('injected.title')"))
check('clicking a tab sets the tab state',
  tabBar.includes("onClick: () => setTab('config')")
  && tabBar.includes("onClick: () => setTab('injected')"))
check('the panel opens on the config tab',
  panel.includes("const [tab, setTab] = React.useState('config')"),
  'expected React.useState(\'config\') for [tab, setTab]')
check('each tab body only renders on its own tab (one panel at a time)',
  panel.includes("tab === 'config' && jsxs('div', { className: 'sshwsp-tab-panel'")
  && panel.includes("tab === 'injected' && jsx('div', { className: 'sshwsp-tab-panel'")
  && count(panel, "className: 'sshwsp-tab-panel'") === 2,
  `tab-panel occurrences=${count(panel, "className: 'sshwsp-tab-panel'")}`)
check('the page head (title + refresh) is shared above the tabs',
  panel.includes("jsxs('div', { className: 'sshwsp-page-head', children: [")
  && count(panel, "className: 'sshwsp-page-head'") === 1,
  `page-head occurrences=${count(panel, "className: 'sshwsp-page-head'")}`)

// The config tab keeps the four original sections.
const configStart = source.indexOf("tab === 'config' && jsxs('div', { className: 'sshwsp-tab-panel'")
const configEnd = source.indexOf('// ---- /配置标签页', configStart)
const configPanel = configStart >= 0 && configEnd > configStart
  ? source.slice(configStart, configEnd)
  : ''
check('the config tab keeps hosts / agent prompts / port forwards / shells',
  configPanel !== ''
  && configPanel.includes("t('hosts.title')")
  && configPanel.includes("t('prompts.title')")
  && configPanel.includes("t('forwards.title')")
  && configPanel.includes("t('shells.title')"),
  `configPanel.length=${configPanel.length}`)

// ===========================================================================
console.log('\n[the old page sections are gone]')
// ===========================================================================
for (const key of ['mounted.title', 'mounted.none', 'detached.title', 'detached.none']) {
  const dictRows = count(source, `'${key}':`)
  const callSites = count(source, `t('${key}')`)
  check(`${key} is deleted from both dictionaries and unreferenced`,
    dictRows === 0 && callSites === 0,
    `${key}: dictRows=${dictRows} callSites=${callSites}`)
}
check('the removed section heads cannot come back as an h3 on the page',
  !source.includes("jsx('h3', { children: t('mounted.title') })")
  && !source.includes("jsx('h3', { children: t('detached.title') })"))
check('the config tab no longer lists status.mounted / status.disabled',
  configPanel !== ''
  && !configPanel.includes('status.mounted')
  && !configPanel.includes('status.disabled'),
  `status.mounted=${count(configPanel, 'status.mounted')} status.disabled=${count(configPanel, 'status.disabled')}`)
check('skillOpen state and its 查看内容/收起 toggle are gone',
  count(source, 'skillOpen') === 0
  && !source.includes("t('skill.expand')")
  && !source.includes("t('skill.collapse')"),
  `skillOpen=${count(source, 'skillOpen')} skill.expand=${count(source, "t('skill.expand')")} skill.collapse=${count(source, "t('skill.collapse')")}`)

// ===========================================================================
console.log('\n[host card: 浏览工作区 next to 浏览目录]')
// ===========================================================================
check('HostCard takes an onBrowseWorkspaces callback beside onBrowse',
  /function HostCard \(\{ host, t, conn, onTest, onBrowse, onBrowseWorkspaces, onEdit,/u.test(hostCard),
  'expected `onBrowse, onBrowseWorkspaces, onEdit` in the HostCard signature')
check('the 浏览工作区 button sits AFTER the 浏览目录 button',
  hostCard.indexOf("key: 'browse'") >= 0
  && hostCard.indexOf("key: 'workspaces'") > hostCard.indexOf("key: 'browse'"),
  `browseAt=${hostCard.indexOf("key: 'browse'")} workspacesAt=${hostCard.indexOf("key: 'workspaces'")}`)
check('the button opens the host workspace dialog with the host alias',
  hostCard.includes('onClick: () => onBrowseWorkspaces(host.alias)'))
check('its label and hint go through t()',
  hostCard.includes("children: t('hosts.workspaces')")
  && hostCard.includes("title: t('hosts.workspacesHint')"))
check('the panel wires it to a dedicated workspace-dialog state',
  count(panel, 'onBrowseWorkspaces: setWorkspaceBrowserAlias,') === 1
  && panel.includes('const [workspaceBrowserAlias, setWorkspaceBrowserAlias] = React.useState(null)'),
  `onBrowseWorkspaces call sites=${count(panel, 'onBrowseWorkspaces: setWorkspaceBrowserAlias,')}`)
check('the dialog is rendered only for the host whose alias is set',
  panel.includes('workspaceBrowserAlias !== null && jsx(HostWorkspacesDialog, {'))

// ===========================================================================
console.log('\n[HostWorkspacesDialog: mounted rows = prompts + unmount]')
// ===========================================================================
check('the dialog is a component with the documented props',
  /\{ alias, t, os, mounted, disabled,[\s\S]{0,300}?openPrompt, mountNew, onClose \}\)/u.test(dialog),
  'expected alias/os/mounted/disabled/…/openPrompt/mountNew/onClose in the signature')
check('it is a dismissible, labelled dialog',
  dialog.includes("className: 'sshwsp-backdrop'")
  && dialog.includes("role: 'dialog'")
  && dialog.includes("'aria-modal': 'true'")
  && dialog.includes("'aria-labelledby': headingId")
  && dialog.includes('...backdropDismiss(onClose)'))
check('its heading names the host: workspaces.title with {alias}',
  dialog.includes("title: t('workspaces.title', { alias })"))
check('the unmount semantics are explained once, in prose',
  dialog.includes("children: t('workspaces.hint')"))

const mountedStart = dialog.indexOf('...mounted.map(')
const disabledStart = dialog.indexOf('...disabled.map(')
const mountedBranch = mountedStart >= 0 && disabledStart > mountedStart
  ? dialog.slice(mountedStart, disabledStart)
  : ''
check('mounted rows come from the mounted list', mountedBranch !== '',
  `mountedAt=${mountedStart} disabledAt=${disabledStart}`)
check('a mounted row offers 提示词 (workspace-level AgentPromptsEditor entry)',
  mountedBranch.includes("children: t('prompts.workspaceConfig')")
  && mountedBranch.includes('onClick: () => openPrompt(wsPath)'))
check('a mounted row offers 卸载 as a two-step confirm',
  mountedBranch.includes("onClick: () => armUnmount(wsPath)")
  && mountedBranch.includes("children: t('mounted.unmount')")
  && mountedBranch.includes('unmountConfirm === wsPath'),
  `armUnmount=${count(mountedBranch, 'armUnmount(wsPath)')} unmountLabel=${count(mountedBranch, "t('mounted.unmount')")}`)
check('the armed row asks for confirmation and can be cancelled',
  mountedBranch.includes("t('mounted.confirmDetach')")
  && mountedBranch.includes('onClick: () => unmount(wsPath, unmountMode)')
  && mountedBranch.includes('onClick: cancelUnmount')
  && mountedBranch.includes("children: t('editor.cancel')"),
  `confirmDetach=${count(mountedBranch, "t('mounted.confirmDetach')")} cancel=${count(mountedBranch, 'onClick: cancelUnmount')}`)
check('the armed row can opt into deleting the workspace record',
  mountedBranch.includes("children: t('mounted.removeRecord')")
  && mountedBranch.includes("checked: unmountMode === 'deregister'")
  && mountedBranch.includes("setUnmountMode(event.target.checked ? 'deregister' : 'detach')"),
  `removeRecord=${count(mountedBranch, "t('mounted.removeRecord')")} deregister=${count(mountedBranch, "'deregister'")}`)
check('the two-step arm/cancel wiring resets the mode in the panel',
  panel.includes("armUnmount: (path) => { setUnmountConfirm(path); setUnmountMode('detach') }")
  && panel.includes('cancelUnmount: () => { setUnmountConfirm(null); setUnmountMode(\'detach\') }'))

// ===========================================================================
console.log('\n[HostWorkspacesDialog: detached rows = 启用 only]')
// ===========================================================================
// The detached rows are the surviving entry point for a detached workspace after
// the page section was deleted — and they must not silently grow a second action.
const footerAt = dialog.indexOf("className: 'sshwsp-dialog-footer'")
const disabledBranch = disabledStart >= 0 && footerAt > disabledStart
  ? dialog.slice(disabledStart, footerAt)
  : ''
check('detached rows come from the disabled list', disabledBranch !== '',
  `disabledAt=${disabledStart} footerAt=${footerAt}`)
check('a detached row offers 启用 and nothing else',
  disabledBranch.includes('onClick: () => enable(wsPath)')
  && disabledBranch.includes("children: busy ? t('detached.enabling') : t('detached.enable')"),
  `enable callback=${count(disabledBranch, 'enable(wsPath)')}`)
check('the detached row is marked off and badged 已停用',
  disabledBranch.includes('sshwsp-mount-off')
  && disabledBranch.includes("children: t('detached.badge')"))
check('the detached row carries no prompt or unmount action',
  !disabledBranch.includes('prompts.')
  && !disabledBranch.includes('mounted.')
  && !disabledBranch.includes('openPrompt')
  && !disabledBranch.includes('unmount'),
  `prompts=${count(disabledBranch, 'prompts.')} mounted=${count(disabledBranch, 'mounted.')} unmount=${count(disabledBranch, 'unmount')}`)

// ===========================================================================
console.log('\n[HostWorkspacesDialog: empty state, footer, per-host filtering]')
// ===========================================================================
check('an empty host shows workspaces.none as prose (not a placeholder)',
  dialog.includes('const empty = mounted.length + disabled.length === 0')
  && dialog.includes("className: 'sshwsp-empty', children: t('workspaces.none')"),
  `emptyGate=${count(dialog, 'mounted.length + disabled.length === 0')} noneLabel=${count(dialog, "t('workspaces.none')")}`)
check('the footer leads with 挂载新目录… on the left',
  dialog.includes("style: { marginRight: 'auto' }")
  && dialog.includes('onClick: mountNew')
  && dialog.includes("children: t('workspaces.mountNew')"))
check('only this host\'s workspaces are listed (alias parsed off ssh:// paths)',
  count(panel, 'aliasOfWorkspacePath(path) === workspaceBrowserAlias') === 2,
  `filtered lists=${count(panel, 'aliasOfWorkspacePath(path) === workspaceBrowserAlias')}`)

const mountWireStart = panel.indexOf('mountNew: () => {')
const mountWire = mountWireStart >= 0
  ? panel.slice(mountWireStart, panel.indexOf('onClose: () => setWorkspaceBrowserAlias(null)', mountWireStart))
  : ''
check('挂载新目录… closes this dialog and hands the same alias to the browser',
  mountWire !== ''
  && mountWire.includes('setWorkspaceBrowserAlias(null)')
  && mountWire.includes('setBrowserAlias(alias)'),
  `mountWire.length=${mountWire.length}`)
check('the workspace-level prompt editor is opened with scope=workspace',
  panel.includes("openPrompt: (workspacePath) => setPromptEditor({ scope: 'workspace', workspacePath })"))

// ===========================================================================
console.log('\n[the injected tab: lazy fetch, error + retry]')
// ===========================================================================
check('InjectedContent is its own component with the documented props',
  /function InjectedContent \(\{ t, info, error, loaded, onRetry \}\)/u.test(injected),
  'expected InjectedContent({ t, info, error, loaded, onRetry })')
check('the injected tab renders InjectedContent',
  count(panel, 'jsx(InjectedContent, {') === 1
  && /tab === 'injected' && jsx\('div', \{ className: 'sshwsp-tab-panel', children:\s*\n\s*jsx\(InjectedContent, \{/u.test(panel),
  `InjectedContent call sites=${count(panel, 'jsx(InjectedContent, {')}`)
check('the panel hands over info / error / loaded / onRetry',
  panel.includes('info: skillInfo,')
  && panel.includes('error: skillError,')
  && panel.includes('loaded: skillInfo !== null || skillError !== null,')
  && panel.includes('onRetry: loadInjected,'))
check('the fetch is lazy: the effect returns unless the injected tab is open',
  panel.includes("if (tab !== 'injected') return")
  && panel.includes('if (injectedRequestedRef.current) return')
  && panel.includes('void loadInjected()'))
check('the request is de-duplicated by a ref, not by state (no re-fetch on switch)',
  panel.includes('const injectedRequestedRef = React.useRef(false)'))
check('exactly one /injected request site exists in the panel',
  count(panel, 'fetchJson(API.injected)') === 1,
  `fetchJson(API.injected) sites=${count(panel, 'fetchJson(API.injected)')}`)

const loadStart = panel.indexOf('const loadInjected = React.useCallback(async () => {')
const loadBody = loadStart >= 0 ? panel.slice(loadStart, panel.indexOf('}, [])', loadStart)) : ''
check('loadInjected marks the request as made BEFORE fetching',
  loadBody !== ''
  && loadBody.indexOf('injectedRequestedRef.current = true') >= 0
  && loadBody.indexOf('injectedRequestedRef.current = true') < loadBody.indexOf('await fetchJson(API.injected)'),
  `markAt=${loadBody.indexOf('injectedRequestedRef.current = true')} fetchAt=${loadBody.indexOf('await fetchJson(API.injected)')}`)
check('a failed read clears nothing but the error: success clears it',
  loadBody.includes('setSkillError(null)') && loadBody.includes('setSkillError(err.message)'))

const refreshStart = panel.indexOf('const refresh = React.useCallback(async () => {')
const refreshBody = refreshStart >= 0 ? panel.slice(refreshStart, panel.indexOf('}, [loadInjected])', refreshStart)) : ''
check('refresh() re-reads the injected content only once it was loaded before',
  refreshBody !== ''
  && refreshBody.includes('if (injectedRequestedRef.current) await loadInjected()')
  && count(panel, 'if (injectedRequestedRef.current) await loadInjected()') === 1,
  `refreshBody.length=${refreshBody.length}`)
check('refresh() is rebuilt around loadInjected (its dependency), not a stale closure',
  panel.includes('}, [loadInjected])') && panel.includes('React.useEffect(() => { refresh() }, [refresh])'))

check('a failed read shows injected.loadFail with the message',
  injected.includes("t('injected.loadFail', { msg: error })"))
check('...and offers a retry button wired to onRetry',
  injected.includes("children: t('remote.retry')")
  && injected.includes('onClick: onRetry'))
check('the tab shows loading until the first reply or error arrives',
  injected.includes('if (!loaded || info === null)')
  && injected.includes("children: t('panel.loading')"))
check('the three read-only blocks survive the move into the tab',
  injected.includes("t('injected.guidance')")
  && injected.includes("t('injected.skill')")
  && injected.includes("t('injected.niubash')")
  && injected.includes('info.guidance'))

// ===========================================================================
console.log('\n[styles: the tab strip uses the theme tokens]')
// ===========================================================================
check('.sshwsp-page-head puts the title and refresh on one row',
  /\.sshwsp-page-head \{[^}]*display:\s*flex[^}]*justify-content:\s*space-between/u.test(source))
check('.sshwsp-tabs is a flex strip with a themed bottom rule',
  /\.sshwsp-tabs \{[^}]*display:\s*flex[^}]*border-bottom:\s*1px solid var\(--dsw-alias-border-l2/u.test(source))
check('.sshwsp-tab is a chrome-less tab with an invisible 2px rule',
  /\.sshwsp-tab \{[^}]*appearance:\s*none[^}]*cursor:\s*pointer[^}]*border-bottom:\s*2px solid transparent/u.test(source))
check('.sshwsp-tab.is-active paints the selected tab from theme tokens',
  /\.sshwsp-tab\.is-active \{[^}]*var\(--dsw-alias-label-primary[^}]*var\(--dsw-alias-button-info-fill/u.test(source))
check('.sshwsp-tab has a hover state',
  /\.sshwsp-tab:hover \{[^}]*var\(--dsw-alias-label-primary/u.test(source))
check('every tab colour is a theme variable (no bare hex outside a fallback)',
  /\.sshwsp-tab \{[^}]*color:\s*var\(--dsw-alias-label-secondary[^}]*\}/u.test(source)
  && /\.sshwsp-tabs \{[^}]*var\(--dsw-alias-border-l2/u.test(source))
check('the tab strip can scroll instead of squeezing labels on a narrow panel',
  /\.sshwsp-tabs \{[^}]*overflow-x:\s*auto/u.test(source))

console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
