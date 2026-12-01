/**
 * The workspace ⋯ menu injection: append-only, marker-guarded, degrade-safe.
 *
 * The menu itself belongs to DSH (`portal: true`, a `div[role="menu"]` on
 * `body`), and other plugins inject their own rows into it (ao-local's archive /
 * pin / quick-search / copy-path, better-sidebar's standalone-workspace item).
 * Our one non-negotiable contract is therefore APPEND ONLY: our block goes last,
 * nothing already in the menu is touched, and a marker attribute makes a second
 * injection impossible. Two more follow from that:
 *
 *   - a changed core aria template simply stops matching, and the native menu
 *     stays exactly as it was (one item missing, never a broken page);
 *   - the injected block still needs the menu clamped back into the viewport,
 *     because the core sized the card before the block existed.
 *
 * No browser and no bundler: the floating section is sliced out of
 * `lib/client.js` and driven against a minimal DOM double, so the click path,
 * the mutation path and the submenu rendering all run for real. The one part
 * that is pinned instead of run is `FloatingAddDialog`'s writability guard —
 * that dialog is React-driven, so its wiring is read from the same slice.
 *
 * Run: node tests/floating-menu-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) { passed += 1; console.log(`  PASS  ${label}`) } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== floating menu smoke ===\n')

// ---------------------------------------------------------------------------
// Minimal DOM double. Only what the floating section actually touches: element
// and text nodes, attributes, class names, textContent, the handful of selectors
// it queries, event listeners, and a MutationObserver that records appended /
// removed children.
// ---------------------------------------------------------------------------

const mutationQueue = []
const observers = []

class StubNode {
  constructor (tag, nodeType = 1) {
    this.tagName = String(tag).toUpperCase()
    this.nodeType = nodeType
    this.attributes = new Map()
    this.childNodes = []
    this.parentNode = null
    this.style = {}
    this.listeners = new Map()
    this.__text = ''
    this.__rect = null
    this.__innerHTML = ''
  }

  get children () { return this.childNodes.filter(node => node.nodeType === 1) }
  get firstChild () { return this.childNodes[0] ?? null }
  get firstElementChild () { return this.children[0] ?? null }
  get lastChild () { return this.childNodes[this.childNodes.length - 1] ?? null }
  get nextElementSibling () {
    if (this.parentNode === null) return null
    const siblings = this.parentNode.children
    const index = siblings.indexOf(this)
    return index < 0 ? null : siblings[index + 1] ?? null
  }
  get nextSibling () {
    if (this.parentNode === null) return null
    const index = this.parentNode.childNodes.indexOf(this)
    return index < 0 ? null : this.parentNode.childNodes[index + 1] ?? null
  }
  get parentElement () { return this.parentNode !== null && this.parentNode.nodeType === 1 ? this.parentNode : null }
  get isConnected () {
    let node = this
    while (node !== null) {
      if (node === documentDouble.body) return true
      node = node.parentNode
    }
    return false
  }

  get className () { return this.getAttribute('class') ?? '' }
  set className (value) { this.setAttribute('class', value) }

  get dataset () {
    const node = this
    return new Proxy({}, {
      get (_target, prop) { return node.getAttribute(`data-${String(prop).replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`) ?? undefined },
      set (_target, prop, value) {
        node.setAttribute(`data-${String(prop).replace(/[A-Z]/g, letter => `-${letter.toLowerCase()}`)}`, value)
        return true
      },
    })
  }

  get textContent () {
    if (this.nodeType === 3) return this.__text
    return this.childNodes.map(node => node.textContent).join('')
  }

  set textContent (value) {
    for (const child of this.childNodes) child.parentNode = null
    this.childNodes = []
    if (value !== undefined && value !== null && String(value) !== '') {
      const text = new StubNode('#text', 3)
      text.__text = String(value)
      text.parentNode = this
      this.childNodes.push(text)
    }
  }

  set innerHTML (value) { this.__innerHTML = String(value) }
  get innerHTML () { return this.__innerHTML }

  setAttribute (name, value) { this.attributes.set(String(name), String(value)) }
  getAttribute (name) { return this.attributes.has(String(name)) ? this.attributes.get(String(name)) : null }
  hasAttribute (name) { return this.attributes.has(String(name)) }
  removeAttribute (name) { this.attributes.delete(String(name)) }

  appendChild (child) {
    child.parentNode = this
    this.childNodes.push(child)
    mutationQueue.push({ type: 'childList', target: this, addedNodes: [child], removedNodes: [] })
    return child
  }

  insertBefore (child, reference) {
    child.parentNode = this
    const index = reference === null || reference === undefined ? -1 : this.childNodes.indexOf(reference)
    if (index < 0) this.childNodes.push(child)
    else this.childNodes.splice(index, 0, child)
    mutationQueue.push({ type: 'childList', target: this, addedNodes: [child], removedNodes: [] })
    return child
  }

  removeChild (child) {
    const index = this.childNodes.indexOf(child)
    if (index >= 0) this.childNodes.splice(index, 1)
    child.parentNode = null
    mutationQueue.push({ type: 'childList', target: this, addedNodes: [], removedNodes: [child] })
    return child
  }

  remove () {
    if (this.parentNode !== null) this.parentNode.removeChild(this)
  }

  append (...nodes) { for (const node of nodes) this.appendChild(node) }

  addEventListener (type, handler, options) {
    const capture = options === true || options?.capture === true
    const key = `${type}:${capture ? 1 : 0}`
    if (!this.listeners.has(key)) this.listeners.set(key, new Set())
    this.listeners.get(key).add(handler)
  }

  removeEventListener (type, handler, options) {
    const capture = options === true || options?.capture === true
    const key = `${type}:${capture ? 1 : 0}`
    this.listeners.get(key)?.delete(handler)
  }

  listenersFor (type) {
    return [
      ...(this.listeners.get(`${type}:1`) ?? []),
      ...(this.listeners.get(`${type}:0`) ?? []),
    ]
  }

  closest (selector) {
    let node = this
    while (node !== null && node.nodeType === 1) {
      if (matchesSelector(node, selector)) return node
      node = node.parentNode
    }
    return null
  }

  contains (node) {
    let current = node
    while (current !== null) {
      if (current === this) return true
      current = current.parentNode
    }
    return false
  }

  matches (selector) { return matchesSelector(this, selector) }

  querySelector (selector) { return queryAll(this, selector)[0] ?? null }
  querySelectorAll (selector) { return queryAll(this, selector) }

  getBoundingClientRect () {
    return this.__rect ?? { top: 0, left: 0, right: 200, bottom: 100, width: 200, height: 100, x: 0, y: 0 }
  }

  focus () {}
  click () { dispatch(this, 'click', {}) }
}

function matchesSelector (element, selector) {
  if (typeof selector !== 'string' || element.nodeType !== 1) return false
  const compound = selector.trim()
  if (compound === '') return false
  const negative = /:not\(([^)]*)\)/.exec(compound)
  if (negative !== null) {
    const positive = compound.replace(negative[0], '')
    if (matchesSelector(element, negative[1])) return false
    return positive === '' ? true : matchesSelector(element, positive)
  }
  const tagMatch = /^([a-zA-Z][\w-]*)/.exec(compound)
  if (tagMatch !== null && element.tagName !== tagMatch[1].toUpperCase()) return false
  const tokenRe = /(\.[\w-]+)|(\[[^\]]+\])/g
  let token
  while ((token = tokenRe.exec(compound)) !== null) {
    if (token[1] !== undefined) {
      const wanted = token[1].slice(1)
      if (!String(element.getAttribute('class') ?? '').split(/\s+/).includes(wanted)) return false
      continue
    }
    const spec = token[2].slice(1, -1)
    const parsed = /^([\w-]+)(?:([*^$]?)=["']?([^"']*)["']?)?$/.exec(spec)
    if (parsed === null) return false
    const [, name, rawOperator, value] = parsed
    const actual = element.getAttribute(name)
    if (actual === null) return false
    // An empty operator group means plain `=`; only a really absent group means
    // "attribute exists", which the parser can never produce here.
    const operator = rawOperator === '' ? '=' : rawOperator
    if (operator === undefined) continue
    if (operator === '=' && actual !== value) return false
    if (operator === '*' && !actual.includes(value)) return false
    if (operator === '^' && !actual.startsWith(value)) return false
  }
  return true
}

/** Descendant selector chains only (what the floating code uses). */
function queryAll (root, selector) {
  const parts = []
  let depth = 0
  let current = ''
  for (const char of selector.trim()) {
    if (char === '[') depth += 1
    if (char === ']') depth -= 1
    if (char === ' ' && depth === 0) {
      if (current !== '') { parts.push(current); current = '' }
      continue
    }
    current += char
  }
  if (current !== '') parts.push(current)
  const results = []
  const walk = (node) => {
    for (const child of node.children) {
      if (matchesSelector(child, parts[parts.length - 1])) {
        let ancestor = child.parentNode
        let index = parts.length - 2
        while (index >= 0 && ancestor !== null) {
          if (matchesSelector(ancestor, parts[index])) index -= 1
          ancestor = ancestor.parentNode
        }
        if (index < 0) results.push(child)
      }
      walk(child)
    }
  }
  walk(root)
  return results
}

