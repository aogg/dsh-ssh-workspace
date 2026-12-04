/**
 * 主机编辑器「必填 / 可选」两段式与主机级提示词入口的契约测试。
 *
 * 为什么是源码切片而不是渲染后断言：HostEditor / AgentPromptsEditor 是
 * useState + fetch 驱动的 React 组件，要跑起来得配 hooks 模拟器与 fetch 桩，
 * 比它要验证的东西更脆。这里沿用本仓库既有的源码文本断言风格（client-shape、
 * panel-tabs、backdrop-dismiss 都这么做）：切出组件源码，钉住「行为契约」那几行
 * —— 折叠是 DOM 存在性而不是 display:none、必填标记追加在 label 文本之后、
 * 「动过才写」只在可选设置展开时才初始化提示词草稿（且必须已读到提示词配置，
 * 否则不种空草稿——见下文 toggleOptional 的两条断言）。
 *
 * 语义要点：
 * - 操作系统下拉留在常显区：它决定远端命令方言，藏进折叠会让新建 Windows
 *   主机静默钉成 Linux。
 * - 折叠内容区只在展开时渲染，折叠态下那些字段不在 DOM 里，也就不在 Tab 顺序里。
 * - Agent 提示词不再是第二层折叠，直接在可选设置里渲染行。
 *
 * Run: node tests/host-editor-optional-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== host editor optional-settings smoke ===\n')

const source = readFileSync(path.join(pluginRoot, 'lib/client.js'), 'utf8')

/** One component's source, from its declaration to the next sibling. */
function sliceOf (name) {
  const start = source.indexOf(`function ${name} (`)
  if (start < 0) throw new Error(`client.js does not define ${name}()`)
  const next = source.indexOf('\n    function ', start + 1)
  return source.slice(start, next < 0 ? source.length : next)
}

/** The optional-settings body: from its stable id marker to the form's error row. */
const BODY_MARK = "'data-sshwsp-collapse': 'optional',"
const BODY_END = "error && jsx('div', { className: 'sshwsp-error', children: error })"

const editor = sliceOf('HostEditor')
const bodyAt = editor.indexOf(BODY_MARK)
const bodyEnd = editor.indexOf(BODY_END)
const body = bodyAt >= 0 && bodyEnd > bodyAt ? editor.slice(bodyAt, bodyEnd) : ''

/** Position of a snippet inside a slice, or -1. */
const at = (haystack, needle) => haystack.indexOf(needle)

// ---------------------------------------------------------------------------
console.log('[required fields: marker appended AFTER the label text]')
// ---------------------------------------------------------------------------
// e2e locates a field by its label text prefix, so the label text must stay
// verbatim and the marker must be a sibling span appended after it.
check('the marker span is declared once, with the required class',
  editor.includes('const requiredMark = () => jsx(\'span\', {')
  && editor.includes("className: 'sshwsp-field-req'")
  && editor.includes("'aria-hidden': 'true'"))
check('the field helper appends the marker only when required=true',
  editor.includes('const field = (label, hint, control, required = false) =>')
  && editor.includes('required\n')
  && editor.includes('children: [label, requiredMark()]'))
check('required controls carry aria-required',
  (editor.match(/'aria-required': 'true'/gu) ?? []).length >= 4,
  `${(editor.match(/'aria-required': 'true'/gu) ?? []).length} aria-required attribute(s)`)
for (const [label, call] of [
  ['alias', "field(t('editor.alias')"],
  ['host', "field(t('editor.host')"],
  ['user', "field(t('editor.user')"],
  ['key path', "field(t('editor.keyPath')"],
  ['password', "field(t('editor.password')"],
]) {
  const at0 = at(editor, call)
  const tail = at0 < 0 ? '' : editor.slice(at0, at0 + 400)
  check(`${label} is marked required (fourth field() argument)`,
    at0 >= 0 && /\),\s*true\)/u.test(tail),
    `callAt=${at0} tail=${tail.replace(/\s+/gu, ' ').slice(0, 140)}`)
}
check('the port field hand-writes the same marker (its label is a bespoke row)',
  editor.includes("children: [t('editor.port'), requiredMark()]"))
