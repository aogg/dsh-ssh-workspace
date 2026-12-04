/**
 * The 0.4.1 panel shape: three page tabs, workspace dialogs, the fallback group
 * for workspaces whose host is gone, and the inlined global prompt editor.
 *
 * The panel used to render everything on one page, including the "Mounted
 * workspaces" and "Detached workspaces" sections. 0.4.1 split the page into two
 * tabs (配置 / 自动注入内容 — Config / Auto-injected content) and moved both
 * workspace lists into a dialog opened from each host card's 浏览工作区
 * (Browse workspaces) button. Later review fixes added the third entry point
 * (a host that was deleted or renamed leaves workspaces nobody owns) and made
 * the dialog a shared, fully parameterised component. The global Agent prompt
 * editor then moved OUT of a dialog and into its own 全局配置 (Global config)
 * tab — the panel is now 配置 / 全局配置 / 自动注入内容 — and the config tab's
 * "Agent prompts" section (title + 「全局配置」 button + hint) is gone. Those
 * moves are where the risk lives:
 *
 *   1. the detached list MUST keep an entry point somewhere, or "enable" becomes
 *      unreachable once the page section is deleted — including for workspaces
 *      whose host card no longer exists (`ssh://<old alias>/…`);
 *   2. the injected content must be fetched LAZILY (on the first switch to that
 *      tab), or every panel open pays for a query the user may never look at —
 *      and a refresh failure must show a banner WITHOUT evicting content the
 *      user is already reading;
 *   3. the old keys, state and section heads must be GONE, not merely dropped
 *      from one render branch (a leftover `detached.title` in the dictionary is
 *      how a removed surface silently comes back — and so is a leftover
 *      `prompts.title`, the removed config-page section head);
 *   4. the dialogs must render OUTSIDE the tab panels, or closing the dialog by
 *      switching tabs (the panel unmounts) would take them down with it. The
 *      global editor is the deliberate exception: it is rendered INLINE inside
 *      the global tab panel (a `.sshwsp-form` + `.sshwsp-form-actions`, no
 *      backdrop / DialogHead / `.sshwsp-dialog`), while the workspace-level
 *      entry still opens the one dialog;
 *   5. the dialog's action props must be wired to the panel's REAL handlers —
 *      an empty `() => {}` stub would keep every structural assertion green
 *      while unmount / enable did nothing;
 *   6. the inline and the dialog rendering must share ONE body array and ONE
 *      save path, or the two entry points drift and the tab silently edits a
 *      different form than the dialog;
 *   7. the injected tab must show ONE block at a time — a left menu of real
 *      buttons (two groups, one item per win host) and a single pane on the
 *      right, never the old page-long stack of guidance + skill + hosts. The
 *      selection falls back to 工具公告 when a refresh drops the selected host,
 *      and the layout wraps by flex-wrap, not by a viewport media query.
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

/**
 * Brace-matched slice of `text`, starting at the first `{` at/after `from`.
 *
 * Used instead of `indexOf` to a guessed end marker: the panel's JSX nests
 * braces (every props object, every object literal), so "the next `}`" is
 * wrong everywhere and the matching brace is the only honest boundary.
 */
function bracesOf (text, from) {
  const start = text.indexOf('{', from)
  if (start < 0) throw new Error(`no "{" at/after offset ${from}`)
  let depth = 0
  for (let i = start; i < text.length; i += 1) {
    if (text[i] === '{') depth += 1
    else if (text[i] === '}') {
      depth -= 1
      if (depth === 0) return text.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces after offset ${from}`)
}

const panel = bodyOf('RemoteWorkspacePanel')
const hostCard = bodyOf('HostCard')
const dialog = bodyOf('HostWorkspacesDialog')
const injected = bodyOf('InjectedContent')
const promptEditor = bodyOf('AgentPromptsEditor')

// ===========================================================================
console.log('\n[i18n: one zh and one en row per key]')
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
  // 0.4.1: the global prompt editor got its own tab.
  'tabs.global',
  'hosts.workspaces',
  'hosts.workspacesHint',
  'workspaces.title',
  'workspaces.hint',
  'workspaces.none',
  'workspaces.mountNew',
  // 0.4.1 review fix: the host-less fallback group and its dialog's empty state.
  'orphans.title',
  'orphans.open',
  'orphans.hint',
  'orphans.none',
  // 0.4.1 review fix: the retry button's own busy label.
  'injected.retrying',
  // 0.4.1: the injected tab became a left menu + one pane, so its nav needs a
  // group label, two group titles, a short label for the guidance item and the
  // miss explanation.
  'injected.groupContent',
  'injected.groupNiubash',
  'injected.navGuidance',
  'injected.navLabel',
  'injected.missHint',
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

/** The two dictionary rows of one key, in source order (zh, then en). */
function localeRows (key) {
  const rows = []
  const pattern = new RegExp(`'${key.replace(/\./gu, '\\.')}': '([^']*)'`, 'gu')
  let match = pattern.exec(source)
  while (match !== null) {
    rows.push(match[1])
    match = pattern.exec(source)
  }
  return rows
}

{
  const titles = localeRows('orphans.title')
  check('orphans.title keeps the {n} count placeholder in BOTH locales',
    titles.length === 2 && titles.every(row => row.includes('{n}')),
    JSON.stringify(titles))
  const hints = localeRows('workspaces.title')
  check('workspaces.title reads "工作区 · {alias}" / "Workspaces · {alias}" (it lists detached rows too)',
    hints.length === 2 && hints.every(row => row.includes('{alias}')) && hints[0].startsWith('工作区 ·'),
    JSON.stringify(hints))
}

// ===========================================================================
console.log('\n[page tabs: config / global / injected, one panel at a time]')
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
check('it holds exactly three role=tab buttons',
  count(tabBar, "role: 'tab'") === 3,
  `role: 'tab' occurrences in tab bar=${count(tabBar, "role: 'tab'")}`)
// The ORDER is part of the contract: 配置 / 全局配置 / 自动注入内容.
const TAB_ORDER = ['config', 'global', 'injected']
const tabOffsets = TAB_ORDER.map(name => tabBar.indexOf(`'data-sshwsp-tab': '${name}'`))
check('the three tabs are config / global / injected, in that order',
  tabOffsets.every(at => at >= 0)
  && tabOffsets[0] < tabOffsets[1]
  && tabOffsets[1] < tabOffsets[2],
  `data-sshwsp-tab offsets=${JSON.stringify(tabOffsets)} (config, global, injected)`)
for (const name of TAB_ORDER) {
  check(`the ${name} tab is identified exactly once by data-sshwsp-tab="${name}"`,
    count(tabBar, `'data-sshwsp-tab': '${name}'`) === 1,
    `occurrences=${count(tabBar, `'data-sshwsp-tab': '${name}'`)} in tab bar`)
}
check('aria-selected is bound to the active tab on every tab',
  count(tabBar, "'aria-selected'") === 3
  && tabBar.includes("'aria-selected': tab === 'config'")
  && tabBar.includes("'aria-selected': tab === 'global'")
  && tabBar.includes("'aria-selected': tab === 'injected'"),
  `aria-selected=${count(tabBar, "'aria-selected'")}`)
check('the active tab is painted with the is-active class (any of the three can be it)',
  count(tabBar, 'is-active') === 3,
  `is-active occurrences=${count(tabBar, 'is-active')}`)
check('the tab labels go through t(): tabs.config, tabs.global and injected.title',
  tabBar.includes("children: t('tabs.config')")
  && tabBar.includes("children: t('tabs.global')")
  && tabBar.includes("children: t('injected.title')"),
  `tabs.config=${count(tabBar, "t('tabs.config')")} tabs.global=${count(tabBar, "t('tabs.global')")} injected.title=${count(tabBar, "t('injected.title')")}`)
check('clicking a tab sets the tab state',
  tabBar.includes("onClick: () => setTab('config')")
  && tabBar.includes("onClick: () => setTab('global')")
  && tabBar.includes("onClick: () => setTab('injected')"))
check('the panel opens on the config tab',
  panel.includes("const [tab, setTab] = React.useState('config')"),
  'expected React.useState(\'config\') for [tab, setTab]')

// The config tab keeps the page head's four original sections (hosts / port
// forwards / shells) plus the fallback group; the global editor has its own tab.
const CONFIG_PANEL_MARKER = "tab === 'config' && jsxs('div', { className: 'sshwsp-tab-panel'"
const GLOBAL_PANEL_MARKER = "tab === 'global' && jsx('div', { className: 'sshwsp-tab-panel'"
const INJECTED_PANEL_MARKER = "tab === 'injected' && jsx('div', { className: 'sshwsp-tab-panel'"
check('each tab body only renders on its own tab (one panel at a time)',
  panel.includes(CONFIG_PANEL_MARKER)
  && panel.includes(GLOBAL_PANEL_MARKER)
  && panel.includes(INJECTED_PANEL_MARKER)
  && count(panel, "className: 'sshwsp-tab-panel'") === 3,
  `config=${count(panel, CONFIG_PANEL_MARKER)} global=${count(panel, GLOBAL_PANEL_MARKER)} injected=${count(panel, INJECTED_PANEL_MARKER)} tab-panel occurrences=${count(panel, "className: 'sshwsp-tab-panel'")}`)