class MutationObserverStub {
  constructor (callback) {
    this.callback = callback
    this.targets = []
  }

  observe (target) { this.targets = [target]; observers.push(this) }
  disconnect () { this.targets = [] }
}

function flushMutations () {
  if (mutationQueue.length === 0) return
  const records = mutationQueue.splice(0, mutationQueue.length)
  for (const observer of observers) {
    if (observer.targets.length > 0) observer.callback(records)
  }
  // Callbacks may have caused new mutations (our own decoration); deliver once.
  if (mutationQueue.length > 0) flushMutations()
}

function dispatch (target, type, extra) {
  const event = {
    type,
    target,
    __stopped: false,
    stopPropagation () { this.__stopped = true },
    preventDefault () {},
    ...extra,
  }
  for (const handler of documentDouble.listenersFor(type).filter(handler => documentDouble.__capture.has(handler))) {
    handler(event)
  }
  let node = target
  while (node !== null && !event.__stopped) {
    for (const handler of node.listenersFor(type)) {
      if (documentDouble.__capture.has(handler)) continue
      handler(event)
    }
    node = node.parentNode
  }
  if (!event.__stopped) {
    for (const handler of documentDouble.listenersFor(type)) {
      if (!documentDouble.__capture.has(handler)) handler(event)
    }
  }
  return event
}

// Document double ----------------------------------------------------------
const documentDouble = new StubNode('#document', 9)
documentDouble.body = new StubNode('body', 1)
documentDouble.head = new StubNode('head', 1)
documentDouble.body.parentNode = documentDouble
documentDouble.head.parentNode = documentDouble
documentDouble.__capture = new WeakSet()
documentDouble.createElement = (tag) => new StubNode(tag)
documentDouble.createElementNS = (_ns, tag) => new StubNode(tag)
documentDouble.createTextNode = (text) => {
  const node = new StubNode('#text', 3)
  node.__text = String(text)
  return node
}
const realAdd = documentDouble.addEventListener.bind(documentDouble)
documentDouble.addEventListener = (type, handler, options) => {
  const capture = options === true || options?.capture === true
  if (capture) documentDouble.__capture.add(handler)
  realAdd(type, handler, options)
}
documentDouble.querySelector = (selector) => queryAll(documentDouble.body, selector)[0] ?? null
documentDouble.querySelectorAll = (selector) => queryAll(documentDouble.body, selector)

const windowDouble = {
  innerWidth: 1024,
  innerHeight: 800,
  requestAnimationFrame: (callback) => { callback(); return 1 },
}

// The submenu is fixed-positioned, so the client closes it on any scroll (and
// on resize). The double records those listeners so the closure can be driven
// and the teardown verified.
const windowListeners = new Map()
windowDouble.addEventListener = (type, handler, options) => {
  const capture = options === true || options?.capture === true
  const key = `${type}:${capture ? 1 : 0}`
  if (!windowListeners.has(key)) windowListeners.set(key, new Set())
  windowListeners.get(key).add(handler)
}
windowDouble.removeEventListener = (type, handler, options) => {
  const capture = options === true || options?.capture === true
  windowListeners.get(`${type}:${capture ? 1 : 0}`)?.delete(handler)
}
windowDouble.listenersFor = (type) => [
  ...(windowListeners.get(`${type}:1`) ?? []),
  ...(windowListeners.get(`${type}:0`) ?? []),
]
windowDouble.listenerKeys = () => [...windowListeners.keys()]
windowDouble.dispatch = (type) => {
  const event = { type, target: windowDouble }
  for (const handler of windowDouble.listenersFor(type)) handler(event)
  return event
}

// A localStorage double: real map semantics plus switches that make reads /
// writes throw, so the entry cache's silent-ignore contract is driven for real
// (privacy mode, quota) instead of being assumed.
class LocalStorageDouble {
  constructor () { this.map = new Map(); this.failReads = false; this.failWrites = false }

  getItem (key) {
    if (this.failReads) throw new Error('storage denied')
    return this.map.has(String(key)) ? this.map.get(String(key)) : null
  }

  setItem (key, value) {
    if (this.failWrites) throw new Error('quota exceeded')
    this.map.set(String(key), String(value))
  }
}
windowDouble.localStorage = new LocalStorageDouble()

// ---------------------------------------------------------------------------
// Slice the floating section out of the real bundle and give it its neighbours.
// ---------------------------------------------------------------------------
const source = readFileSync(path.join(pluginRoot, 'lib/client.js'), 'utf8')
const blockStart = source.indexOf('    const FLOAT_ITEM_ATTR =')
const blockEnd = source.indexOf('    // =========================================================================\n    // Composer file bridge', blockStart)
if (blockStart < 0 || blockEnd < 0) throw new Error('client.js lost the floating section')
const floatingSource = source.slice(blockStart, blockEnd)

const floatingPayload = { items: [] }
const fetchCalls = []
const API_STUB = {
  floatingList: '/api/dsh-ssh-workspace/floating/list',
  floatingSave: '/api/dsh-ssh-workspace/floating/save',
  floatingUpdate: '/api/dsh-ssh-workspace/floating/update',
  floatingDelete: '/api/dsh-ssh-workspace/floating/delete',
  floatingReorder: '/api/dsh-ssh-workspace/floating/reorder',
  mount: '/api/dsh-ssh-workspace/mount',
  hosts: '/api/dsh-ssh-workspace/hosts',
  ls: '/api/dsh-ssh-workspace/ls',
  test: '/api/dsh-ssh-workspace/test',
}

async function fetchJson (url) {
  fetchCalls.push(url)
  if (url.startsWith(API_STUB.floatingList)) return floatingPayload
  return {}
}

const translations = {
  'float.menuLabel': 'SSH 远程工作区',
  'float.subEmpty': 'empty',
  'float.subEmptyHint': 'empty hint',
  'float.add': 'add…',
  'float.manage': 'manage…',
  'float.stateFloating': '浮动中',
  'float.stateMounted': '已挂载',
  'float.stateUnmounted': '未挂载',
  'float.hostMissing': '主机缺失',
  'float.badge': '浮动',
  'float.cardClose': 'close',
}
function translate (key) { return translations[key] ?? key }
function notifyUser () {}
const remoteMarksStub = { titles: new Set() }
const lastStatusStub = []

