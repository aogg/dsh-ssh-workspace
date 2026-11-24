/**
 * 新建远程工作区时「名称自动跟随文件夹」：纯函数实跑 + 对话框接线钉桩。
 *
 * 需求：添加远程工作区时，名称没有手填的情况下，每次切换文件夹自动把文件夹名
 * 填进「工作区名称」；手动填写过之后，切换文件夹不再覆盖；把名称清空则交还自动
 * 模式。这条需求有两块互相独立、可以各自坏掉的东西，所以两套手段都用上：
 *
 *  1) 文件夹名的推导 `workspaceNameFromPath()`。它必须同时认 POSIX 路径
 *     （`/home/user/project`）和盘符路径（`/D:/code/www`、`C:\Users\ao`），
 *     折掉尾部斜杠，并且对根路径返回空串——把 `/` 或 `D:` 当成名字写进标题，
 *     用户看到的会是一串路径垃圾。这段函数和 `remotePathCrumbs()` 一样是刻意
 *     零依赖的，于是按 tests/path-crumbs-smoke.mjs 的做法把源码抽出来直接执行：
 *     断言的是真跑出来的结果，而不是「源码里有这行字」。
 *
 *  2) 对话框里的手动/自动判定（`RemoteWorkspaceDialog`）。它是 React 组件，
 *     靠 useRef + useState + 一次 fetch 往返驱动，重跑要写 hooks 模拟器和
 *     fetch 桩，那套脚手架比被测物更脆——所以按 tests/default-path-ui-smoke.mjs
 *     的做法切片读源码，钉住真正决定行为的那几处接线：
 *       - `nameManualRef` 初值必须是自动（false），且判定落在 ref 而不是 state
 *         （loadDir 闭包只依赖 [alias]，读 state 会拿到首渲旧值，把用户刚敲的
 *         名称又覆盖成文件夹名）；
 *       - 自动填名必须活在 `seq !== loadSeq.current` 守卫之后，否则慢回来的
 *         过期列举会覆盖用户当前所在目录的名字；
 *       - 填名前必须有 `if (!nameManualRef.current)` 保护；
 *       - 失败分支（catch）不许改名，`path == null`（SSH 登录目录那次）也不许；
 *       - onChange 必须同时写 state 与手动标志，且 trim 后为空算「交还自动」。
 *
 * 不写 e2e、不开浏览器、不起服务、不装依赖：这条需求的正确性全在纯函数与
 * 这几处接线上。
 *
 * Run: node tests/name-autofill-ui-smoke.mjs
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

console.log('\n=== name autofill ui smoke ===\n')

const source = readFileSync(path.join(pluginRoot, 'lib/client.js'), 'utf8')

/**
 * Pull one function out of the client source.
 *
 * Same extractor as tests/path-crumbs-smoke.mjs: the parameter list is matched
 * with parentheses first, because a signature may destructure braces.
 */
function extractFunction (name) {
  const start = source.indexOf(`function ${name}`)
  if (start < 0) throw new Error(`client.js does not define ${name}()`)
  const openParen = source.indexOf('(', start)
  let depth = 0
  let closeParen = -1
  for (let i = openParen; i < source.length; i += 1) {
    if (source[i] === '(') depth += 1
    else if (source[i] === ')') {
      depth -= 1
      if (depth === 0) { closeParen = i; break }
    }
  }
  const openBrace = source.indexOf('{', closeParen)
  depth = 0
  for (let i = openBrace; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(start, i + 1)
    }
  }
  throw new Error(`unbalanced braces in ${name}()`)
}

/** One component's source, from its declaration to the next sibling. */
function sliceOf (name) {
  const start = source.indexOf(`function ${name} (`)
  if (start < 0) throw new Error(`client.js does not define ${name}()`)
  const next = source.indexOf('\n    function ', start + 1)
  return source.slice(start, next < 0 ? source.length : next)
}