check('the three tab panels are rendered in tab order (config → global → injected)',
  panel.indexOf(CONFIG_PANEL_MARKER) < panel.indexOf(GLOBAL_PANEL_MARKER)
  && panel.indexOf(GLOBAL_PANEL_MARKER) < panel.indexOf(INJECTED_PANEL_MARKER),
  `configAt=${panel.indexOf(CONFIG_PANEL_MARKER)} globalAt=${panel.indexOf(GLOBAL_PANEL_MARKER)} injectedAt=${panel.indexOf(INJECTED_PANEL_MARKER)}`)
check('the page head (title + refresh) is shared above the tabs',
  panel.includes("jsxs('div', { className: 'sshwsp-page-head', children: [")
  && count(panel, "className: 'sshwsp-page-head'") === 1,
  `page-head occurrences=${count(panel, "className: 'sshwsp-page-head'")}`)

const configStart = panel.indexOf(CONFIG_PANEL_MARKER)
const configEnd = panel.indexOf('// ---- /配置标签页', configStart)
const configPanel = configStart >= 0 && configEnd > configStart
  ? panel.slice(configStart, configEnd)
  : ''
check('the config tab keeps hosts / port forwards / shells',
  configPanel !== ''
  && configPanel.includes("t('hosts.title')")
  && configPanel.includes("t('forwards.title')")
  && configPanel.includes("t('shells.title')"),
  `configPanel.length=${configPanel.length} hosts=${count(configPanel, "t('hosts.title')")} forwards=${count(configPanel, "t('forwards.title')")} shells=${count(configPanel, "t('shells.title')")}`)
// The removed section: its title, the 「全局配置」 button and the hint under it
// all lived ONLY here, so any of them surviving inside the config panel means
// the old surface was left behind (or resurrected).
check('the config tab no longer carries an Agent-prompts section',
  configPanel !== ''
  && !configPanel.includes("t('prompts.title')")
  && !configPanel.includes("t('prompts.globalConfig')")
  && !configPanel.includes("t('prompts.hint')"),
  `prompts.title=${count(configPanel, "t('prompts.title')")} prompts.globalConfig=${count(configPanel, "t('prompts.globalConfig')")} prompts.hint=${count(configPanel, "t('prompts.hint')")}`)
check('the host-less fallback group lives INSIDE the config tab',
  configPanel.includes("t('orphans.title'") && configPanel.includes("t('orphans.hint')"),
  `orphans.title=${count(configPanel, "t('orphans.title'")} orphans.hint=${count(configPanel, "t('orphans.hint')")}`)
{
  const hostsHeadAt = configPanel.indexOf("t('hosts.title')")
  const orphanHeadAt = configPanel.indexOf("t('orphans.title'")
  const forwardsHeadAt = configPanel.indexOf("t('forwards.title')")
  check('the fallback group sits between the host list and the port-forward section',
    hostsHeadAt >= 0 && orphanHeadAt > hostsHeadAt && forwardsHeadAt > orphanHeadAt,
    `hostsAt=${hostsHeadAt} orphansAt=${orphanHeadAt} forwardsAt=${forwardsHeadAt}`)
}

// ===========================================================================
console.log('\n[the global tab: the global prompt editor, rendered inline]')
// ===========================================================================
const globalStart = panel.indexOf(GLOBAL_PANEL_MARKER)
const globalEnd = panel.indexOf(INJECTED_PANEL_MARKER, globalStart)
const globalPanel = globalStart >= 0 && globalEnd > globalStart
  ? panel.slice(globalStart, globalEnd)
  : ''
check('the global tab renders a tab panel of its own, between config and injected',
  globalPanel !== '' && globalPanel.includes('jsx(AgentPromptsEditor, {'),
  `globalStart=${globalStart} globalEnd=${globalEnd} length=${globalPanel.length}`)
check('it embeds the global-scope editor with inline: true',
  globalPanel.includes("scope: 'global',")
  && globalPanel.includes('inline: true,')
  && globalPanel.includes('jsx(AgentPromptsEditor, {'),
  `scope=${count(globalPanel, "scope: 'global',")} inline=${count(globalPanel, 'inline: true,')} editor=${count(globalPanel, 'jsx(AgentPromptsEditor, {')}`)
check('a successful save from the tab raises the panel toast (the tab does not close)',
  globalPanel.includes("onSaved: (message) => setToast({ kind: 'ok', text: message })"),
  `onSaved=${count(globalPanel, 'onSaved:')} toast=${count(globalPanel, "setToast({ kind: 'ok'")}`)
check('the inline editor is handed no onClose (there is no dialog to dismiss)',
  !globalPanel.includes('onClose:'),
  `onClose in the global panel=${count(globalPanel, 'onClose:')}`)