const factory = new Function(
  'document', 'window', 'React', 'translate', 'notifyUser', 'fetchJson', 'API',
  'remoteMarks', 'lastStatusWorkspaces', 'mutationTouchesMarks', 'lastStatusWorkspacesSet',
  'setTimeout', 'clearTimeout', 'KeyboardEvent', 'MutationObserver', 'console',
  `${floatingSource}
  return { installFloatingMenu, installFloatingWorkspaces, refreshFloatingEntries, floatingStore,
    renderFloatingSubmenu, selectFloatingEntry, enterFloating, exitFloating,
    positionFloatingSubmenu, pointerInFloatingSubmenuZone, SUBMENU_SAFE_MARGIN,
    floatingState: () => floatingActive }
`,
)

const floating = factory(
  documentDouble,
  windowDouble,
  {},
  translate,
  notifyUser,
  fetchJson,
  API_STUB,
  remoteMarksStub,
  lastStatusStub,
  () => true,
  lastStatusStub,
  setTimeout,
  clearTimeout,
  function KeyboardEvent (type, init) { return { type, ...init } },
  MutationObserverStub,
  console,
)

const flush = async () => {
  await new Promise(resolve => setTimeout(resolve, 0))
  flushMutations()
  await new Promise(resolve => setTimeout(resolve, 0))
}

// The close judgement uses the real 220ms grace period (the value is pinned
// below, not changed by the tests). Waiting past it — instead of replacing
// setTimeout with a fake clock — keeps the timers, the pointer bookkeeping and
// the rect measurement running exactly as production does.
const CLOSE_GRACE_WAIT = 260
const pastCloseGrace = () => new Promise(resolve => setTimeout(resolve, CLOSE_GRACE_WAIT))

// A real pointermove anywhere on the page. The client tracks it in the
// document capture phase, which the double dispatches for real.
const dispatchPointerMove = (x, y) =>
  dispatch(documentDouble.body, 'pointermove', { clientX: x, clientY: y })

// ---------------------------------------------------------------------------
// The sidebar: one real workspace row with its ⋯ trigger, plus a second row.
// ---------------------------------------------------------------------------
function buildSidebar () {
  const treeBody = documentDouble.createElement('div')
  treeBody.setAttribute('class', 'treeBody')
  const tree = documentDouble.createElement('div')
  tree.setAttribute('role', 'tree')
  treeBody.appendChild(tree)
  documentDouble.body.appendChild(treeBody)
  const rows = {}
  for (const [id, title] of [['w-parent', 'Proj'], ['w-other', 'Other']]) {
    const row = documentDouble.createElement('div')
    row.setAttribute('data-row-key', `workspace:${id}`)
    row.setAttribute('role', 'treeitem')
    const label = documentDouble.createElement('span')
    label.textContent = title
    const actions = documentDouble.createElement('button')
    actions.setAttribute('aria-label', `工作区“${title}”的操作`)
    row.append(label, actions)
    tree.appendChild(row)
    rows[id] = { row, actions }
  }
  return { treeBody, tree, rows }
}

function buildMenu (existingLabels = ['重命名', '删除工作区']) {
  const menu = documentDouble.createElement('div')
  menu.setAttribute('role', 'menu')
  const viewport = documentDouble.createElement('div')
  viewport.setAttribute('class', '_viewport_abc123')
  for (const label of existingLabels) {
    const item = documentDouble.createElement('button')
    item.setAttribute('role', 'menuitem')
    const icon = documentDouble.createElement('span')
    const text = documentDouble.createElement('span')
    text.textContent = label
    item.append(icon, text)
    viewport.appendChild(item)
  }
  menu.appendChild(viewport)
  return { menu, viewport }
}

const disposers = []
const { treeBody, tree, rows } = buildSidebar()
const menuDispose = floating.installFloatingMenu()
disposers.push(menuDispose)

// Seed the configured floating entries for the parent project.
floatingPayload.items = [
  {
    id: 'f1', parentId: 'w-parent', parentPath: 'ssh://box/p', alias: 'box',
    remotePath: '/srv/alpha', workspacePath: 'ssh://box/srv/alpha', title: 'alpha · box',
    hostAddr: 'u@box.example', hostTarget: 'box.example',
    mounted: true, registered: true, hostMissing: false, parentMissing: false,
  },
  {
    id: 'f2', parentId: 'w-parent', alias: 'ghost', remotePath: '/srv/x',
    workspacePath: 'ssh://ghost/srv/x', title: 'x · ghost', hostAddr: undefined,
    mounted: false, registered: false, hostMissing: true, parentMissing: false,
  },
]

// ---------------------------------------------------------------------------
console.log('[capture: only the workspace ⋯ anchor arms the injection]')

{
  // A click on something unrelated must not arm anything.
  dispatch(documentDouble.createElement('div'), 'click', {})
  const { menu, viewport } = buildMenu()
  documentDouble.body.appendChild(menu)
  await flush()
  check('an unrelated click injects nothing', viewport.querySelector('[data-sshwsp-float-item]') === null)
  menu.remove()

  // The ungrouped bucket has no workspace id: skipped, menu stays untouched.
  const bucket = documentDouble.createElement('div')
  bucket.setAttribute('data-row-key', 'workspace:')
  const bucketButton = documentDouble.createElement('button')
  bucketButton.setAttribute('aria-label', '工作区“未分组”的操作')
  bucket.appendChild(bucketButton)
  documentDouble.body.appendChild(bucket)
  dispatch(bucketButton, 'click', {})
  const ungrouped = buildMenu()
  documentDouble.body.appendChild(ungrouped.menu)
  await flush()
  check('the ungrouped bucket is skipped (no id to hang entries on)',
    ungrouped.viewport.querySelector('[data-sshwsp-float-item]') === null)
  ungrouped.menu.remove()
  bucket.remove()
}

console.log('\n[injection appends after every existing item]')