check('the required stylesheet uses the host error colour',
  /\.sshwsp-field-req \{ margin-left:\s*3px; color:\s*var\(--dsw-alias-state-error-primary/u.test(source))
// The legacy validation copy and logic are untouched: the marker is decoration.
check('the existing required validation stays exactly as it was',
  editor.includes("setError(t('editor.required', { field: t(key) }))")
  && editor.includes("if (authKind === 'key' && keyPath.trim() === '') { setError(t('editor.required', { field: t('editor.keyPath') })); return }")
  && editor.includes("if (authKind === 'password' && password === '' && !keepPassword) { setError(t('editor.required', { field: t('editor.password') })); return }"))

// ---------------------------------------------------------------------------
console.log('[the four groups: required visible, optional collapsed]')
// ---------------------------------------------------------------------------
check('the editor is the four-group layout',
  editor.includes("group(t('editor.group.conn'), [")
  && editor.includes("group(t('editor.group.auth'), [")
  && editor.includes("group(t('editor.group.os'), [")
  && editor.includes("className: 'sshwsp-form-group'")
  && editor.includes("t('editor.group.optional')"))
check('the OS select stays ALWAYS VISIBLE (it decides the remote command dialect)',
  !body.includes("t('editor.osKind.linux')")
  && !body.includes("t('editor.os')")
  && /group\(t\('editor\.group\.os'\), \[[\s\S]{0,1200}?t\('editor\.osKind\.linux'\)/u.test(editor),
  'hiding the OS pin would silently pin a new Windows host to Linux')
{
  const authAt = editor.indexOf("group(t('editor.group.auth'), [")
  const osAt = editor.indexOf("group(t('editor.group.os'), [")
  const auth = authAt >= 0 && osAt > authAt ? editor.slice(authAt, osAt) : ''
  check('only the required credential lives in the auth group',
    auth !== ''
    && auth.includes("t('editor.keyPath')")
    && auth.includes("t('editor.password')")
    && !auth.includes("t('editor.agentPath')")
    && !auth.includes("t('editor.passphrase')"),
    `authSlice=${auth.replace(/\s+/gu, ' ').slice(0, 200)}`)
}
check('the passphrase pointer tells the user where the optional field went',
  editor.includes("t('editor.passphraseElsewhere')")
  && /authKind === 'key' && jsx\('div', \{ className: 'sshwsp-hint', children: t\('editor\.passphraseElsewhere'\) \}\)/u.test(editor))
check('the optional body exists and its fields are the optional ones only',
  body !== ''
  && !body.includes("t('editor.keyPath')")
  && !body.includes("t('editor.password')")
  && !body.includes("t('editor.osHint')"),
  `bodyAt=${bodyAt} keyPath=${at(body, "t('editor.keyPath')")} password=${at(body, "t('editor.password')")}`)
check('the optional fields render in the documented order',
  body !== ''
  && at(body, "t('editor.optionalHint')") >= 0
  && at(body, "t('editor.description')") < at(body, "t('editor.passphrase')")
  && at(body, "t('editor.passphrase')") < at(body, "t('editor.agentPath')")
  && at(body, "t('editor.agentPath')") < at(body, "t('editor.bashPath')")
  && at(body, "t('editor.bashPath')") < at(body, "t('editor.niubashAutoDeploy')")
  && at(body, "t('editor.niubashAutoDeploy')") < at(body, "t('editor.defaultPath')")
  && at(body, "t('editor.defaultPath')") < at(body, "t('editor.agentForward')")
  && at(body, "t('editor.agentForward')") < at(body, "t('editor.compress')")
  && at(body, "t('editor.compress')") < at(body, "t('editor.aliasTag')")
  && at(body, "t('editor.aliasTag')") < at(body, "t('prompts.hint')"),
  'order: 说明 → 备注 → 口令 → Agent 地址 → Bash 路径 → Niubash → 默认目录 → ssh-agent → 压缩 → 标签 → 提示词')
check('the default-path input + 选择… button keep their shared baseline and canProbe gate',
  body.includes("className: 'sshwsp-field-row'")
  && body.includes('disabled: !canProbe,')
  && body.includes("title: canProbe ? undefined : t('editor.pickNeedsTarget')"))
check('the niubash checkbox keeps its three-state semantics',
  body.includes('niubashInitialized ? t(\'editor.niubashAutoDeployDone\') : t(\'editor.niubashAutoDeployHint\')')
  && body.includes('setNiubashAutoDeploy,\n                    niubashInitialized,'))
// The alias tag is ON by default, so the checkbox state is inverted from the
// stored shape: a NEW host starts checked, and an existing one echoes the
// effective value /hosts sends (absent / true both read as checked; only a
// stored false shows unchecked).
check('the alias-tag checkbox defaults to checked and echoes the effective stored value',
  editor.includes("const [aliasTag, setAliasTag] = React.useState(editing ? host.aliasTag !== false : true)"),
  `aliasTag state=${(editor.match(/const \[aliasTag, setAliasTag\] = [^\n]*/u) ?? [''])[0]}`)

// ---------------------------------------------------------------------------
console.log('[the disclosure: a real button, collapsed by default, render-on-expand]')
// ---------------------------------------------------------------------------
check('the collapse state is local UI state starting collapsed',
  editor.includes('const [optionalOpen, setOptionalOpen] = React.useState(false)'))
check('the header is a real type=button with aria-expanded and a conditional aria-controls',
  editor.includes("className: 'sshwsp-collapse-head'")
  && editor.includes("type: 'button',")
  && editor.includes("'aria-expanded': optionalOpen,")
  && editor.includes("...(optionalOpen ? { 'aria-controls': OPTIONAL_BODY_ID } : {}),"),
  'aria-controls must point at a body that exists')
check('the header carries the group title and the 「已填 N 项」 badge only when N > 0',
  editor.includes("jsx('span', { className: 'sshwsp-form-group-title', children: t('editor.group.optional') })")
  && editor.includes('optionalSetCount > 0 && jsx(\'span\', {')
  && editor.includes("t('editor.optionalSet', { n: optionalSetCount })"))
check('the chevron is a decorative inline svg that rotates with the state',
  source.includes('function ChevronIcon ({ size = 12, ...props })')
  && editor.includes("children: jsx(ChevronIcon, {})")
  && editor.includes("className: `sshwsp-collapse-chevron${optionalOpen ? ' is-open' : ''}`")
  && editor.includes("'aria-hidden': 'true',"))
check('the body is RENDERED only when open (not a display:none panel)',
  /optionalOpen && jsxs\('div', \{\n\s*className: 'sshwsp-collapse-body',/u.test(editor))
check('the body id is the fixed string the header points at, and it is tagged for tests',
  source.includes("const OPTIONAL_BODY_ID = 'sshwsp-host-editor-optional'")
  && editor.includes('id: OPTIONAL_BODY_ID,')
  && editor.includes(BODY_MARK))
check('the collapse never enters the save payload (it is UI state only)',
  !/optionalOpen:/.test(editor.slice(editor.indexOf('await fetchJson(API.hostSave'), editor.indexOf('onSaved?.()'))))
check('the optional hint explains that blank means defaults',
  editor.includes("jsx('div', { className: 'sshwsp-hint', children: t('editor.optionalHint') })"))

// ---------------------------------------------------------------------------
console.log('[the 「已填 N 项」 count: non-default values only]')
// ---------------------------------------------------------------------------
{
  const countAt = editor.indexOf('const optionalSetCount = [')
  const countEnd = editor.indexOf('].filter(Boolean).length', countAt)
  const count = countAt >= 0 && countEnd > countAt ? editor.slice(countAt, countEnd) : ''
  check('the counter is an array of per-field deviations, summed with filter(Boolean)',
    countAt >= 0 && countEnd > countAt
    && editor.includes('].filter(Boolean).length'))
  check('notes / passphrase / agent endpoint / bash path / default dir count when non-empty',
    count.includes("description.trim() !== ''")
    && count.includes("passphrase !== ''")
    && count.includes("agentPath.trim() !== ''")
    && count.includes("bashPath.trim() !== ''")
    && count.includes("defaultPath.trim() !== ''"),
    `counter=${count.replace(/\s+/gu, ' ')}`)
  check('the three switches count when on — except aliasTag, which counts when OFF (it defaults on)',
    count.includes('agentForward === true')
    && count.includes('compress === true')
    && count.includes('aliasTag === false'),
    'the tag is on by default, so clearing the box is the deviation')
  check('the prompt level counts when it has entries or a disabled list',
    count.includes('promptLevel.globs.length > 0')
    && count.includes('promptLevel.scripts.length > 0')
    && count.includes('promptLevel.disabled.length > 0'))
  check('niubashAutoDeploy does not count its create-time default',
    count.includes("osKind === 'win' && niubashAutoDeploy === false"),
    'the new-host default is checked, so only turning it OFF counts')
}

// ---------------------------------------------------------------------------
console.log('[agent prompts: touched-on-expand, written only when touched]')
// ---------------------------------------------------------------------------
// The seeding statement itself, sliced out so the two checks below pin the
// exact gate (and prove there is no other, ungated seeding call).
const toggleAt = editor.indexOf('const toggleOptional = () =>')
const toggleEnd = toggleAt >= 0 ? editor.indexOf('\n      }', toggleAt) : -1
const toggle = toggleAt >= 0 && toggleEnd > toggleAt ? editor.slice(toggleAt, toggleEnd) : ''
check('expanding with an untouched draft seeds an empty one (that is the "touched" mark)',
  /const toggleOptional = \(\) => \{\n\s*const next = !optionalOpen\n\s*setOptionalOpen\(next\)\n\s*if \(next && promptLevel === undefined && promptConfig !== null\) setPromptLevel\(\{ globs: \[\], scripts: \[\], disabled: \[\] \}\)/u.test(editor))
check('the seed is gated on the prompt config having actually been read (promptConfig !== null)',
  (toggle.match(/setPromptLevel\(/gu) ?? []).length === 1
  && toggle.includes('promptLevel === undefined && promptConfig !== null')
  && !/promptLevel === undefined\)\s*setPromptLevel/u.test(toggle),
  'a failed/absent prompt config must leave promptLevel undefined so the payload omits agentPrompts')
check('the prompt rows render directly inside 可选设置 (no second disclosure)',
  !editor.includes("t('prompts.hostConfig')")
  && !editor.includes("t('prompts.collapse')")
  && at(body, "t('prompts.hint')") >= 0
  && at(body, 'PromptEntryRows') >= 0
  && at(body, 'PromptInherited') >= 0,
  `hintAt=${at(body, "t('prompts.hint')")} rowsAt=${at(body, 'PromptEntryRows')}`)
check('the save payload still omits agentPrompts until the draft was touched',
  editor.includes('...(promptLevel !== undefined ? { agentPrompts: promptPayload(promptLevel.globs, promptLevel.scripts, promptLevel.disabled) } : {}),'))
check('the prompt config fetch keeps its swallow-on-error shape (why the seed needs the extra gate)',
  /const data = await fetchJson\(API\.agentPrompts\)\n\s*if \(alive\) onLoaded\(data\)/u.test(source)
  && source.includes('catch { /* the panel works without the prompt configuration */ }'))
check('the retired prompt keys are gone from both dictionaries',
  (source.match(/'prompts\.hostConfig':/gu) ?? []).length === 0
  && (source.match(/'prompts\.collapse':/gu) ?? []).length === 0
  && (source.match(/'prompts\.expandHint':/gu) ?? []).length === 0)

// ---------------------------------------------------------------------------
console.log('[the host-level prompt dialog: one editor, scope=host]')
// ---------------------------------------------------------------------------
const hostCard = sliceOf('HostCard')
const panelStart = source.indexOf("const [promptEditor, setPromptEditor] = React.useState(null)")
const panel = panelStart >= 0 ? source.slice(Math.max(0, panelStart - 4000), panelStart + 1200) : ''
const promptEditorAt = source.indexOf('function AgentPromptsEditor (')
const promptEditorSource = promptEditorAt >= 0 ? sliceOf('AgentPromptsEditor') : ''

check('the host card exposes the button through onPrompt',
  hostCard.includes("key: 'prompts',")
  && hostCard.includes('onClick: () => onPrompt(host.alias),')
  && hostCard.includes("children: t('hosts.prompts')")
  && hostCard.includes("title: t('hosts.promptsHint')"))
check('the button is NOT hidden behind editable (read-only hosts get it too)',
  /jsx\('button', \{\n\s*key: 'prompts',/u.test(hostCard)
  && !/editable && jsx\('button', \{\n\s*key: 'prompts',/u.test(hostCard))
check('the panel opens the shared editor with scope=host',
  source.includes("onPrompt: (alias) => setPromptEditor({ scope: 'host', alias }),"))
check('the dialog derives the alias from the editor state for host scope',
  source.includes("alias: promptEditor.scope === 'host'")
  && source.includes('? promptEditor.alias'))
check('the dialog title has a host branch using prompts.hostTitle with {alias}',
  promptEditorSource.includes(": scope === 'host'")
  && promptEditorSource.includes("? t('prompts.hostTitle', { alias: alias ?? '' })"))
check('the preview target prefers this host\'s first mounted workspace',
  promptEditorSource.includes('mounted.find(path => typeof path === \'string\' && path.startsWith(`ssh://${alias}/`))')
  && promptEditorSource.includes('setPreviewTarget(own ?? mounted[0] ?? \'\')'))
check('reusing the editor added no backdrop: the bundle still has exactly ten dialogs',
  (source.match(/\.\.\.backdropDismiss\(/gu) ?? []).length === 10
  && (source.match(/className: 'sshwsp-backdrop'/gu) ?? []).length === 10,
  `backdropDismiss=${(source.match(/\.\.\.backdropDismiss\(/gu) ?? []).length} backdrops=${(source.match(/className: 'sshwsp-backdrop'/gu) ?? []).length}`)

// ---------------------------------------------------------------------------
console.log('[the locale carries every new key in both languages]')
// ---------------------------------------------------------------------------
for (const key of [
  'hosts.prompts', 'hosts.promptsHint',
  'editor.group.optional', 'editor.optionalHint', 'editor.optionalSet', 'editor.passphraseElsewhere',
  'prompts.hostTitle',
]) {
  const occurrences = (source.match(new RegExp(`'${key.replaceAll('.', '\\.')}':`, 'gu')) ?? []).length
  check(`${key} is defined in zh and en`, occurrences === 2, `found ${occurrences} definition(s)`)
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