check('the global editor is built with t() from the panel, not a second dictionary',
  /jsx\(AgentPromptsEditor, \{\s*\n\s*scope: 'global',\s*\n\s*inline: true,\s*\n\s*t,/.test(panel),
  'expected scope / inline / t props in that order')

/** `{ start, end }` of the brace-matched block that starts after `from`. */
function blockRange (text, from) {
  if (from < 0) return { start: -1, end: -1, body: '' }
  const open = text.indexOf('{', from)
  if (open < 0) return { start: -1, end: -1, body: '' }
  const body = bracesOf(text, from)
  return { start: open, end: open + body.length - 1, body }
}

/**
 * The brace-matched extent of a tab panel: every render call nested inside it
 * falls inside this range. Used to prove the dialogs are NOT nested there.
 */
const configRange = blockRange(panel, configStart)
const globalRange = blockRange(panel, globalStart)
const injectedPanelAt = panel.indexOf(INJECTED_PANEL_MARKER)
const injectedRange = blockRange(panel, injectedPanelAt)
check('the ranges are three distinct, non-overlapping tab panels',
  configRange.start >= 0 && globalRange.start > configRange.end
  && injectedRange.start > globalRange.end,
  `config=[${configRange.start}, ${configRange.end}] global=[${globalRange.start}, ${globalRange.end}] injected=[${injectedRange.start}, ${injectedRange.end}]`)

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
// The 全局配置 tab replaced the config-page section, so those three keys are gone
// from BOTH dictionaries — a leftover row is how a deleted surface comes back.
for (const key of ['prompts.title', 'prompts.globalConfig', 'prompts.globalTitle']) {
  const dictRows = count(source, `'${key}':`)
  const callSites = count(source, `t('${key}')`)
  check(`${key} is deleted from both dictionaries and unreferenced`,
    dictRows === 0 && callSites === 0,
    `${key}: dictRows=${dictRows} callSites=${callSites}`)
}
check('prompts.hint survives (the shared editor body still explains the three levels)',
  count(source, "'prompts.hint':") === 2
  && source.includes("jsx('div', { className: 'sshwsp-hint', children: t('prompts.hint') })"),
  `prompts.hint dict rows=${count(source, "'prompts.hint':")} call sites=${count(source, "t('prompts.hint')")}`)
check('the workspace-level dialog entry (prompts.workspaceTitle) survives the move',
  count(source, "'prompts.workspaceTitle':") === 2
  && source.includes("t('prompts.workspaceConfig')"),
  `workspaceTitle dict rows=${count(source, "'prompts.workspaceTitle':")} workspaceConfig=${count(source, "t('prompts.workspaceConfig')")}`)
check('the removed section heads cannot come back as an h3 on the page',
  !source.includes("jsx('h3', { children: t('mounted.title') })")
  && !source.includes("jsx('h3', { children: t('detached.title') })"))
check('the config tab no longer lists status.mounted / status.disabled directly',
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
  /function HostCard \(\{ host, t, conn, onTest, onBrowse, onBrowseWorkspaces, onPrompt, onEdit,/u.test(hostCard),
  'expected `onBrowse, onBrowseWorkspaces, onPrompt, onEdit` in the HostCard signature')
check('the 浏览工作区 button sits AFTER the 浏览目录 button',
  hostCard.indexOf("key: 'browse'") >= 0
  && hostCard.indexOf("key: 'workspaces'") > hostCard.indexOf("key: 'browse'"),
  `browseAt=${hostCard.indexOf("key: 'browse'")} workspacesAt=${hostCard.indexOf("key: 'workspaces'")}`)
check('the button opens the host workspace dialog with the host alias',
  hostCard.includes('onClick: () => onBrowseWorkspaces(host.alias)'))
check('its label and hint go through t()',
  hostCard.includes("children: t('hosts.workspaces')")
  && hostCard.includes("title: t('hosts.workspacesHint')"))

// 0.4.1: the everyday button row gained the host-level agent-prompt entry.
// Order matters (浏览工作区 → Agent 提示词 → Niubash/编辑) and the button must
// NOT be hidden behind `editable`: the prompt level is stored per alias in this
// machine's dsh-ssh.json, so a read-only ~/.ssh/config host gets it too.
check('the Agent 提示词 button sits AFTER 浏览工作区 and BEFORE 编辑',
  hostCard.indexOf("key: 'prompts'") > hostCard.indexOf("key: 'workspaces'")
  && hostCard.indexOf("key: 'prompts'") < hostCard.indexOf("key: 'edit'"),
  `promptsAt=${hostCard.indexOf("key: 'prompts'")} workspacesAt=${hostCard.indexOf("key: 'workspaces'")} editAt=${hostCard.indexOf("key: 'edit'")}`)
check('...and stays outside the danger group',
  hostCard.indexOf("key: 'prompts'") < hostCard.indexOf("className: 'sshwsp-host-danger'"),
  `promptsAt=${hostCard.indexOf("key: 'prompts'")} dangerAt=${hostCard.indexOf("className: 'sshwsp-host-danger'")}`)
check('...it is NOT gated on `editable` (read-only ~/.ssh/config hosts get it too)',
  /jsx\('button', \{\s*\n\s*key: 'prompts',/u.test(hostCard)
  && !/editable && jsx\('button', \{\s*\n\s*key: 'prompts',/u.test(hostCard))
check('...its label and hint go through t()',
  hostCard.includes("children: t('hosts.prompts')")
  && hostCard.includes("title: t('hosts.promptsHint')")
  && hostCard.includes('onClick: () => onPrompt(host.alias)'))

// The panel owns three entry points into one dialog: one host's list, the
// host-less fallback, and (from inside the dialog) the directory browser.
{
  const wireAt = panel.indexOf('onBrowseWorkspaces: (alias) => {')
  const wire = wireAt >= 0 ? bracesOf(panel, wireAt + 'onBrowseWorkspaces: (alias) => '.length) : ''
  check('the panel wires 浏览工作区 to a handler that arms the workspace-dialog state',
    wire !== '' && wire.includes('setWorkspaceBrowserAlias(alias)'),
    `handlerAt=${wireAt} body=${wire.replace(/\s+/gu, ' ').slice(0, 160)}`)
  check('...after clearing the host-less dialog and any armed unmount confirm',
    wire.includes('resetUnmountArm()')
    && wire.includes('setOrphanDialog(false)')
    && wire.indexOf('resetUnmountArm()') < wire.indexOf('setWorkspaceBrowserAlias(alias)'),
    wire.replace(/\s+/gu, ' '))
  check('the panel keeps both dialog-source states (a host alias / the fallback flag)',
    panel.includes('const [workspaceBrowserAlias, setWorkspaceBrowserAlias] = React.useState(null)')
    && panel.includes('const [orphanDialog, setOrphanDialog] = React.useState(false)'))
}

// 0.4.1: the host card's prompt button reuses the ONE AgentPromptsEditor dialog
// (scope = host) instead of growing a second backdrop — the bundle's backdrop
// count stays at ten (backdrop-dismiss-smoke pins that).
check('the panel wires onPrompt to the shared editor with scope=host',
  panel.includes('onPrompt: (alias) => setPromptEditor({ scope: \'host\', alias }),'),
  `onPrompt wire=${count(panel, 'onPrompt: (alias) =>')}`)
check('the prompt editor takes the host alias from the caller when scope is host',
  panel.includes("alias: promptEditor.scope === 'host'")
  && panel.includes('? promptEditor.alias')
  && panel.includes("promptEditor.workspacePath.replace(/^ssh:\\/\\/([^/]+)\\//u, '$1')"),
  'a host scope carries its own alias; a workspace scope keeps deriving it')

// ===========================================================================
console.log('\n[the host-less fallback group: hosts get deleted, workspaces stay]')
// ===========================================================================
// A deleted or renamed host leaves `ssh://<old alias>/…` records in /status that
// no host card owns. Without this group they lose their only unmount / enable
// entry point, so the filter, the count and the open button are pinned here.
check('the orphan filter is built from the live host alias set',
  panel.includes('const hostAliasSet = new Set(hosts.map((host) => host.alias))'),
  'expected hostAliasSet built from hosts[].alias')
{
  const helperAt = panel.indexOf('const isOrphanPath = (path) =>')
  const helper = helperAt >= 0 ? bracesOf(panel, helperAt) : ''
  check('a path is host-less only when it parses AND its alias is not a live host',
    helper !== ''
    && helper.includes('aliasOfWorkspacePath(path)')
    && helper.includes('alias !== undefined')
    && helper.includes('!hostAliasSet.has(alias)'),
    `helper=${helper.replace(/\s+/gu, ' ')}`)
  check('an unparseable path never lands in the fallback group',
    helper.indexOf('alias !== undefined') < helper.indexOf('!hostAliasSet.has(alias)'),
    `guardAt=${helper.indexOf('alias !== undefined')} hasAt=${helper.indexOf('!hostAliasSet.has(alias)')}`)
}
check('mounted and disabled lists both go through that filter',
  panel.includes('const orphanMounted = (status.mounted ?? []).filter(isOrphanPath)')
  && panel.includes('const orphanDisabled = (status.disabled ?? []).filter(isOrphanPath)'))
check('the group renders only when something is actually orphaned',
  configPanel.includes('orphanCount > 0 && jsxs(\'div\', { children: ['),
  `orphanCount gate=${count(configPanel, 'orphanCount > 0 &&')}`)
check('the count is the sum of both orphaned lists',
  panel.includes('const orphanCount = orphanMounted.length + orphanDisabled.length'),
  `expected orphanCount = orphanMounted.length + orphanDisabled.length`)
check('the section head names the count through orphans.title with {n}',
  configPanel.includes("jsx('h3', { children: t('orphans.title', { n: orphanCount }) }),"),
  `orphans.title calls in the config tab=${count(configPanel, "t('orphans.title'")}`)
check('the group explains itself with orphans.hint (prose, not a title attribute)',
  configPanel.includes("jsx('div', { className: 'sshwsp-hint', children: t('orphans.hint') }),"))
{
  const openLabelAt = configPanel.indexOf("children: t('orphans.open')")
  const openAt = openLabelAt < 0 ? -1 : configPanel.lastIndexOf('onClick:', openLabelAt)
  const openHandler = openAt >= 0 && openAt < openLabelAt ? configPanel.slice(openAt, openLabelAt) : ''
  check('the 查看 / 卸载 button opens the shared dialog in fallback mode',
    openHandler !== ''
    && openHandler.includes('setOrphanDialog(true)')
    && openHandler.includes('setWorkspaceBrowserAlias(null)'),
    `openHandler=${openHandler.replace(/\s+/gu, ' ').slice(0, 200)}`)
  check('opening it resets the armed confirm BEFORE it opens (no carried-over danger state)',
    openHandler !== ''
    && openHandler.includes('resetUnmountArm()')
    && openHandler.indexOf('resetUnmountArm()') < openHandler.indexOf('setOrphanDialog(true)'),
    `resetAt=${openHandler.indexOf('resetUnmountArm()')} openAt=${openHandler.indexOf('setOrphanDialog(true)')}`)
}

// ===========================================================================
console.log('\n[HostWorkspacesDialog: one component, everything sourced from the caller]')
// ===========================================================================
// The dialog serves two sources now (one host / no host), so its title, empty
// text, OS mark and footer button are all props: nothing about a host may be
// hard-coded inside it, and `mountNew: null` must remove the footer button.
const dialogSignatureMatch = /function HostWorkspacesDialog \(\{([\s\S]{0,400}?)\}\) \{/u.exec(dialog)
const dialogSignature = dialogSignatureMatch === null ? '' : dialogSignatureMatch[1]
check('the dialog takes its title / empty text / optional mount button as props',
  /\{\s*t, title, emptyText, os, mounted, disabled,/u.test(dialog)
  && /\{[\s\S]{0,400}?openPrompt, mountNew, onClose \}\)/u.test(dialog),
  `signature=${dialogSignature.replace(/\s+/gu, ' ').slice(0, 220)}`)
check('the signature no longer takes an alias (the title arrives rendered)',
  dialogSignature !== '' && !dialogSignature.includes('alias'),
  `signature=${dialogSignature.replace(/\s+/gu, ' ').slice(0, 220)}`)
check('the dialog renders the caller\'s title through DialogHead',
  /jsx\(DialogHead, \{\s*\n\s*title,/u.test(dialog)
  && !dialog.includes("t('workspaces.title'"),
  `titleProp=${count(dialog, '\n            title,')} hardcodedTitle=${count(dialog, "t('workspaces.title'")}`)
check('the empty state renders the caller\'s emptyText',
  dialog.includes("className: 'sshwsp-empty', children: emptyText")
  && !dialog.includes("t('workspaces.none')"),
  `emptyText=${count(dialog, 'children: emptyText')} hardcodedNone=${count(dialog, "t('workspaces.none')")}`)
check('the shared unmount prose (workspaces.hint) still lives in the dialog',
  dialog.includes("children: t('workspaces.hint')"))
check('it is a dismissible, labelled dialog',
  dialog.includes("className: 'sshwsp-backdrop'")
  && dialog.includes("role: 'dialog'")
  && dialog.includes("'aria-modal': 'true'")
  && dialog.includes("'aria-labelledby': headingId")
  && dialog.includes('...backdropDismiss(onClose)'))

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
console.log('\n[HostWorkspacesDialog: empty state, conditional footer]')
// ===========================================================================
check('an empty list shows the caller\'s empty text as prose (not a placeholder)',
  dialog.includes('const empty = mounted.length + disabled.length === 0')
  && dialog.includes("className: 'sshwsp-empty', children: emptyText"),
  `emptyGate=${count(dialog, 'mounted.length + disabled.length === 0')} emptyText=${count(dialog, 'children: emptyText')}`)
check('the footer leads with 挂载新目录… on the left',
  dialog.includes("style: { marginRight: 'auto' }")
  && dialog.includes('onClick: mountNew')
  && dialog.includes("children: t('workspaces.mountNew')"))
check('mountNew === null hides the footer\'s 挂载新目录… button entirely',
  /mountNew !== null && jsx\('button', \{/u.test(dialog)
  && count(dialog, 'mountNew !== null') === 1,
  `gate=${count(dialog, 'mountNew !== null')}`)

// ===========================================================================
console.log('\n[the panel wires both dialog sources]')
// ===========================================================================
check('the dialog renders while either a host alias or the fallback flag is set',
  panel.includes('(activeWorkspaceHost !== null || orphanDialog) && jsx(HostWorkspacesDialog, {'),
  'expected `(activeWorkspaceHost !== null || orphanDialog) && jsx(HostWorkspacesDialog, {`')
check('the active host is snapshotted once, so callbacks never read emptied state',
  panel.includes('const activeWorkspaceHost = workspaceBrowserAlias'),
  'expected `const activeWorkspaceHost = workspaceBrowserAlias`')
check('the title / empty text / OS mark switch on the dialog source',
  /title: activeWorkspaceHost !== null\s*\n\s*\? t\('workspaces\.title', \{ alias: activeWorkspaceHost \}\)\s*\n\s*: t\('orphans\.title', \{ n: orphanCount \}\),/u.test(panel)
  && panel.includes("emptyText: activeWorkspaceHost !== null ? t('workspaces.none') : t('orphans.none'),")
  && panel.includes('os: activeWorkspaceHost !== null ? hostOsByAlias.get(activeWorkspaceHost) : undefined,'),
  `workspaces.title call sites=${count(panel, "t('workspaces.title'")} orphans.none=${count(panel, "t('orphans.none')")}`)
check('only this host\'s workspaces are listed (alias parsed off ssh:// paths)',
  count(panel, 'aliasOfWorkspacePath(path) === activeWorkspaceHost') === 2,
  `filtered lists=${count(panel, 'aliasOfWorkspacePath(path) === activeWorkspaceHost')}`)
check('the fallback source lists the pre-filtered orphan lists directly',
  /: orphanMounted,/u.test(panel) && /: orphanDisabled,/u.test(panel)
  && count(panel, '(status.mounted ?? []).filter((path) => aliasOfWorkspacePath(path) === activeWorkspaceHost)') === 1
  && count(panel, '(status.disabled ?? []).filter((path) => aliasOfWorkspacePath(path) === activeWorkspaceHost)') === 1,
  `orphanMounted=${count(panel, ': orphanMounted,')} orphanDisabled=${count(panel, ': orphanDisabled,')}`)

const mountWireStart = panel.indexOf('mountNew: activeWorkspaceHost !== null')
const mountWireEnd = panel.indexOf('onClose: closeWorkspaceDialog,', mountWireStart)
const mountWire = mountWireStart >= 0 && mountWireEnd > mountWireStart
  ? panel.slice(mountWireStart, mountWireEnd)
  : ''
check('挂载新目录… closes this dialog and hands the snapshot alias to the browser',
  mountWire !== ''
  && mountWire.includes('const alias = activeWorkspaceHost')
  && mountWire.includes('closeWorkspaceDialog()')
  && mountWire.includes('setBrowserAlias(alias)'),
  `mountWire.length=${mountWire.length}`)
check('the fallback source passes mountNew: null (no host to hand over)',
  mountWire !== '' && /\n\s*: null,/u.test(mountWire),
  `mountWire=${mountWire.replace(/\s+/gu, ' ').slice(-120)}`)
check('the workspace-level prompt editor is opened with scope=workspace',
  panel.includes("openPrompt: (workspacePath) => setPromptEditor({ scope: 'workspace', workspacePath })"))

// ===========================================================================
console.log('\n[closing / reopening the dialog resets the armed confirm]')
// ===========================================================================
// Arming "确认卸载" is a danger state: it must not survive a close, and it must
// not be there the next time the dialog opens (from either source).
check('resetUnmountArm() is one helper that clears the row AND the mode',
  panel.includes("const resetUnmountArm = () => { setUnmountConfirm(null); setUnmountMode('detach') }"),
  `definitions=${count(panel, 'const resetUnmountArm =')}`)
{
  const closeAt = panel.indexOf('const closeWorkspaceDialog = () =>')
  const closeBody = closeAt >= 0 ? bracesOf(panel, closeAt) : ''
  check('closeWorkspaceDialog() clears BOTH sources and the armed confirm',
    closeBody !== ''
    && closeBody.includes('setWorkspaceBrowserAlias(null)')
    && closeBody.includes('setOrphanDialog(false)')
    && closeBody.includes('resetUnmountArm()'),
    `closeBody=${closeBody.replace(/\s+/gu, ' ')}`)
  check('every close path runs that helper, not a bare state clear',
    panel.includes('onClose: closeWorkspaceDialog,')
    && count(panel, 'onClose: () => setWorkspaceBrowserAlias(null)') === 0,
    `helperClose=${count(panel, 'onClose: closeWorkspaceDialog,')} bareClose=${count(panel, 'onClose: () => setWorkspaceBrowserAlias(null)')}`)
  check('cancel reuses the same reset helper (one definition of "unarm")',
    panel.includes('cancelUnmount: resetUnmountArm,')
    && count(source, "setUnmountConfirm(null); setUnmountMode('detach')") === 1,
    `cancelWire=${count(panel, 'cancelUnmount: resetUnmountArm,')} inlineResets=${count(source, "setUnmountConfirm(null); setUnmountMode('detach')")}`)
}
check('arming a row still sets both the row and the safe default mode',
  panel.includes("armUnmount: (path) => { setUnmountConfirm(path); setUnmountMode('detach') }"),
  `armWire=${count(panel, "armUnmount: (path) => { setUnmountConfirm(path); setUnmountMode('detach') }")}`)

// ===========================================================================
console.log('\n[the dialogs render OUTSIDE every tab panel]')
// ===========================================================================
// A tab panel unmounts when you switch tabs. A DIALOG rendered inside one would
// be torn down by that switch, so every dialog is a sibling of the tab panels at
// the root of the panel's tree. The AgentPromptsEditor is the one component with
// two render sites: the inline one belongs INSIDE the global panel, the dialog
// one (the workspace-level 「提示词」 entry) is checked as a dialog below.
for (const [label, marker] of [
  ['HostWorkspacesDialog', 'jsx(HostWorkspacesDialog, {'],
  ['DirectoryBrowser', 'jsx(DirectoryBrowser, {'],
  ['NiubashDialog', 'jsx(NiubashDialog, {'],
]) {
  const at = panel.indexOf(marker)
  check(`${label} renders outside the config tab panel (a tab switch cannot unmount it)`,
    at >= 0 && configRange.start >= 0 && (at < configRange.start || at > configRange.end),
    `renderAt=${at} configPanel=[${configRange.start}, ${configRange.end}]`)
  check(`${label} renders outside the global tab panel`,
    at >= 0 && globalRange.start >= 0 && (at < globalRange.start || at > globalRange.end),
    `renderAt=${at} globalPanel=[${globalRange.start}, ${globalRange.end}]`)
  check(`${label} renders outside the injected tab panel too`,
    at >= 0 && injectedRange.start >= 0 && (at < injectedRange.start || at > injectedRange.end),
    `renderAt=${at} injectedPanel=[${injectedRange.start}, ${injectedRange.end}]`)
}
{
  const inlineEditorAt = panel.indexOf('jsx(AgentPromptsEditor, {')
  const dialogEditorAt = panel.lastIndexOf('jsx(AgentPromptsEditor, {')
  check('AgentPromptsEditor has exactly two render sites (inline tab + dialog)',
    count(panel, 'jsx(AgentPromptsEditor, {') === 2
    && inlineEditorAt >= 0 && dialogEditorAt > inlineEditorAt,
    `render sites=${count(panel, 'jsx(AgentPromptsEditor, {')} inlineAt=${inlineEditorAt} dialogAt=${dialogEditorAt}`)
  check('the inline editor renders INSIDE the global tab panel (that is its home)',
    inlineEditorAt >= 0 && inlineEditorAt > globalRange.start && inlineEditorAt < globalRange.end,
    `inlineEditorAt=${inlineEditorAt} globalPanel=[${globalRange.start}, ${globalRange.end}]`)
  check('the workspace-level prompt DIALOG renders outside all three tab panels',
    dialogEditorAt >= 0
    && (dialogEditorAt > configRange.end && dialogEditorAt > globalRange.end && dialogEditorAt > injectedRange.end),
    `dialogAt=${dialogEditorAt} panels=[${configRange.start}-${configRange.end}, ${globalRange.start}-${globalRange.end}, ${injectedRange.start}-${injectedRange.end}]`)
  const dialogEditor = panel.slice(dialogEditorAt)
  check('the dialog site passes the panel\'s promptEditor state and no inline flag',
    /jsx\(AgentPromptsEditor, \{\s*\n\s*scope: promptEditor\.scope,/u.test(dialogEditor)
    && !dialogEditor.slice(0, 400).includes('inline:'),
    `dialogEditor=${dialogEditor.slice(0, 120).replace(/\s+/gu, ' ')}`)
}
check('the config tab panel really does span JSX with nested braces (the range is meaningful)',
  configRange.body.trim().startsWith('{') && configRange.body.trim().endsWith('}')
  && configRange.body.includes("t('shells.title')")
  && configRange.body.length > 1000
  && !configRange.body.includes('HostWorkspacesDialog'),
  `configRange.body.length=${configRange.body.length}`)
check('the global tab panel really does span the inline form (the range is meaningful)',
  globalRange.body.trim().startsWith('{') && globalRange.body.trim().endsWith('}')
  && globalRange.body.includes("inline: true")
  && globalRange.body.includes('AgentPromptsEditor')
  && !globalRange.body.includes('HostWorkspacesDialog')
  && !globalRange.body.includes("t('hosts.title')"),
  `globalRange.body.length=${globalRange.body.length} inline=${count(globalRange.body, 'inline: true')}`)
check('the injected tab panel really does span InjectedContent (the range is meaningful)',
  injectedRange.body.includes('jsx(InjectedContent, {')
  && !injectedRange.body.includes('AgentPromptsEditor'),
  `injectedRange.body.length=${injectedRange.body.length}`)

// ===========================================================================
console.log('\n[AgentPromptsEditor: ONE body, two renderings (inline tab / dialog)]')
// ===========================================================================
check('the editor takes an inline flag that defaults to false (dialog behaviour unchanged)',
  /function AgentPromptsEditor \(\{ scope, alias, workspacePath, t, onClose, onSaved, inline = false \}\)/u.test(promptEditor),
  `signature=${(promptEditor.match(/function AgentPromptsEditor \([^)]*\)/u) ?? [''])[0]}`)
check('the same field list is built ONCE and reused by both renderings',
  promptEditor.includes('const body = [')
  && count(promptEditor, '...body,') === 1
  && promptEditor.includes('children: body })'),
  `body=${count(promptEditor, 'const body = [')} spread=${count(promptEditor, '...body,')} dialogUse=${count(promptEditor, 'children: body })')}`)
{
  const inlineAt = promptEditor.indexOf('if (inline) {')
  const inlineBranch = inlineAt >= 0 ? bracesOf(promptEditor, inlineAt + 'if (inline) '.length) : ''
  const backdropAt = promptEditor.indexOf("className: 'sshwsp-backdrop'")
  check('an inline branch exists, and the dialog return comes AFTER it',
    inlineBranch !== '' && backdropAt > inlineAt,
    `inlineAt=${inlineAt} branchLength=${inlineBranch.length} backdropAt=${backdropAt}`)
  check('the inline branch draws the shared body inside a plain .sshwsp-form',
    inlineBranch.includes("jsxs('div', { className: 'sshwsp-form', children: [")
    && inlineBranch.includes('...body,'),
    `form=${count(inlineBranch, "className: 'sshwsp-form'")} bodySpread=${count(inlineBranch, '...body,')}`)
  check('its save button sits in .sshwsp-form-actions and goes through save()',
    inlineBranch.includes("jsxs('div', { className: 'sshwsp-form-actions', children: [")
    && inlineBranch.includes('onClick: save,')
    && inlineBranch.includes('disabled: saving || loading,'),
    `actions=${count(inlineBranch, 'sshwsp-form-actions')} saveCallback=${count(inlineBranch, 'onClick: save,')} disabled=${count(inlineBranch, 'disabled: saving || loading,')}`)
  check('its button label is the same prompts.save / prompts.saving pair as the footer',
    inlineBranch.includes("children: saving ? t('prompts.saving') : t('prompts.save')"))
  check('the inline rendering has NO dialog chrome (no backdrop / head / footer / dismiss)',
    !inlineBranch.includes('backdropDismiss')
    && !inlineBranch.includes('DialogHead')
    && !inlineBranch.includes('sshwsp-dialog')
    && !inlineBranch.includes('dialog-footer')
    && !inlineBranch.includes('onClose')
    && !inlineBranch.includes('dismissBackdrop'),
    `backdropDismiss=${count(inlineBranch, 'backdropDismiss')} DialogHead=${count(inlineBranch, 'DialogHead')} sshwsp-dialog=${count(inlineBranch, 'sshwsp-dialog')} onClose=${count(inlineBranch, 'onClose')}`)
  const hookAt = promptEditor.indexOf('const headingId = useDialogId()')
  const configHookAt = promptEditor.indexOf('useAgentPromptConfig((data) => {')
  const saveAt = promptEditor.indexOf('const save = async () =>')
  const bodyAt = promptEditor.indexOf('const body = [')
  check('every hook and the load / save callbacks are declared ABOVE the branch (no conditional hooks)',
    hookAt >= 0 && hookAt < inlineAt
    && configHookAt >= 0 && configHookAt < inlineAt
    && saveAt >= 0 && saveAt < inlineAt
    && bodyAt >= 0 && bodyAt < inlineAt,
    `headingIdAt=${hookAt} configHookAt=${configHookAt} saveAt=${saveAt} bodyAt=${bodyAt} inlineAt=${inlineAt}`)
}
check('the dialog rendering is unchanged (backdrop + DialogHead + dialog + footer cancel/save)',
  promptEditor.includes("className: 'sshwsp-backdrop'")
  && promptEditor.includes("role: 'dialog'")
  && promptEditor.includes("'aria-modal': 'true'")
  && promptEditor.includes("'aria-labelledby': headingId")
  && promptEditor.includes('...backdropDismiss(dismissBackdrop)')
  && promptEditor.includes('jsx(DialogHead, {')
  && promptEditor.includes("className: 'sshwsp-dialog'")
  && promptEditor.includes("className: 'sshwsp-dialog-footer'")
  && promptEditor.includes("onClick: onClose, disabled: saving, children: t('editor.cancel')")
  && promptEditor.includes('children: body })'),
  `backdrop=${count(promptEditor, "className: 'sshwsp-backdrop'")} head=${count(promptEditor, 'jsx(DialogHead, {')} footer=${count(promptEditor, "className: 'sshwsp-dialog-footer'")}`)
check('a save in flight cannot be dismissed (the dialog guards its own close)',
  promptEditor.includes('const dismissBackdrop = () => { if (!saving && !loading) onClose() }'))
check('the dialog title falls back to the 全局配置 tab name for a stray global scope',
  promptEditor.includes('title: scope === \'global\'')
  && promptEditor.includes("? t('tabs.global')"))
check('...and names the host for a scope=host dialog (prompts.hostTitle with {alias})',
  promptEditor.includes(": scope === 'host'")
  && promptEditor.includes("? t('prompts.hostTitle', { alias: alias ?? '' })")
  && promptEditor.includes(": t('prompts.workspaceTitle'),"),
  'host scope carries its alias into the title; workspace scope keeps its own title')
check('a save reports through onSaved — the inline tab\'s toast path',
  promptEditor.includes("onSaved?.(t('prompts.saveOk'))"))
check('the inline branch added no backdrop: the bundle still has exactly ten dialogs',
  count(source, '...backdropDismiss(') === 10
  && count(source, "className: 'sshwsp-backdrop'") === 10,
  `backdropDismiss calls=${count(source, '...backdropDismiss(')} backdrops=${count(source, "className: 'sshwsp-backdrop'")}`)
check('.sshwsp-form-actions right-aligns the inline save button with a gap',
  /\.sshwsp-form-actions \{[^}]*display:\s*flex[^}]*justify-content:\s*flex-end[^}]*gap:\s*8px/u.test(source),
  `form-actions rules=${count(source, '.sshwsp-form-actions {')}`)

// ===========================================================================
console.log('\n[the dialog action props reach the panel\'s real handlers]')
// ===========================================================================
// A stub (`() => {}`) keeps every structural assertion green while unmount and
// enable do nothing: pin the props to the named handlers AND the handlers to
// their endpoints.
check('unmount / enable are the named handlers, not inline stubs',
  panel.includes('unmount: handleUnmount,')
  && panel.includes('enable: handleEnable,'),
  `unmountWire=${count(panel, 'unmount: handleUnmount,')} enableWire=${count(panel, 'enable: handleEnable,')}`)
check('handleUnmount posts to the unmount API with the chosen mode',
  panel.includes('const handleUnmount = async (workspacePath, mode) => {')
  && panel.includes('const result = await fetchJson(API.unmount, {')
  && panel.includes('body: JSON.stringify({ workspacePath, mode: effectiveMode }),'),
  `handleUnmount defs=${count(panel, 'const handleUnmount = async')} unmountApi=${count(panel, 'fetchJson(API.unmount,')}`)
check('handleEnable posts to the enable API and re-reads the status',
  panel.includes('const handleEnable = async (workspacePath) => {')
  && panel.includes('const result = await fetchJson(API.enable, {')
  && panel.includes('body: JSON.stringify({ workspacePath, unarchiveSessions: true }),'),
  `handleEnable defs=${count(panel, 'const handleEnable = async')} enableApi=${count(panel, 'fetchJson(API.enable,')}`)
check('busy flags are handed over so a row cannot be double-clicked',
  panel.includes('unmountBusy,') && panel.includes('enableBusy,')
  && dialog.includes('const busy = unmountBusy === wsPath')
  && dialog.includes('const busy = enableBusy === wsPath'),
  `unmountBusy rows=${count(dialog, 'const busy = unmountBusy === wsPath')} enableBusy rows=${count(dialog, 'const busy = enableBusy === wsPath')}`)

// ===========================================================================
console.log('\n[aliasOfWorkspacePath: only `/` ends an alias, so `@` survives]')
// ===========================================================================
// Review fix: `[^/@\s]+` truncated `ssh://user@host/x` to `user`, which dropped
// every workspace of an alias containing `@` out of its host card. Only `/` (and
// whitespace) may end an alias, matching lib/protocol.js's `^ssh:\/\/([^/]+)`.
const aliasFnAt = source.indexOf('function aliasOfWorkspacePath (path) {')
const aliasFnBody = aliasFnAt < 0 ? '' : bracesOf(source, aliasFnAt)
check('the alias regex treats only / and whitespace as the terminator',
  aliasFnBody.includes('const match = /^ssh:\\/\\/([^/\\s]+)/u.exec(String(path ?? \'\'))'),
  `aliasFn=${aliasFnBody.replace(/\s+/gu, ' ').slice(0, 200)}`)
check('the old @-splitting character class is gone from the alias parser',
  aliasFnBody !== '' && !aliasFnBody.includes('[^/@'),
  `stale character class in aliasOfWorkspacePath=${count(aliasFnBody, '[^/@')}`)
check('the panel and the dialog filter parse aliases without splitting on @',
  count(panel, 'aliasOfWorkspacePath(') === 3
  && !panel.includes('[^/@'),
  `helper uses in the panel=${count(panel, 'aliasOfWorkspacePath(')} atSplitClasses=${count(panel, '[^/@')}`)

// ===========================================================================
console.log('\n[the injected tab: lazy fetch, banner + retry WITHOUT evicting content]')
// ===========================================================================
check('InjectedContent is its own component with the documented props',
  /function InjectedContent \(\{ t, info, error, onRetry \}\)/u.test(injected),
  'expected InjectedContent({ t, info, error, onRetry })')
check('the old `loaded` prop is gone from the component and the call site',
  !injected.includes('loaded') && count(panel, 'loaded:') === 0,
  `injected.loaded=${count(injected, 'loaded')} panel.loaded=${count(panel, 'loaded:')}`)
check('the injected tab renders InjectedContent',
  count(panel, 'jsx(InjectedContent, {') === 1
  && /tab === 'injected' && jsx\('div', \{ className: 'sshwsp-tab-panel', children:\s*\n\s*jsx\(InjectedContent, \{/u.test(panel),
  `InjectedContent call sites=${count(panel, 'jsx(InjectedContent, {')}`)
check('the panel hands over info / error / onRetry',
  panel.includes('info: skillInfo,')
  && panel.includes('error: skillError,')
  && panel.includes('onRetry: loadInjected,'))

// The effect: only the tab switch may start the (single) request, and the guard
// that makes it once-per-panel-lifetime is the ref — not `skillInfo !== null`,
// which would re-fetch after every failed read.
const guardAt = panel.indexOf("if (tab !== 'injected') return")
const effectAt = guardAt < 0 ? -1 : panel.lastIndexOf('React.useEffect(', guardAt)
const effectRange = blockRange(panel, effectAt)
const effectBody = effectRange.body
const effectDeps = effectRange.start < 0
  ? ''
  : panel.slice(effectRange.start, effectRange.end + 1 + 40)
check('the fetch is lazy: the effect returns unless the injected tab is open',
  effectBody.includes("if (tab !== 'injected') return")
  && effectBody.includes('if (injectedRequestedRef.current) return')
  && effectBody.includes('void loadInjected()'),
  `effectBody=${effectBody.replace(/\s+/gu, ' ').slice(0, 220)}`)
check('the request is de-duplicated by a ref, not by state (a failed read still counts as asked)',
  panel.includes('const injectedRequestedRef = React.useRef(false)')
  && count(panel, 'injectedRequestedRef.current') === 3
  && !effectBody.includes('skillInfo')
  && !effectBody.includes('skillError'),
  `refReads=${count(panel, 'injectedRequestedRef.current')} effectMentionsSkillInfo=${effectBody.includes('skillInfo')}`)
check('the effect re-runs on the tab and the callback only',
  effectDeps.includes('}, [tab, loadInjected])'),
  `deps=${effectDeps.slice(-60).replace(/\s+/gu, ' ')}`)
check('exactly one /injected request site exists in the panel',
  count(panel, 'fetchJson(API.injected)') === 1,
  `fetchJson(API.injected) sites=${count(panel, 'fetchJson(API.injected)')}`)

const loadAt = panel.indexOf('const loadInjected = React.useCallback(async () =>')
const loadBody = loadAt >= 0 ? bracesOf(panel, loadAt) : ''
const loadTryAt = loadBody.indexOf('try {')
const loadCatchAt = loadBody.indexOf('} catch (err) {')
const loadTryBody = loadBody.slice(loadTryAt, loadCatchAt)
const loadCatchBody = loadBody.slice(loadCatchAt)
check('loadInjected marks the request as made BEFORE fetching',
  loadBody !== ''
  && loadBody.indexOf('injectedRequestedRef.current = true') >= 0
  && loadBody.indexOf('injectedRequestedRef.current = true') < loadBody.indexOf('await fetchJson(API.injected)'),
  `markAt=${loadBody.indexOf('injectedRequestedRef.current = true')} fetchAt=${loadBody.indexOf('await fetchJson(API.injected)')}`)
check('a failed read clears nothing but the error (no setSkillInfo on the failure path)',
  loadCatchBody.includes('setSkillError(err.message)')
  && !loadCatchBody.includes('setSkillInfo(')
  && !loadBody.includes('setSkillInfo(null)'),
  `catchBody=${loadCatchBody.replace(/\s+/gu, ' ').slice(0, 160)} clearCalls=${count(loadBody, 'setSkillInfo(null)')}`)
check('a successful read clears the previous error',
  loadTryBody.includes('setSkillInfo(data)') && loadTryBody.includes('setSkillError(null)'),
  `tryBody=${loadTryBody.replace(/\s+/gu, ' ').slice(0, 160)}`)

const refreshAt = panel.indexOf('const refresh = React.useCallback(async () => {')
const refreshBody = refreshAt >= 0 ? bracesOf(panel, refreshAt) : ''
check('refresh() re-reads the injected content only once it was requested before',
  refreshBody.includes('if (injectedRequestedRef.current) await loadInjected()')
  && count(panel, 'if (injectedRequestedRef.current) await loadInjected()') === 1,
  `refreshBody.length=${refreshBody.length}`)
check('refresh() is rebuilt around loadInjected (its dependency), not a stale closure',
  panel.includes('}, [loadInjected])') && panel.includes('React.useEffect(() => { refresh() }, [refresh])'))

check('a failed read shows injected.loadFail with the message',
  injected.includes("t('injected.loadFail', { msg: error })"))
check('the error is a banner, not an early return: the error page branch is gone',
  !injected.includes('if (error !== null) {')
  && injected.includes('const errorBar = error === null ? null : jsxs(\'div\', {')
  && count(injected, 'errorBar') >= 3,
  `errorBar uses=${count(injected, 'errorBar')} earlyReturn=${count(injected, 'if (error !== null)')}`)
check('the banner and the menu/pane split share ONE return branch',
  /return jsxs\('div', \{ children: \[\s*\n\s*hint,\s*\n[\s\S]{0,200}?errorBar,/.test(injected)
  && injected.indexOf('errorBar,', injected.lastIndexOf('errorBar =')) < injected.indexOf("className: 'sshwsp-injected-split'", injected.lastIndexOf('errorBar =')),
  `bannerAt=${injected.indexOf('errorBar,', injected.lastIndexOf('errorBar ='))} splitAt=${injected.indexOf("className: 'sshwsp-injected-split'", injected.lastIndexOf('errorBar ='))}`)
check('the retry button carries its own 读取中… state and is disabled while busy',
  injected.includes('const [retrying, setRetrying] = React.useState(false)')
  && injected.includes('if (retrying) return')
  && injected.includes('disabled: retrying,')
  && injected.includes('onClick: retry,')
  && injected.includes("children: retrying ? t('injected.retrying') : t('remote.retry')"),
  `retrying=${count(injected, 'retrying')}`)
check('the retry handler awaits onRetry and always clears its busy flag',
  /const retry = async \(\) => \{[\s\S]{0,180}?try \{ await onRetry\(\) \} finally \{ setRetrying\(false\) \}/u.test(injected),
  'expected try/finally around onRetry')
check('the loading state only shows when nothing was ever received',
  injected.includes('if (info === null) {')
  && injected.includes('errorBar ?? jsx(\'div\', { className: \'sshwsp-empty\', children: t(\'panel.loading\') })')
  && !injected.includes('if (!loaded ||'),
  `infoGate=${count(injected, 'if (info === null)')} loadingFallback=${count(injected, "t('panel.loading')")}`)
// ===========================================================================
console.log('\n[the injected tab: left nav groups, exactly one pane on the right]')
// ===========================================================================
// The tab used to stack all three blocks (guidance / skill / per-host Niubash)
// on one scroll. It is now a two-column view: a real <nav> of real buttons on
// the left, exactly ONE block on the right. Everything below pins that shape —
// group order, one item per host, the static empty line, the default selection,
// aria-current, and the fact that the three blocks became mutually exclusive.
check('the split is one container holding the nav and a single pane body',
  injected.includes("jsxs('div', { className: 'sshwsp-injected-split', children: [nav, paneBody] })")
  && count(injected, 'sshwsp-injected-split') === 1,
  `split literal=${count(injected, "children: [nav, paneBody]")} class uses=${count(injected, 'sshwsp-injected-split')}`)
check('the left column is a real <nav> with an aria-label',
  injected.includes("jsxs('nav', {")
  && injected.includes("className: 'sshwsp-injected-nav'")
  && injected.includes("'aria-label': t('injected.navLabel')"),
  `nav=${count(injected, "jsxs('nav', {")} label=${count(injected, "'aria-label': t('injected.navLabel')")}`)
{
  const groupContentAt = injected.indexOf("className: 'sshwsp-injected-nav-group-title', children: t('injected.groupContent')")
  const groupNiubashAt = injected.indexOf("className: 'sshwsp-injected-nav-group-title', children: t('injected.groupNiubash')")
  check('the two group titles render in order: 注入内容 → Niubash 使用要点',
    groupContentAt >= 0 && groupNiubashAt > groupContentAt,
    `contentAt=${groupContentAt} niubashAt=${groupNiubashAt}`)
  check('group one holds 工具公告 then local-exec 技能, in that order',
    injected.indexOf("navItem('guidance'") >= 0
    && injected.indexOf("navItem('skill'") > injected.indexOf("navItem('guidance'")
    && injected.indexOf("navItem('skill'") < groupNiubashAt,
    `guidanceAt=${injected.indexOf("navItem('guidance'")} skillAt=${injected.indexOf("navItem('skill'")} groupAt=${groupNiubashAt}`)
  check('group two comes after both content items (the per-host list is its own group)',
    groupNiubashAt > injected.indexOf("navItem('skill'"),
    `groupAt=${groupNiubashAt} skillAt=${injected.indexOf("navItem('skill'")}`)
}
check('every host gets exactly one menu item, identified by host:<alias>',
  injected.includes(': hosts.map(row => navItem(')
  && injected.includes('`host:${row.alias}`,')
  && count(injected, '`host:${row.alias}`') === 3,
  `hosts.map=${count(injected, 'hosts.map(row => navItem(')} hostKey=${count(injected, '`host:${row.alias}`')}`)
check('a host item shows the alias on the left and a hit / miss badge on the right',
  injected.includes("className: 'sshwsp-injected-nav-label', children: label")
  && injected.includes("row.hit ? t('injected.hit') : t('injected.miss')")
  && injected.includes('title,'),
  `label=${count(injected, 'sshwsp-injected-nav-label')} badge=${count(injected, "t('injected.hit')")}`)
check('no hosts renders one non-clickable static line instead of an item',
  injected.includes('hosts.length === 0')
  && injected.includes("className: 'sshwsp-injected-nav-empty', children: t('injected.noHosts')")
  && injected.includes(": hosts.map(row => navItem("),
  `emptyGate=${count(injected, 'hosts.length === 0')} emptyLine=${count(injected, 'sshwsp-injected-nav-empty')}`)
check('the menu opens on the guidance item (工具公告)',
  injected.includes("const [selected, setSelected] = React.useState('guidance')"))
check('the items are real <button>s, not div onClick handlers',
  /const navItem = \(key, label, title, badge\) => jsx\('button', \{/u.test(injected)
  && count(injected, "type: 'button',") === 1,
  `typeButton=${count(injected, "type: 'button',")}`)
check('clicking an item writes the selection state',
  injected.includes('onClick: () => setSelected(key)'))
check('the active item carries aria-current="true"; the others carry nothing',
  injected.includes("'aria-current': activeKey === key ? 'true' : undefined"),
  `ariaCurrent=${count(injected, "'aria-current'")}`)
{
  const expressionAt = injected.indexOf('const activeKey =')
  const expressionEnd = injected.indexOf('const activeHost =', expressionAt)
  const expression = expressionAt >= 0 && expressionEnd > expressionAt
    ? injected.slice(expressionAt, expressionEnd)
    : ''
  check('a selection whose host vanished falls back to the guidance item AT RENDER TIME (no flash)',
    expression.includes("selected === 'guidance'")
    && expression.includes("selected === 'skill'")
    && expression.includes('hosts.some(row => `host:${row.alias}` === selected)')
    && expression.includes(": 'guidance'"),
    `activeKey expression=${expression.replace(/\s+/gu, ' ').slice(0, 220)}`)
}
{
  const gAt = injected.indexOf("const guidancePane = jsxs('div', {")
  const sAt = injected.indexOf("const skillPane = jsxs('div', {")
  const hAt = injected.indexOf("const hostPane = (row) => jsxs('div', {")
  const endAt = injected.indexOf('const paneBody =')
  const guidanceSrc = gAt >= 0 && sAt > gAt ? injected.slice(gAt, sAt) : ''
  const skillSrc = sAt >= 0 && hAt > sAt ? injected.slice(sAt, hAt) : ''
  const hostSrc = hAt >= 0 && endAt > hAt ? injected.slice(hAt, endAt) : ''
  check('three pane builders exist and cover the whole right-hand body',
    guidanceSrc !== '' && skillSrc !== '' && hostSrc !== '',
    `guidance=${guidanceSrc.length} skill=${skillSrc.length} host=${hostSrc.length}`)
  check('the guidance pane is title + hint + the full text (no skill / host content)',
    guidanceSrc.includes("className: 'sshwsp-injected-pane-title', children: t('injected.guidance')")
    && guidanceSrc.includes("t('injected.guidanceHint')")
    && guidanceSrc.includes('children: info.guidance')
    && !guidanceSrc.includes('injected.niubashHint'),
    `guidancePane=${guidanceSrc.length}`)
  check('the skill pane keeps the registered state, description, whenToUse and body',
    skillSrc.includes("t('skill.modelOnly')")
    && skillSrc.includes("t('skill.notRegistered')")
    && skillSrc.includes('info.skill.description')
    && skillSrc.includes('info.skill.whenToUse')
    && skillSrc.includes('children: info.skill.content'),
    `skillPane=${skillSrc.length}`)
  check('the host pane is alias + badge (+ version), the gate hint, then hit text or the miss why-not',
    hostSrc.includes('title: row.alias')
    && hostSrc.includes("t('injected.hit')")
    && hostSrc.includes("t('injected.niubashHint')")
    && hostSrc.includes("t('injected.injectedAt')")
    && hostSrc.includes("t('injected.missHint')"),
    `hostPane=${hostSrc.length}`)
  check('each pane is a labelled region (role=region + aria-label)',
    count(injected, "role: 'region'") === 3
    && (guidanceSrc + skillSrc + hostSrc).split("role: 'region'").length - 1 === 3,
    `regions=${count(injected, "role: 'region'")}`)
  check('the panes keep the aliases machine-readable via monospace + title',
    hostSrc.includes("className: 'sshwsp-injected-pane-alias'"),
    `aliasClass=${count(hostSrc, 'sshwsp-injected-pane-alias')}`)
}
{
  const selectionAt = injected.indexOf('const paneBody =')
  const selection = selectionAt >= 0 ? injected.slice(selectionAt, selectionAt + 400) : ''
  check('the three blocks are MUTUALLY EXCLUSIVE branches of one selection (never all three)',
    selection.includes("activeKey === 'guidance'")
    && selection.includes('? guidancePane')
    && selection.includes(": activeKey === 'skill'")
    && selection.includes('? skillPane')
    && selection.includes(': hostPane(activeHost)'),
    `selection=${selection.replace(/\s+/gu, ' ').slice(0, 220)}`)
  check('nothing renders the three blocks side by side any more',
    !injected.includes('info.niubash?.hosts ?? []).map(')
    && count(injected, 'children: info.guidance') === 1
    && count(injected, 'children: info.skill.content') === 1,
    `guidance=${count(injected, 'children: info.guidance')} skillBody=${count(injected, 'children: info.skill.content')}`)
}
check('the retired injected.niubash block title is gone from both dictionaries and the code',
  count(source, "'injected.niubash':") === 0
  && count(source, "t('injected.niubash')") === 0,
  `dictRows=${count(source, "'injected.niubash':")} callSites=${count(source, "t('injected.niubash')")}`)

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
check('the tab strip can scroll instead of squeezing labels on a narrow panel',
  /\.sshwsp-tabs \{[^}]*overflow-x:\s*auto/u.test(source))
check('a keyboard-focused tab draws an inset focus ring from a theme token',
  /\.sshwsp-tab:focus-visible \{[^}]*outline:\s*2px solid var\(--dsw-alias-button-info-fill[^}]*outline-offset:\s*-2px/u.test(source),
  'expected .sshwsp-tab:focus-visible with the info-fill token and -2px offset')

// ---------------------------------------------------------------------------
// A real scan, not a spot check: every `var(--token, #fallback)` call is removed
// (balanced-paren walk, because the fallbacks themselves contain `rgba(...)`),
// and any hex left in a tab rule is a colour that ignores the theme.
{
  const literalStart = source.indexOf('tag.textContent = `')
  const cssStart = literalStart < 0 ? -1 : literalStart + 'tag.textContent = `'.length
  const cssEnd = cssStart < 0 ? -1 : source.indexOf('`\n      document.head.appendChild(tag)', cssStart)
  const css = cssStart >= 0 && cssEnd > cssStart ? source.slice(cssStart, cssEnd) : ''

  /** Drop every `var(...)` call, parentheses and all, keeping the rest verbatim. */
  function stripVarCalls (text) {
    let out = ''
    let index = 0
    while (index < text.length) {
      if (text.startsWith('var(', index)) {
        let depth = 0
        let scan = index + 3
        for (; scan < text.length; scan += 1) {
          if (text[scan] === '(') depth += 1
          else if (text[scan] === ')') {
            depth -= 1
            if (depth === 0) { scan += 1; break }
          }
        }
        out += '§var§'
        index = scan
        continue
      }
      out += text[index]
      index += 1
    }
    return out
  }

  const BARE_HEX = /#[0-9a-fA-F]{3,8}\b/u
  check('the injected stylesheet literal was found (the scan below is not vacuous)',
    css.length > 1000, `css.length=${css.length} cssStart=${cssStart} cssEnd=${cssEnd}`)

  // Negative control first: the scanner must KEEP flagging a naked hex while
  // ignoring the very same hex when it is a var() fallback.
  {
    const sample = ".sshwsp-tab { color: #fff; background: var(--dsw-alias-bg-layer-2, #123456); }"
    const stripped = stripVarCalls(sample)
    const hits = [...stripped.matchAll(/#[0-9a-fA-F]{3,8}\b/gu)].map(match => match[0])
    check('the bare-hex scanner flags a naked hex but ignores a var() fallback',
      hits.length === 1 && hits[0] === '#fff',
      `hits=${JSON.stringify(hits)}`)
  }

  const rules = []
  {
    const rulePattern = /([^{}]+)\{([^{}]*)\}/gu
    let match = rulePattern.exec(css)
    while (match !== null) {
      rules.push({ selector: match[1].trim(), body: match[2] })
      match = rulePattern.exec(css)
    }
  }
  const tabRules = rules.filter(rule => rule.selector.includes('.sshwsp-tab'))
  const tabSelectors = tabRules.map(rule => rule.selector.replace(/\/\*[\s\S]*?\*\//gu, '').trim())
  check('every tab rule in the stylesheet was found by the scan',
    ['.sshwsp-tabs', '.sshwsp-tab', '.sshwsp-tab:hover', '.sshwsp-tab.is-active', '.sshwsp-tab:focus-visible']
      .every(selector => tabSelectors.includes(selector)),
    `selectors=${JSON.stringify(tabSelectors)}`)

  const offenders = []
  for (const rule of tabRules) {
    const stripped = stripVarCalls(rule.body)
    const hits = [...stripped.matchAll(/#[0-9a-fA-F]{3,8}\b/gu)].map(match => match[0])
    if (hits.length > 0) {
      offenders.push(`${rule.selector.replace(/\/\*[\s\S]*?\*\//gu, '').trim().replace(/\s+/gu, ' ')} → ${hits.join(', ')}`)
    }
  }
  check('every tab colour is a theme variable (no bare hex outside a var() fallback)',
    tabRules.length >= 5 && offenders.length === 0,
    `rules=${tabRules.length} offenders=${JSON.stringify(offenders)}`)

  // The injected split gets the same treatment: it is a brand-new surface, and
  // a hard-coded colour there would ignore the dark theme the panel lives in.
  const splitRules = rules.filter(rule => rule.selector.includes('.sshwsp-injected'))
  const splitOffenders = []
  for (const rule of splitRules) {
    const stripped = stripVarCalls(rule.body)
    const hits = [...stripped.matchAll(/#[0-9a-fA-F]{3,8}\b/gu)].map(match => match[0])
    if (hits.length > 0) {
      splitOffenders.push(`${rule.selector.replace(/\/\*[\s\S]*?\*\//gu, '').trim().replace(/\s+/gu, ' ')} → ${hits.join(', ')}`)
    }
  }
  check('the injected split has its own rules and every colour is a theme variable',
    splitRules.length >= 10 && splitOffenders.length === 0,
    `rules=${splitRules.length} offenders=${JSON.stringify(splitOffenders)}`)
}

// ===========================================================================
console.log('\n[styles: the injected tab is a wrapping two-column split]')
// ===========================================================================
check('.sshwsp-injected-split is a flex row that wraps (no viewport media query)',
  /\.sshwsp-injected-split \{[^}]*display:\s*flex[^}]*flex-wrap:\s*wrap[^}]*gap:\s*12px/u.test(source),
  'expected display:flex + flex-wrap:wrap + gap:12px')
check('the menu column is pinned to 132px and the pane takes the remaining width',
  /\.sshwsp-injected-nav \{[^}]*flex:\s*0 0 132px/u.test(source)
  && /\.sshwsp-injected-pane \{[^}]*flex:\s*1 1 220px[^}]*min-width:\s*0/u.test(source),
  `nav132=${count(source, 'flex: 0 0 132px')} paneFlex=${count(source, 'flex: 1 1 220px')}`)
check('a menu item is a chrome-less full-width button with hover / active / focus-visible states',
  /\.sshwsp-injected-nav-item \{[^}]*appearance:\s*none[^}]*width:\s*100%/u.test(source)
  && /\.sshwsp-injected-nav-item:hover \{[^}]*var\(--dsw-alias-interactive-bg-hover/u.test(source)
  && /\.sshwsp-injected-nav-item\.is-active \{[^}]*var\(--dsw-alias-label-primary/u.test(source)
  && /\.sshwsp-injected-nav-item:focus-visible \{[^}]*outline:\s*2px solid var\(--dsw-alias-button-info-fill/u.test(source),
  'expected the four .sshwsp-injected-nav-item rules')
check('the alias label ellipsizes on one line and the group titles / empty line are themed',
  /\.sshwsp-injected-nav-label \{[^}]*text-overflow:\s*ellipsis[^}]*white-space:\s*nowrap/u.test(source)
  && /\.sshwsp-injected-nav-group-title \{[^}]*var\(--dsw-alias-label-tertiary/u.test(source)
  && /\.sshwsp-injected-nav-empty \{[^}]*var\(--dsw-alias-label-tertiary/u.test(source),
  `label=${count(source, '.sshwsp-injected-nav-label')} groupTitle=${count(source, '.sshwsp-injected-nav-group-title')}`)
check('the pane title is a themed bold row that can wrap',
  /\.sshwsp-injected-pane-title \{[^}]*font-weight:\s*700[^}]*var\(--dsw-alias-label-primary/u.test(source)
  && /\.sshwsp-injected-pane-title \{[^}]*overflow-wrap:\s*anywhere/u.test(source))

console.log(`\n=== ${passes.length} passed, ${failures.length} failed ===`)
if (failures.length > 0) {
  console.log('\nfailures:')
  for (const failure of failures) console.log(`  - ${failure}`)
}
process.exit(failures.length === 0 ? 0 : 1)