{
  const anchor = rows['w-parent'].actions
  dispatch(anchor, 'click', {})
  const { menu, viewport } = buildMenu()
  documentDouble.body.appendChild(menu)
  await flush()

  const existing = [...viewport.children].filter(child => child.getAttribute('role') === 'menuitem')
  check('the menu still carries its original rows',
    existing.length === 2 && existing[0].textContent === '重命名' && existing[1].textContent === '删除工作区',
    JSON.stringify(existing.map(item => item.textContent)))
  const wrap = viewport.querySelector('[data-sshwsp-float-item]')
  check('our block was injected', wrap !== null)
  check('our block is the LAST child (nothing appended after it)', viewport.lastChild === wrap)
  check('the injected row is a real menu item', wrap.querySelector('[role="menuitem"]') !== null)
  check('the injected row is labelled with the locale string',
    wrap.querySelector('[role="menuitem"]').textContent.includes('SSH 远程工作区'),
    wrap.querySelector('[role="menuitem"]').textContent)
  check('the injected row is keyboard-reachable through the menu\'s own roving focus',
    wrap.querySelector('[role="menuitem"]').getAttribute('aria-haspopup') === 'menu')

  const existingBeforeWrap = [...viewport.children].filter(child => child !== wrap && child.getAttribute('role') === 'menuitem')
  check('no existing item was removed, moved or reordered',
    JSON.stringify(existingBeforeWrap.map(item => item.textContent)) === JSON.stringify(['重命名', '删除工作区']))

  const countBefore = viewport.querySelectorAll('[data-sshwsp-float-item]').length
  // The menu mutating again must not double-inject.
  const noise = documentDouble.createElement('span')
  viewport.appendChild(noise)
  await flush()
  check('the marker prevents a second injection',
    viewport.querySelectorAll('[data-sshwsp-float-item]').length === countBefore,
    String(viewport.querySelectorAll('[data-sshwsp-float-item]').length))

  console.log('\n[submenu: one row per configured remote, plus the actions]')
  const topButton = wrap.querySelector('[role="menuitem"]')
  dispatch(topButton, 'click', {})
  await flush()
  const sub = wrap.querySelector('[data-sshwsp-float-submenu]')
  check('a nested menu opened', sub !== null && sub.hasAttribute('data-sshwsp-float-open'))
  check('the submenu is a nested role=menu', sub.getAttribute('role') === 'menu')
  check('the submenu container carries the sshwsp-fsub class (the CSS positions, hides, flips and bridges on it)',
    sub !== null && sub.className === 'sshwsp-fsub', sub === null ? 'no submenu' : sub.className)
  check('...and the class is pinned at the creation site (source contract)',
    floatingSource.includes("sub.className = 'sshwsp-fsub'"),
    "sub.className = 'sshwsp-fsub' missing from the floating section")
  const entryRows = [...sub.querySelectorAll('[role="menuitem"]')].filter(button => button.className === 'sshwsp-fitem')
  const texts = entryRows.map(button => button.textContent)
  check('the configured entries are listed with their generated names',
    texts.some(text => text.includes('alpha · box')) && texts.some(text => text.includes('x · ghost')),
    JSON.stringify(texts))
  check('each entry carries its host address as alias@host',
    texts.some(text => text.includes('box@box.example')), JSON.stringify(texts))
  check('a mounted entry is labelled mounted', texts.some(text => text.includes('已挂载')), JSON.stringify(texts))
  check('a missing host is labelled as such', texts.some(text => text.includes('主机缺失')), JSON.stringify(texts))
  check('the add action is present', texts.some(text => text.includes('add…')), JSON.stringify(texts))
  check('the manage action is present', texts.some(text => text.includes('manage…')), JSON.stringify(texts))
  check('the exit action is absent from the submenu', !texts.some(text => text.includes('exit floating')), JSON.stringify(texts))
  check('the entries appear before the separators and actions',
    entryRows[0].textContent.includes('alpha · box'), entryRows[0].textContent)

  console.log('\n[submenu repaints from fresh state]')
  // The list is re-read from the server while the submenu is open (another tab
  // may have mounted or deleted an entry). The repaint must replace the rows,
  // not stack a second copy of them.
  const entriesBefore = sub.querySelectorAll('[role="menuitem"]').length
  const savedItems = floatingPayload.items
  floatingPayload.items = []
  await floating.refreshFloatingEntries()
  const emptyText = sub.textContent
  check('an empty configuration shows the empty state', emptyText.includes('empty'), emptyText)
  check('...and the stale entry rows are gone',
    !emptyText.includes('alpha · box'), emptyText)
  floatingPayload.items = savedItems
  await floating.refreshFloatingEntries()
  check('a later refresh restores the rows without duplicating them',
    sub.querySelectorAll('[role="menuitem"]').length === entriesBefore,
    `${sub.querySelectorAll('[role="menuitem"]').length} vs ${entriesBefore}`)

  console.log('\n[submenu: the floating entry state, and never an exit action]')
  lastStatusStub.push({ id: 'w-alpha', path: 'ssh://box/srv/alpha', title: 'Alpha', sessionIds: ['s1'] })
  floating.enterFloating(floatingPayload.items[0], 'w-alpha')
  // Selecting an entry closes the menu, so the next open repaints from state.
  await floating.refreshFloatingEntries()
  await flush()
  const floatingTexts = [...sub.querySelectorAll('[role="menuitem"]')].map(button => button.textContent)
  check('the entry currently floating is marked as such',
    floatingTexts.some(text => text.includes('浮动中')), JSON.stringify(floatingTexts))
  check('no exit action even while floating (the row was removed from the submenu)',
    !floatingTexts.some(text => text.includes('exit floating')), JSON.stringify(floatingTexts))
  floating.exitFloating()
  lastStatusStub.length = 0
  await floating.refreshFloatingEntries()
  await flush()
  const afterExit = [...sub.querySelectorAll('[role="menuitem"]')].map(button => button.textContent)
  check('still no exit action after floating is left',
    !afterExit.some(text => text.includes('exit floating')), JSON.stringify(afterExit))

  console.log('\n[submenu: hover opens and a sibling row closes]')
  // Close it, then open by hovering the injected row (core submenu semantics).
  dispatch(documentDouble.body, 'keydown', { key: 'Escape' })
  check('Escape left it closed', !sub.hasAttribute('data-sshwsp-float-open'))
  dispatch(topButton, 'mouseover', {})
  check('hovering the injected row opens the submenu', sub.hasAttribute('data-sshwsp-float-open'))
  // Hovering an unrelated row of the same menu closes it (core parity).
  const existingItem = menu.querySelector('[role="menuitem"]')
  dispatch(existingItem, 'mouseover', {})
  check('hovering another menu row closes our submenu', !sub.hasAttribute('data-sshwsp-float-open'))
  dispatch(topButton, 'click', {})
  check('the click fallback still opens it', sub.hasAttribute('data-sshwsp-float-open'))

  console.log('\n[submenu: keyboard / pointer dismissal]')
  dispatch(documentDouble.body, 'keydown', { key: 'Escape' })
  check('Escape closes the submenu but leaves the native menu alone',
    !sub.hasAttribute('data-sshwsp-float-open') && menu.isConnected)

  // Reopen and close by clicking outside.
  dispatch(topButton, 'click', {})
  dispatch(documentDouble.createElement('div'), 'pointerdown', {})
  check('a pointerdown outside closes the submenu', !sub.hasAttribute('data-sshwsp-float-open'))
  menu.remove()
  await flush()
}

// ---------------------------------------------------------------------------
console.log('\n[viewport clamp after the menu grew]')

{
  const anchor = rows['w-parent'].actions
  dispatch(anchor, 'click', {})
  const { menu } = buildMenu()
  menu.__rect = { top: 700, left: 0, right: 300, bottom: 900, width: 300, height: 200 }
  documentDouble.body.appendChild(menu)
  await flush()
  // overflow = 900 - (800 - 12) = 112 -> top = 700 - 112 = 588
  check('the taller menu is pulled back into the viewport (12px margin)',
    menu.style.top === '588px', String(menu.style.top))
  menu.remove()
  await flush()
}

// ---------------------------------------------------------------------------
console.log('\n[submenu: fixed viewport placement from the entry row rect]')