/** 断言信息里要能看见「输入的是什么」：字符串带引号，其余按字面。 */
function show (value) {
  return typeof value === 'string' ? JSON.stringify(value) : String(value)
}

const crumbsSource = extractFunction('remotePathCrumbs')
const nameSource = extractFunction('workspaceNameFromPath')
const { workspaceNameFromPath, remotePathCrumbs } = new Function(
  `${crumbsSource}\n${nameSource}; return { workspaceNameFromPath, remotePathCrumbs }`,
)()

// ---------------------------------------------------------------------------
console.log('[workspaceNameFromPath(): POSIX paths]')

{
  // 夹具：入参 → 期望的文件夹名。期望值都是「最后一段非空 segment」。
  const cases = [
    ['a plain absolute path keeps its last segment', '/home/user/project', 'project'],
    ['one trailing slash is folded away', '/home/user/project/', 'project'],
    ['several trailing slashes are all folded away', '/home/user/project///', 'project'],
    ['a one-segment absolute path is its own name', '/srv', 'srv'],
    ['an empty segment in the middle is skipped', '/srv//data', 'data'],
  ]
  for (const [note, input, expected] of cases) {
    const actual = workspaceNameFromPath(input)
    check(note, actual === expected,
      `input=${show(input)} expected=${show(expected)} actual=${show(actual)}`)
  }
}

// ---------------------------------------------------------------------------
console.log('\n[workspaceNameFromPath(): drive paths]')

{
  // 盘符路径有两种写法：SFTP 列举回来的 `/D:/code/www`，以及手输 / 存量
  // defaultPath 里的 `C:\Users\ao`。两种都必须取到最后那一段。
  const cases = [
    ['a drive path (server spelling) keeps its last segment', '/D:/code/www', 'www'],
    ['a drive path with a trailing slash drops it', '/D:/code/www/', 'www'],
    ['a backslash drive path is normalized first', 'C:\\Users\\ao', 'ao'],
    ['a backslash drive path with a trailing backslash drops it', 'C:\\Users\\ao\\', 'ao'],
    ['a forward-slash drive path without the leading slash also works', 'D:/code', 'code'],
  ]
  for (const [note, input, expected] of cases) {
    const actual = workspaceNameFromPath(input)
    check(note, actual === expected,
      `input=${show(input)} expected=${show(expected)} actual=${show(actual)}`)
  }
}

// ---------------------------------------------------------------------------
console.log('\n[workspaceNameFromPath(): roots yield no name]')

{
  // 根目录没有文件夹名可取：返回空串，交给服务端按路径派生标题。绝不能返回
  // `/`（会变成工作区标题），更不能返回 `D:`（裸盘符不是文件夹名）。
  const roots = [
    ['the POSIX root', '/'],
    ['a root spelled with two slashes', '//'],
    ['a drive root (server spelling)', '/D:/'],
    ['a drive root with many trailing slashes', '/D:///'],
    ['a bare drive letter', 'D:'],
    ['a bare drive letter with a slash', 'D:/'],
    ['a bare drive letter spelled with a backslash', 'C:\\'],
  ]
  for (const [note, input] of roots) {
    const actual = workspaceNameFromPath(input)
    check(`${note} yields no name`, actual === '',
      `input=${show(input)} expected="" actual=${show(actual)}`)
  }
  // 兜底不变式：任何一个根都不许产出「长得像盘符」的名字。
  const leaked = roots.map(([, input]) => workspaceNameFromPath(input)).filter(name => /^[A-Za-z]:$/u.test(name))
  check('no root ever yields a drive-letter name', leaked.length === 0, JSON.stringify(leaked))
}

// ---------------------------------------------------------------------------
console.log('\n[workspaceNameFromPath(): non-string input yields no name]')