{
  // Regression for "the injected submenu is entirely invisible": the card was
  // absolutely positioned to the right of the row, so the core menu viewport's
  // overflow:auto (the core `scrollable` class) clipped it away entirely. It is
  // now position:fixed and placed in JS from the row's rect. The CSS half is
  // pinned from source (a DOM double has no style engine); the coordinate math
  // and the scroll/resize drift guards run for real.
  const baseRule = /\[data-sshwsp-float-item\] \.sshwsp-fsub \{([^}]*)\}/.exec(source)
  check('the submenu rule is position: fixed',
    baseRule !== null && baseRule[1].includes('position: fixed'),
    baseRule === null ? 'rule not found' : baseRule[1])
  check('...and no longer carries the absolute offsets that were clipped away',
    baseRule !== null &&
      !baseRule[1].includes('left: calc(100% + 10px)') && !baseRule[1].includes('bottom: -4px'),
    baseRule === null ? 'rule not found' : baseRule[1])
  check('...and stacks above the core portal menu (z-index 1200 vs the portal 1100)',
    baseRule !== null && baseRule[1].includes('z-index: 1200'),
    baseRule === null ? 'rule not found' : baseRule[1])
  const flipRule = /\[data-sshwsp-float-item\] \.sshwsp-fsub\[data-sshwsp-float-flip\] \{([^}]*)\}/.exec(source)
  check('the flip rule only clears the old absolute offsets (JS owns left/top)',
    flipRule !== null &&
      !flipRule[1].includes('calc(100% + 10px)') && !flipRule[1].includes('top: -4px'),
    flipRule === null ? 'flip rule not found' : flipRule[1])

  dispatch(rows['w-parent'].actions, 'click', {})
  const { menu, viewport } = buildMenu()
  documentDouble.body.appendChild(menu)
  await flush()
  const wrap = viewport.querySelector('[data-sshwsp-float-item]')
  const sub = wrap.querySelector('[data-sshwsp-float-submenu]')
  const holder = sub.parentNode
  check('the submenu stays a DOM child of the entry row (hover / pointerdown / teardown depend on it)',
    holder !== null && holder.className.split(/\s+/).includes('sshwsp-frow') &&
      holder.querySelector('[data-sshwsp-float-submenu]') === sub && holder.contains(sub),
    holder === null ? 'no parent' : holder.className)
  check('a height-changing repaint re-places the open card (the fixed top measures the new height)',
    floatingSource.includes('positionFloatingSubmenu(floatingSubmenu.holder, sub)'))

  // Default: right of the row, bottom aligned. Window is 1024 × 800.
  holder.__rect = { top: 300, left: 100, right: 196, bottom: 500, width: 96, height: 200, x: 100, y: 300 }
  sub.__rect = { top: 0, left: 0, right: 200, bottom: 150, width: 200, height: 150, x: 0, y: 0 }
  floating.positionFloatingSubmenu(holder, sub)
  check('default placement is right of the row, bottom aligned (viewport coordinates)',
    sub.style.left === '206px' && sub.style.top === '354px' &&
      !sub.hasAttribute('data-sshwsp-float-flip'),
    JSON.stringify({ left: sub.style.left, top: sub.style.top, flip: sub.hasAttribute('data-sshwsp-float-flip') }))

  // Right-edge overflow: 1000 + 10 = 1010, and 1010 + 200 > 1024 - 8, so the
  // card flips to the row's left: 900 - 200 - 10 = 690.
  holder.__rect = { top: 300, left: 900, right: 1000, bottom: 500, width: 100, height: 200, x: 900, y: 300 }
  floating.positionFloatingSubmenu(holder, sub)
  check('a right-edge overflow flips the card to the left of the row',
    sub.style.left === '690px' && sub.hasAttribute('data-sshwsp-float-flip'),
    JSON.stringify({ left: sub.style.left, flip: sub.hasAttribute('data-sshwsp-float-flip') }))

  // Extreme narrow window: neither side fits, so the card is pinned to the
  // viewport margins instead of hanging outside it.
  windowDouble.innerWidth = 240
  windowDouble.innerHeight = 160
  holder.__rect = { top: 100, left: 0, right: 100, bottom: 120, width: 100, height: 20, x: 0, y: 100 }
  floating.positionFloatingSubmenu(holder, sub)
  const narrowLeft = Number.parseFloat(sub.style.left)
  const narrowTop = Number.parseFloat(sub.style.top)
  check('a very narrow viewport still keeps the card clamped inside the viewport',
    Number.isFinite(narrowLeft) && Number.isFinite(narrowTop) &&
      narrowLeft >= 8 && narrowTop >= 8 &&
      narrowLeft <= windowDouble.innerWidth - 8 && narrowTop <= windowDouble.innerHeight - 12,
    JSON.stringify({ left: sub.style.left, top: sub.style.top }))
  windowDouble.innerWidth = 1024
  windowDouble.innerHeight = 800

  console.log('\n[submenu: scroll / resize re-place the fixed card instead of closing it]')
  check('the scroll guard is registered in the capture phase (inner menu scrolling)',
    windowDouble.listenerKeys().includes('scroll:1'),
    windowDouble.listenerKeys().join(','))
  // A fixed card does not follow its row, so a scroll used to CLOSE it — and on
  // a real pointer path any inner-menu scroll therefore made the card vanish
  // while the pointer was travelling toward it. It is now re-placed from the
  // row's current rect (synchronously, no animation), and stays open.
  holder.__rect = { top: 300, left: 100, right: 196, bottom: 500, width: 96, height: 200, x: 100, y: 300 }
  sub.__rect = { top: 354, left: 206, right: 406, bottom: 504, width: 200, height: 150, x: 206, y: 354 }
  dispatch(wrap.querySelector('[role="menuitem"]'), 'click', {})
  check('the card is open before the scroll', sub.hasAttribute('data-sshwsp-float-open'))
  check('...and placed right of the row, bottom aligned (left = row.right + 10)',
    sub.style.left === '206px' && sub.style.top === '354px',
    JSON.stringify({ left: sub.style.left, top: sub.style.top }))
  const leftBeforeScroll = sub.style.left
  const topBeforeScroll = sub.style.top
  holder.__rect = { top: 340, left: 300, right: 396, bottom: 540, width: 96, height: 200, x: 300, y: 340 }
  windowDouble.dispatch('scroll')
  check('a captured scroll leaves the card open (no vanishing mid-scroll)',
    sub.hasAttribute('data-sshwsp-float-open'))
  check('...and re-places it from the row\'s new rect (left 396 + 10, top 540 + 4 - 150)',
    sub.style.left === '406px' && sub.style.top === '394px' && sub.style.left !== leftBeforeScroll,
    JSON.stringify({ left: sub.style.left, top: sub.style.top }))
  holder.__rect = { top: 340, left: 300, right: 396, bottom: 640, width: 96, height: 300, x: 300, y: 340 }
  windowDouble.dispatch('resize')
  check('a window resize keeps it open and re-places it too (top 640 + 4 - 150)',
    sub.hasAttribute('data-sshwsp-float-open') &&
      sub.style.left === '406px' && sub.style.top === '494px' && sub.style.top !== topBeforeScroll,
    JSON.stringify({ left: sub.style.left, top: sub.style.top }))

  menu.remove()
  await flush()
}

// ---------------------------------------------------------------------------
console.log('\n[submenu: hidden hover safety zone across the 10px visual gap]')

{
  // The card keeps a 10px VISUAL gap from its entry row (left = row.right + 10)
  // and every pixel of that gap belongs to the core menu but to neither of our
  // nodes, so a pointer crossing it used to be read as "left the block" (and as
  // "hovered a sibling row" by the menu-level mouseover). The close judgement
  // now uses a HIDDEN 18px zone — 10px gap + 8px slack — that only affects hit
  // testing: no CSS size, no wider hover bridge, the visual gap is untouched.
  check('the hidden margin is 18px (10px visual gap + 8px slack)',
    floating.SUBMENU_SAFE_MARGIN === 18, String(floating.SUBMENU_SAFE_MARGIN))
  check('the visual gap itself is still exactly 10px on both sides',
    floatingSource.includes('left = row.right + 10') &&
      floatingSource.includes('left = row.left - rect.width - 10'),
    'the +10 / -10 placement was changed')
  const bridgeRule = /\[data-sshwsp-float-item\] \.sshwsp-fsub::before \{([^}]*)\}/.exec(source)
  check('...and the hover bridge still spans only that 10px gap (not the slack)',
    bridgeRule !== null && bridgeRule[1].includes('left: -10px') && bridgeRule[1].includes('width: 10px'),
    bridgeRule === null ? 'bridge rule not found' : bridgeRule[1])

  dispatch(rows['w-parent'].actions, 'click', {})
  const { menu, viewport } = buildMenu()
  documentDouble.body.appendChild(menu)
  await flush()
  const wrap = viewport.querySelector('[data-sshwsp-float-item]')
  const sub = wrap.querySelector('[data-sshwsp-float-submenu]')
  const holder = sub.parentNode
  const topButton = wrap.querySelector('[role="menuitem"]')
  // Row: x 100..196, y 300..500. Card, placed right of it: x 206..406, y 354..504.
  holder.__rect = { top: 300, left: 100, right: 196, bottom: 500, width: 96, height: 200, x: 100, y: 300 }
  sub.__rect = { top: 354, left: 206, right: 406, bottom: 504, width: 200, height: 150, x: 206, y: 354 }
  const CLOSE = 'data-sshwsp-float-open'

  // (e) No pointer position was ever reported: the previous behaviour must
  // survive — "no data" is not a reason to pin the card open forever.
  dispatch(topButton, 'click', {})
  check('the card is open (and no pointermove has been reported yet)', sub.hasAttribute(CLOSE))
  check('an unknown pointer position is judged as outside the zone',
    floating.pointerInFloatingSubmenuZone(undefined, undefined, holder, sub) === false &&
      floating.pointerInFloatingSubmenuZone(NaN, 400, holder, sub) === false &&
      floating.pointerInFloatingSubmenuZone(201, null, holder, sub) === false &&
      floating.pointerInFloatingSubmenuZone(201, Infinity, holder, sub) === false)
  dispatch(holder, 'mouseleave', {})
  await pastCloseGrace()
  check('without a known pointer position, the delayed close still fires',
    !sub.hasAttribute(CLOSE))

  // (a) the visual placement is unchanged: left = row.right + 10.
  dispatch(topButton, 'click', {})
  check('the card reopened right of the row at row.right + 10',
    sub.hasAttribute(CLOSE) && sub.style.left === '206px',
    JSON.stringify({ open: sub.hasAttribute(CLOSE), left: sub.style.left }))

  // (b) The pointer rests in the middle of the visual gap (row.right + 5):
  // the delayed close must judge that as "still on the menu".
  check('the middle of the gap is inside the safety zone',
    floating.pointerInFloatingSubmenuZone(201, 400, holder, sub) === true)
  dispatchPointerMove(201, 400)
  dispatch(holder, 'mouseleave', {})
  await pastCloseGrace()
  check('a pointer resting in the 10px gap keeps the card open',
    sub.hasAttribute(CLOSE))

  // (c) The hidden slack past the gap end, and the card's 8px vertical slack.
  check('6px past the gap end (hidden slack) is still inside',
    floating.pointerInFloatingSubmenuZone(212, 400, holder, sub) === true)
  dispatchPointerMove(212, 400)
  dispatch(holder, 'mouseleave', {})
  await pastCloseGrace()
  check('...and a pointer there keeps the card open too', sub.hasAttribute(CLOSE))

  check('the card\'s 8px vertical slack is part of the zone (and 14px above is not)',
    floating.pointerInFloatingSubmenuZone(300, 348, holder, sub) === true &&
      floating.pointerInFloatingSubmenuZone(300, 340, holder, sub) === false)
  dispatchPointerMove(300, 348)
  dispatch(holder, 'mouseleave', {})
  await pastCloseGrace()
  check('...and a pointer just above the card keeps it open', sub.hasAttribute(CLOSE))

  // (d) Outside the zone: the pointermove itself arms the close, and the
  // deadline closes because the pointer is not inside any grown rect.
  check('a point beyond the zone is judged as outside',
    floating.pointerInFloatingSubmenuZone(246, 700, holder, sub) === false)
  dispatchPointerMove(246, 700)
  await pastCloseGrace()
  check('a pointer outside the zone closes the card when the grace period expires',
    !sub.hasAttribute(CLOSE))

  // ...and the same verdict on the mouseleave path.
  dispatch(topButton, 'click', {})
  check('the card reopened', sub.hasAttribute(CLOSE))
  dispatch(holder, 'mouseleave', {})
  await pastCloseGrace()
  check('...a pointer-leave with the pointer outside the zone still closes it',
    !sub.hasAttribute(CLOSE))

  // (f) The menu-level mouseover keeps "hover another row closes it", but a
  // pointer inside the safety zone is not a sibling-row hover.
  const otherRow = menu.querySelector('[role="menuitem"]')
  dispatch(topButton, 'click', {})
  check('the card is open before the sibling hover', sub.hasAttribute(CLOSE))
  dispatch(otherRow, 'mouseover', { clientX: 201, clientY: 400 })
  check('a sibling mouseover at a point inside the safety zone does not close it',
    sub.hasAttribute(CLOSE))
  dispatch(otherRow, 'mouseover', { clientX: 246, clientY: 700 })
  check('a sibling mouseover outside the zone closes it immediately (core parity)',
    !sub.hasAttribute(CLOSE))

  menu.remove()
  await flush()
}

// ---------------------------------------------------------------------------
console.log('\n[degrade: an unrecognized anchor leaves the menu untouched]')

{
  const strange = documentDouble.createElement('button')
  strange.setAttribute('aria-label', 'Workspace settings')   // not the core template
  documentDouble.body.appendChild(strange)
  dispatch(strange, 'click', {})
  const { menu, viewport } = buildMenu()
  documentDouble.body.appendChild(menu)
  await flush()
  check('no block is injected when the aria template does not match',
    viewport.querySelector('[data-sshwsp-float-item]') === null)
  check('...and the native menu is not otherwise modified',
    viewport.children.length === 2, String(viewport.children.length))
  menu.remove()
  strange.remove()
  await flush()
}

// ---------------------------------------------------------------------------
console.log('\n[disposer]')

{
  // The floating section's own install/uninstall must take back what it added.
  const displayDispose = floating.installFloatingWorkspaces({
    get: () => undefined,
  })
  const before = documentDouble.listenersFor('click').length
  displayDispose()
  const after = documentDouble.listenersFor('click').length
  check('uninstalling removes its document listeners', after < before, `${before} -> ${after}`)
  check('the card and its markers are gone',
    documentDouble.querySelector('[data-sshwsp-float-card]') === null &&
      documentDouble.querySelector('[data-sshwsp-float-region]') === null)
}

// ---------------------------------------------------------------------------
console.log('\n[add dialog: an unwritable directory blocks the save]')