{
  const cases = [
    ['null', null],
    ['undefined', undefined],
    ['a number', 123],
    ['the empty string', ''],
  ]
  for (const [note, input] of cases) {
    const actual = workspaceNameFromPath(input)
    check(`${note} yields no name`, actual === '',
      `input=${show(input)} expected="" actual=${show(actual)}`)
  }
}

// ---------------------------------------------------------------------------
console.log('\n[it agrees with the breadcrumb splitter]')

{
  // 名称和面包屑读的是同一条路径、同一套方言：最后一段（非盘符、非根）就是
  // 名称。两者一旦各说各话，用户会看到面包屑写着 `project`、名称却是别的。
  const paths = ['/home/user/project', '/D:/code/www', 'C:\\Users\\ao', '/srv']
  for (const input of paths) {
    const crumbs = remotePathCrumbs(input)
    const lastLabel = crumbs.length === 0 ? undefined : crumbs[crumbs.length - 1].label
    const actual = workspaceNameFromPath(input)
    check(`the name matches the last crumb of ${show(input)}`, actual === lastLabel && actual !== '',
      `input=${show(input)} lastCrumb=${show(lastLabel)} name=${show(actual)}`)
  }
}

// ---------------------------------------------------------------------------
console.log('\n[RemoteWorkspaceDialog: the manual/automatic switch]')