{
  // Source pins, not a live render: the dialog is a React component behind
  // useState / useEffect and a fetchJson round-trip, so re-running it would need
  // a hooks simulator — a harness more brittle than the wiring it verifies. The
  // behavioural half (the `/ls` verdict itself) is exercised for real in
  // routes-smoke / probe-smoke; pinned here is that this dialog consumes it.
  const dialogStart = floatingSource.indexOf('    function FloatingAddDialog (')
  const dialogEnd = floatingSource.indexOf('    function FloatingManageDialog (', dialogStart)
  if (dialogStart < 0 || dialogEnd < 0) throw new Error('client.js lost FloatingAddDialog')
  const addDialog = floatingSource.slice(dialogStart, dialogEnd)

  check('the dialog keeps a tri-state writability state seeded as "not judged"',
    addDialog.includes('const [writable, setWritable] = React.useState(null)'))
  check('the listing\'s inline verdict (older server) is read through the shared tri-state reader',
    addDialog.includes('const verdict = listingWritable(data)') && addDialog.includes('setWritable(verdict)'))
  const staleGuard = addDialog.indexOf('if (seq !== loadSeq.current) return')
  const writableWrite = addDialog.indexOf('setWritable(verdict)')
  check('...after the stale-answer guard, so a slow older listing cannot flip it',
    staleGuard > 0 && writableWrite > staleGuard, `guard@${staleGuard} write@${writableWrite}`)
  check('browsing never asks for the probe: the listing call carries no withWritable',
    !addDialog.includes('withWritable'))
  check('the verdict is a second, non-blocking pass fired after the paint',
    /\) setPath\(data\.path\)[\s\S]*?void fillWritability\(/.test(addDialog) &&
    addDialog.includes('const fillWritability = async (target, seq) =>') &&
    addDialog.includes('probeRemoteWritability(target, { alias })'),
    'the browse listing must not await the probe')
  const backfillWrite = addDialog.indexOf('setWritable(result.writable)')
  check('the backfilled verdict is seq-guarded too (a navigation wins)',
    backfillWrite > addDialog.indexOf('if (seq !== loadSeq.current) return', backfillWrite - 400),
    `backfill@${backfillWrite}`)
  check('a failed probe keeps its reason for the hint + retry (never a silent dead button)',
    addDialog.includes('setWritableError(result.error ?? null)') &&
    addDialog.includes('onClick: recheckWritability'))
  check('an unwritable directory shows the panel dialog\'s warning, gated on a resolved listing',
    /path != null && !loading && loadError == null && writable === false && jsx\('div', \{ className: 'sshwsp-warn', children: t\('remote\.notWritable'\) \}\)/.test(addDialog))
  check('save is disabled until the verdict is an explicit yes',
    addDialog.includes("const saveDisabled = saving || alias === '' || path == null || loading || loadError != null || writable !== true"))
  check('the warning key exists in both locales',
    (source.match(/'remote\.notWritable':/g) ?? []).length === 2)
  check('the unused hostEditable variable is gone (this dialog has no default-path step)',
    !addDialog.includes('hostEditable'))
}

// ---------------------------------------------------------------------------
console.log('\n[exit row removed, pointer-leave auto close]')

{
  // Two source pins, not a live render: (a) the exit row was deleted from the
  // submenu — leaving floating now happens only through the card's head ×, the
  // manage dialog's delete and the click bridge; (b) the submenu must also
  // close when the pointer merely leaves the block for page whitespace (the
  // DOM double has no real enter/leave transition machinery, so the wiring is
  // pinned here the same way the dialog's guards above are).
  check('the float.exit key is gone from both locales',
    (source.match(/'float\.exit':/g) ?? []).length === 0,
    String((source.match(/'float\.exit':/g) ?? []).length))
  check('FLOAT_EXIT_SVG has no remaining reference',
    !source.includes('FLOAT_EXIT_SVG'))
  check('the submenu no longer renders an exit item',
    !floatingSource.includes("translate('float.exit')"))
  check('exitFloating itself is kept (the card close button still uses it)',
    floatingSource.includes('function exitFloating') &&
      (floatingSource.match(/exitFloating\(\)/g) ?? []).length >= 2,
    String((floatingSource.match(/exitFloating\(\)/g) ?? []).length))

  check('the injected row binds mouseleave',
    floatingSource.includes("holder.addEventListener('mouseleave', onHolderMouseLeave)"))
  check('...and mouseenter to cancel the pending close',
    floatingSource.includes("holder.addEventListener('mouseenter', onHolderMouseEnter)"))
  check('the grace period is ~220ms',
    floatingSource.includes('const LEAVE_CLOSE_DELAY = 220'))
  const leaveStart = floatingSource.indexOf('const onHolderMouseLeave = () => {')
  const enterStart = floatingSource.indexOf('const onHolderMouseEnter = () => {')
  const leaveBody = leaveStart < 0 || enterStart < 0 ? '' : floatingSource.slice(leaveStart, enterStart)
  check('leaving goes through the one shared close scheduler',
    leaveBody.includes('scheduleSubmenuClose()') && !leaveBody.includes('setTimeout'),
    leaveBody)
  // The scheduler is the only place that arms the delayed close, and its
  // deadline judges the CURRENT pointer position against the hidden zone
  // before it closes anything (behaviourally driven in the safety-zone section).
  const schedStart = floatingSource.indexOf('const scheduleSubmenuClose = () => {')
  const schedEnd = floatingSource.indexOf('const onHolderMouseEnter = () => {', schedStart)
  const schedBody = schedStart < 0 || schedEnd < 0 ? '' : floatingSource.slice(schedStart, schedEnd)
  check('the scheduler arms a delayed close (setTimeout before any close)',
    schedBody.includes('setTimeout') &&
      schedBody.indexOf('setTimeout') < schedBody.indexOf('closeFloatingSubmenu()'),
    schedBody.slice(0, 300))
  check('...and the deadline checks the hidden zone before closing',
    schedBody.includes('pointerInFloatingSubmenuZone(lastPointer.x, lastPointer.y, open.holder, open.sub)') &&
      schedBody.indexOf('pointerInFloatingSubmenuZone') < schedBody.lastIndexOf('closeFloatingSubmenu()'),
    schedBody.slice(0, 400))
  check('...and returns without re-arming when the pointer is still inside it',
    /pointerInFloatingSubmenuZone\([^)]*\)\) return/.test(schedBody), schedBody.slice(0, 400))
  check('the pointermove tracker cancels inside the zone and re-arms outside it',
    schedBody.includes('const onAnyPointerMove = (event) => {') &&
      schedBody.includes('if (pointerInFloatingSubmenuZone(x, y, floatingSubmenu.holder, floatingSubmenu.sub)) clearLeaveTimer()') &&
      schedBody.includes('else scheduleSubmenuClose()'),
    schedBody.slice(schedBody.indexOf('const onAnyPointerMove'), schedBody.indexOf('const onAnyPointerMove') + 500))
  check('the tracker is registered capture + passive and removed on dispose',
    floatingSource.includes("document.addEventListener('pointermove', onAnyPointerMove, { capture: true, passive: true })") &&
      floatingSource.includes("document.removeEventListener('pointermove', onAnyPointerMove, { capture: true })"))
  const scrollStart = floatingSource.indexOf('const onAnyScroll = () => {')
  const resizeEnd = floatingSource.indexOf('const onHolderMouseEnter = () => {', scrollStart)
  const scrollResizeBody = scrollStart < 0 || resizeEnd < 0 ? '' : floatingSource.slice(scrollStart, resizeEnd)
  check('scroll and resize re-place the open card instead of closing it',
    scrollResizeBody.includes('positionFloatingSubmenu(floatingSubmenu.holder, floatingSubmenu.sub)') &&
      !scrollResizeBody.includes('closeFloatingSubmenu()'),
    scrollResizeBody)
  const teardownStart = floatingSource.indexOf('const onHolderMouseEnter = () => {')
  const teardownEnd = floatingSource.indexOf('const teardownInjection = () => {')
  const enterBody = teardownStart < 0 || teardownEnd < 0 ? '' : floatingSource.slice(teardownStart, teardownEnd)
  check('re-entering only cancels the timer (never closes by itself)',
    enterBody.includes('clearLeaveTimer()') && !enterBody.includes('closeFloatingSubmenu'),
    enterBody)
  const injectStart = floatingSource.indexOf('const teardownInjection = () => {')
  const injectEnd = floatingSource.indexOf('const onGlobalKeyDown', injectStart)
  const teardownBody = injectStart < 0 || injectEnd < 0 ? '' : floatingSource.slice(injectStart, injectEnd)
  check('teardown removes the holder enter/leave listeners',
    teardownBody.includes("removeEventListener('mouseleave', onHolderMouseLeave)") &&
      teardownBody.includes("removeEventListener('mouseenter', onHolderMouseEnter)"),
    teardownBody)
  check('teardown clears the pending leave timer (no dangling close)',
    teardownBody.includes('clearLeaveTimer()'))
  check('the dispose path clears the timer too (after clearPending)',
    floatingSource.includes('clearPending()\n        clearLeaveTimer()'))
}

// ---------------------------------------------------------------------------
console.log('\n[entry cache: boot hydration, flicker-free repaint, one request per open]')

{
  // Retire the original instance first, so the fresh client below is the only
  // observer: its capture / MutationObserver would race the new injection.
  const pointerMovesBefore = documentDouble.listenersFor('pointermove').length
  menuDispose()
  check('the document pointermove tracker was live before the dispose',
    pointerMovesBefore === 1, String(pointerMovesBefore))
  check('disposing the menu also removes its window scroll/resize drift guards',
    windowDouble.listenersFor('scroll').length === 0 &&
      windowDouble.listenersFor('resize').length === 0,
    JSON.stringify({
      scroll: windowDouble.listenersFor('scroll').length,
      resize: windowDouble.listenersFor('resize').length,
    }))
  check('...and the pointermove tracker is removed with it',
    documentDouble.listenersFor('pointermove').length === 0,
    String(documentDouble.listenersFor('pointermove').length))

  // Seed the cache the way a successful refresh would have left it, then let a
  // fresh client instance evaluate: its boot hydration must pick this up and
  // paint real entries on the very first submenu open.
  windowDouble.localStorage.setItem(
    'dsh-ssh-workspace:floating:v1',
    JSON.stringify({ version: 1, items: JSON.parse(JSON.stringify(floatingPayload.items)) }),
  )
  const cached = factory(
    documentDouble, windowDouble, {}, translate, notifyUser, fetchJson, API_STUB,
    remoteMarksStub, lastStatusStub, () => true, lastStatusStub, setTimeout, clearTimeout,
    function KeyboardEvent2 (type, init) { return { type, ...init } },
    MutationObserverStub, console,
  )
  check('boot hydration loaded the cached entries (loaded = true)',
    cached.floatingStore.items.length === 2 && cached.floatingStore.loaded === true,
    JSON.stringify({ n: cached.floatingStore.items.length, loaded: cached.floatingStore.loaded }))

  const cachedDispose = cached.installFloatingMenu()
  const fetchesBefore = fetchCalls.length

  dispatch(rows['w-parent'].actions, 'click', {})
  const { menu: menu2, viewport: viewport2 } = buildMenu()
  documentDouble.body.appendChild(menu2)
  // Synchronous delivery (no microtask in between): the injection happens here
  // and starts the one list request, which is still in flight below.
  flushMutations()
  const wrap2 = viewport2.querySelector('[data-sshwsp-float-item]')
  check('the fresh client injected its block', wrap2 !== null)
  check('the injection cost exactly one list request',
    fetchCalls.length - fetchesBefore === 1, String(fetchCalls.length - fetchesBefore))

  // Open while that request is still in the air — the exact shape of a real
  // open (inject → expand within one interaction window).
  dispatch(wrap2.querySelector('[role="menuitem"]'), 'click', {})
  const sub2 = wrap2.querySelector('[data-sshwsp-float-submenu]')
  check('the first paint already shows the cached entries (no empty-state flip)',
    sub2 !== null && sub2.hasAttribute('data-sshwsp-float-open') &&
      sub2.textContent.includes('alpha · box') && !sub2.textContent.includes('empty'),
    sub2 === null ? 'no submenu' : sub2.textContent)
  check('opening shared the in-flight request (one request per open)',
    fetchCalls.length - fetchesBefore === 1, String(fetchCalls.length - fetchesBefore))

  await flush()
  check('the revalidate stayed the same single request',
    fetchCalls.length - fetchesBefore === 1, String(fetchCalls.length - fetchesBefore))

  // (b) unchanged data ⇒ the very same DOM nodes; nothing visibly moves.
  const rowBefore = sub2.querySelectorAll('button.sshwsp-fitem')[0]
  await cached.refreshFloatingEntries()
  const rowAfter = sub2.querySelectorAll('button.sshwsp-fitem')[0]
  check('an unchanged refresh kept the very same DOM node',
    rowBefore !== undefined && rowAfter === rowBefore)

  // (c) changed data ⇒ the rows are replaced by the new content, and the
  // successful fetch writes the new list back into the cache.
  const renamed = JSON.parse(JSON.stringify(floatingPayload.items))
  renamed[0].title = 'beta · box'
  floatingPayload.items = renamed
  await cached.refreshFloatingEntries({ force: true })
  const rowReplaced = sub2.querySelectorAll('button.sshwsp-fitem')[0]
  check('changed data replaced the rows (new node, new content)',
    rowReplaced !== undefined && rowReplaced !== rowBefore &&
      sub2.textContent.includes('beta · box') && !sub2.textContent.includes('alpha · box'),
    sub2.textContent)
  const writtenBack = JSON.parse(windowDouble.localStorage.getItem('dsh-ssh-workspace:floating:v1'))
  check('a successful refresh wrote the new list back to the cache',
    writtenBack?.version === 1 && writtenBack.items[0]?.title === 'beta · box',
    windowDouble.localStorage.getItem('dsh-ssh-workspace:floating:v1'))

  // (d) storage failures degrade silently: a failing WRITE must not disturb
  // the painted entries; a failing READ / damaged payload must cost nothing.
  windowDouble.localStorage.failWrites = true
  await cached.refreshFloatingEntries({ force: true })
  check('a failing cache write changes nothing on screen',
    sub2.textContent.includes('beta · box') &&
      sub2.querySelectorAll('button.sshwsp-fitem')[0] === rowReplaced)
  windowDouble.localStorage.failWrites = false
  windowDouble.localStorage.failReads = true
  const hardened = factory(
    documentDouble, windowDouble, {}, translate, notifyUser, fetchJson, API_STUB,
    remoteMarksStub, lastStatusStub, () => true, lastStatusStub, setTimeout, clearTimeout,
    function KeyboardEvent3 (type, init) { return { type, ...init } },
    MutationObserverStub, console,
  )
  check('a denied storage hydrates to nothing (silent, no crash)',
    hardened.floatingStore.items.length === 0 && hardened.floatingStore.loaded === false,
    JSON.stringify({ n: hardened.floatingStore.items.length, loaded: hardened.floatingStore.loaded }))
  windowDouble.localStorage.failReads = false
  windowDouble.localStorage.setItem('dsh-ssh-workspace:floating:v1', '{damaged')
  const damaged = factory(
    documentDouble, windowDouble, {}, translate, notifyUser, fetchJson, API_STUB,
    remoteMarksStub, lastStatusStub, () => true, lastStatusStub, setTimeout, clearTimeout,
    function KeyboardEvent4 (type, init) { return { type, ...init } },
    MutationObserverStub, console,
  )
  check('a damaged payload hydrates to nothing (silent, no crash)',
    damaged.floatingStore.items.length === 0 && damaged.floatingStore.loaded === false)

  // (e) concurrency contract: concurrent display refreshes share one request;
  // a forced refresh bypasses the share (its answer must be post-write).
  const inflightCount = fetchCalls.length
  const [sharedA, sharedB] = await Promise.all([
    cached.refreshFloatingEntries(),
    cached.refreshFloatingEntries(),
  ])
  check('two concurrent display refreshes share one request',
    fetchCalls.length - inflightCount === 1 && sharedA.length === sharedB.length,
    String(fetchCalls.length - inflightCount))

  menu2.remove()
  await flush()
  cachedDispose()
}

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
if (failures > 0) process.exitCode = 1