{
  const dialog = sliceOf('RemoteWorkspaceDialog')

  check('the name starts empty (auto mode owes its first value to a listing)',
    dialog.includes("const [name, setName] = React.useState('')"))
  check('manual/automatic is a ref, not state (the loadDir closure would read a stale value)',
    dialog.includes('const nameManualRef = React.useRef(false)'),
    'nameManualRef must be a ref initialized to false — automatic mode')

  // -------------------------------------------------------------------
  // 自动填名点：必须在 loadDir 体内、必须晚于 seq 守卫。
  const loadDirStart = dialog.indexOf('const loadDir = React.useCallback(async (target) => {')
  check('the dialog defines loadDir', loadDirStart > 0)
  const loadDirEnd = loadDirStart < 0 ? -1 : dialog.indexOf('}, [alias])', loadDirStart)
  check('loadDir closes on its [alias] dependency list', loadDirEnd > loadDirStart,
    `start@${loadDirStart} end@${loadDirEnd}`)
  const loadDirBody = loadDirStart < 0 ? '' : dialog.slice(loadDirStart, loadDirEnd < 0 ? undefined : loadDirEnd)

  const seqGuardAt = loadDirBody.indexOf('if (seq !== loadSeq.current) return')
  const fillAt = loadDirBody.indexOf('setName(workspaceNameFromPath(')
  const manualGuardAt = loadDirBody.indexOf('if (!nameManualRef.current)')

  check('the auto-fill call lives inside loadDir', fillAt > 0, `fill@${fillAt}`)
  check('the auto-fill call comes after the seq guard (a stale listing cannot rename the workspace)',
    seqGuardAt > 0 && fillAt > seqGuardAt, `seqGuard@${seqGuardAt} fill@${fillAt}`)
  check('the auto-fill call is protected by the "not manual" guard',
    manualGuardAt > 0 && fillAt > manualGuardAt, `manualGuard@${manualGuardAt} fill@${fillAt}`)

  // 「非手动」保护 + 回显优先 + 只有字符串才改名，三件事在同一个语句块里。
  check('the guarded block prefers the echoed data.path and falls back to the requested target',
    /if \(!nameManualRef\.current\) \{\n(?:\s*\/\/[^\n]*\n)*\s*const listedPath = typeof data\.path === 'string' && data\.path !== '' \? data\.path : target/u.test(dialog))
  check('the guarded block only renames for a string target (a null SSH login-dir listing keeps the name)',
    /if \(typeof listedPath === 'string'\) setName\(workspaceNameFromPath\(listedPath\)\)/u.test(dialog))
  check('the guarded block closes right after the fill (no later statement escapes it)',
    /setName\(workspaceNameFromPath\(listedPath\)\)\n\s*\}/u.test(dialog))

  // 失败分支绝不改名：错误信息与重试按钮都在，名称保持原样。
  const catchAt = loadDirBody.indexOf('} catch (err) {')
  const finallyAt = catchAt < 0 ? -1 : loadDirBody.indexOf('} finally {', catchAt)
  check('loadDir keeps a catch and a finally', catchAt > 0 && finallyAt > catchAt,
    `catch@${catchAt} finally@${finallyAt}`)
  const catchBody = catchAt < 0 || finallyAt < 0 ? '' : loadDirBody.slice(catchAt, finallyAt)
  check('the failure branch never renames the workspace',
    !catchBody.includes('workspaceNameFromPath') && !catchBody.includes('setName('),
    catchBody.trim().split('\n')[0])

  // 全对话框只有一个自动填名点：多一个就可能绕过上面任何一条保护。
  const fillCalls = (dialog.match(/setName\(workspaceNameFromPath\(/gu) ?? []).length
  check('there is exactly one auto-fill call site', fillCalls === 1, `${fillCalls} call site(s)`)

  // -------------------------------------------------------------------
  // onChange：同名 state 一起更新手动标志，trim 后为空即交还自动模式。
  const nameFieldAt = dialog.indexOf("placeholder: t('remote.namePlaceholder')")
  const onChangeAt = nameFieldAt < 0 ? -1 : dialog.indexOf('onChange: (e) => {', nameFieldAt)
  const hostSelectAt = onChangeAt < 0 ? dialog.indexOf("value: alias,\n", 0) : dialog.indexOf('value: alias,', onChangeAt)
  check('the name input has its own onChange handler',
    nameFieldAt > 0 && onChangeAt > nameFieldAt && (hostSelectAt < 0 || onChangeAt < hostSelectAt),
    `field@${nameFieldAt} onChange@${onChangeAt} hostSelect@${hostSelectAt}`)
  check('that handler writes the name state and the manual flag together',
    /onChange: \(e\) => \{\n\s*setName\(e\.target\.value\)\n\s*nameManualRef\.current = e\.target\.value\.trim\(\) !== ''\n\s*\},/u.test(dialog))
  check('whitespace-only input does not count as taking over (trim keeps auto mode reachable)',
    dialog.includes("nameManualRef.current = e.target.value.trim() !== ''"))
  // 清空输入框 = 交还自动模式：手动标志必须是一次「比较」的结果（trim 后为空
  // 就是 false），不能写成置 true 的闩锁——闩锁会让用户清空后再切目录时名称
  // 永远停在空串。
  check('the flag is derived, never latched to true',
    !/nameManualRef\.current = true/u.test(dialog),
    'nameManualRef must be assigned the trim() comparison')
}

// ---------------------------------------------------------------------------
console.log('\n[RemoteWorkspaceDialog: the auto value actually ships]')

{
  const dialog = sliceOf('RemoteWorkspaceDialog')

  // 自动填出来的名称必须被创建请求真正带走，否则填了也白填。
  check('the create POST sends the (possibly auto-filled) name as the title',
    /title: name\.trim\(\), register: true/u.test(dialog))

  // 三个「切换文件夹」入口都走 loadDir：目录项、面包屑、主机/默认目录变化。
  check('clicking a directory navigates through loadDir (one auto-fill trigger)',
    /loadDir\(path === '\/' \? `\/\$\{entry\.name\}` : `\$\{path\}\/\$\{entry\.name\}`\)/u.test(dialog))
  check('the breadcrumb navigates through loadDir (another trigger)',
    dialog.includes('onNavigate: loadDir'))
  check('switching host or default directory re-lists through loadDir',
    /React\.useEffect\(\(\) => \{ loadDir\(typeof defaultPath === 'string' && defaultPath !== '' \? defaultPath : null\) \}/u.test(dialog))
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
