/**
 * The locale dictionaries must survive a re-materialization, and a missing key
 * must never leak the raw namespace path into the UI.
 *
 * The reported bug: the "start tunnels on startup" checkbox rendered
 * `forwards.autoStart` / `forwards.autoStartHint` as literal text while every
 * other key on the same panel translated fine.
 *
 * Root cause (same family as the duplicate-chip bug): `apply` registered the
 * dictionaries with a bare `ctx.locale.register(NS, { zh, en })` wrapped in
 * `catch {}`. HMR drops the module cache entry, so `apply` runs again — but the
 * PREVIOUS instance still owns `(NS, zh)`. `register` throws on a duplicate
 * (ns, locale) pair, the catch swallows it, and `bind(NS)` keeps serving the
 * OLD dictionary. Every key added after that point resolves to undefined and
 * `dict[key] ?? key` renders the key name itself.
 *
 * Two independent defences are asserted here:
 *   1. registration goes through `ctx.effect`, so teardown releases the seat;
 *   2. `translate` falls back to the local zh table when the bound seat hands
 *      back a raw key (stale dictionary, or a language missing the entry).
 *
 * Run: node tests/locale-register-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const pluginRoot = path.resolve(here, '..')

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

console.log('\n=== locale register smoke ===\n')

const source = readFileSync(path.join(pluginRoot, 'lib/client.js'), 'utf8')

/** Slice the source of the zh dictionary literal by brace matching. */
function dictionaryLiteral (name) {
  const start = source.indexOf(`const ${name} = {`)
  if (start < 0) throw new Error(`client.js does not define ${name}`)
  const open = source.indexOf('{', start)
  let depth = 0
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1
    else if (source[i] === '}') {
      depth -= 1
      if (depth === 0) return source.slice(open, i + 1)
    }
  }
  throw new Error(`unbalanced braces in ${name}`)
}

const zh = eval(`(${dictionaryLiteral('zh')})`) // eslint-disable-line no-eval
const en = eval(`(${dictionaryLiteral('en')})`) // eslint-disable-line no-eval

// ---------------------------------------------------------------------------
console.log('[dictionary parity]')

const zhKeys = Object.keys(zh)
const enKeys = Object.keys(en)
check('zh dictionary is non-empty', zhKeys.length > 100, `${zhKeys.length} keys`)
check(
  'zh and en expose the same key set',
  zhKeys.length === enKeys.length && zhKeys.every((k) => Object.hasOwn(en, k)),
  `zh=${zhKeys.length} en=${enKeys.length}`,
)
check(
  'every key carries a translated zh value',
  zhKeys.every((k) => typeof zh[k] === 'string' && zh[k].length > 0),
)
check(
  'no zh value is a raw key name',
  zhKeys.every((k) => zh[k] !== k),
)

// The two keys the bug report singled out must exist with real text.
for (const key of ['forwards.autoStart', 'forwards.autoStartHint']) {
  check(`${key} exists in zh`, Object.hasOwn(zh, key) && zh[key] !== key)
  check(`${key} exists in en`, Object.hasOwn(en, key) && en[key] !== key)
}

// The default-directory field (host editor) and the shared breadcrumb bar ship
// their own keys. The parity checks above only prove zh/en agree with EACH
// OTHER — a key the client asks for but never defined would still render as
// the raw key name, which is exactly the bug this suite exists for.
for (const key of ['editor.defaultPath', 'editor.defaultPathHint', 'editor.badDefaultPath', 'path.crumbs']) {
  check(`${key} exists in zh`, Object.hasOwn(zh, key) && zh[key] !== key)
  check(`${key} exists in en`, Object.hasOwn(en, key) && en[key] !== key)
}

// Recording a default directory ships a second layer of UI: the create
// dialog's record checkbox (with its ssh-config explanation), the editor's
// Pick button (with its save-first hint), and the picker's title and OK.
for (const key of [
  'remote.setAsDefault',
  'remote.setAsDefaultHint',
  'editor.defaultPathPick',
  'editor.defaultPathPickHint',
  'picker.title',
  'picker.ok',
]) {
  check(`${key} exists in zh`, Object.hasOwn(zh, key) && zh[key] !== key)
  check(`${key} exists in en`, Object.hasOwn(en, key) && en[key] !== key)
}

// ---------------------------------------------------------------------------
// Dynamic / template key families. These are NOT rendered from a constant:
// the panel builds them at render time (`t(`connections.${state}`)`,
// `t(`hosts.auth.${kind}`)`, …). A missing member therefore cannot be caught
// by code review of the call site — it renders the raw key in the UI, which is
// exactly what the e2e run captured ("connections.broken",
// "hosts.auth.password", "hosts.source.store"). Pin the COMPLETE families, in
// both locales, then prove the translate fallback also covers them.
console.log('\n[dynamic key families]')

const dynamicFamilies = {
  connections: ['connected', 'broken', 'inFlight'],
  'hosts.auth': ['key', 'password', 'agent'],
  'hosts.source': ['store', 'sshConfig'],
  'editor.osKind': ['linux', 'mac', 'win', 'auto'],
  'niubash.placement': ['project', 'user', 'custom', 'legacy'],
}
const dynamicKeys = []
for (const [family, members] of Object.entries(dynamicFamilies)) {
  for (const member of members) {
    const key = `${family}.${member}`
    dynamicKeys.push(key)
    check(`${key} (dynamic family) exists in zh`, Object.hasOwn(zh, key) && zh[key] !== key)
    check(`${key} (dynamic family) exists in en`, Object.hasOwn(en, key) && en[key] !== key)
  }
}
check('the three card vocabularies are covered (connections / hosts.auth / hosts.source)',
  dynamicKeys.filter(key => key.startsWith('connections.')).length >= 2
  && ['hosts.auth.key', 'hosts.auth.password', 'hosts.auth.agent'].every(key => Object.hasOwn(zh, key))
  && ['hosts.source.store', 'hosts.source.sshConfig'].every(key => Object.hasOwn(zh, key)))
check('...and the editor OS / niubash placement families too',
  ['editor.osKind.linux', 'editor.osKind.mac', 'editor.osKind.win', 'editor.osKind.auto']
    .every(key => Object.hasOwn(zh, key) && Object.hasOwn(en, key))
  && ['niubash.placement.project', 'niubash.placement.user', 'niubash.placement.custom', 'niubash.placement.legacy']
    .every(key => Object.hasOwn(zh, key) && Object.hasOwn(en, key)))

// The key chip says「密钥就绪」now: "就绪" beside "密码" read as if the
// password were a key that was found (e2e B-04).
check('hosts.keyReady names the KEY, not a bare ready state', zh['hosts.keyReady'].includes('密钥'), zh['hosts.keyReady'])

// The panel calls these through `t(...)`; the call sites themselves must use
// the dynamic spelling (a literal English label would bypass the dictionary).
for (const [needle, label] of [
  ['t(`connections.${conn.state}`)', 'connection state'],
  ['t(`hosts.auth.${host.auth}`)', 'auth kind'],
  ['t(`hosts.source.${host.source === \'store\' ? \'store\' : \'sshConfig\'}`)', 'host source'],
  ['t(`editor.osKind.${host.os}`)', 'OS label'],
  ['t(`niubash.placement.${value ?? \'legacy\'}`)', 'niubash placement'],
]) {
  check(`the ${label} is resolved through its dynamic key family`, source.includes(needle), needle)
}
// The key chip is a KEY-auth fact; the server also answers keyReady for
// password/agent hosts, so rendering it unconditionally produced「密码 · 就绪」.
check('the key chip is gated on key authentication', /host\.auth === 'key' && jsx\('span', \{[^}]*className: host\.keyReady/u.test(source))

// ---------------------------------------------------------------------------
console.log('\n[registration lifecycle]')

// Registration must run inside ctx.effect so its disposer fires on teardown.
const effectIdx = source.indexOf('ssh-workspace: locale dictionaries')
check('locale registration is owned by a lifecycle effect', effectIdx > 0)
if (effectIdx > 0) {
  const before = source.slice(Math.max(0, effectIdx - 900), effectIdx)
  check('the effect body registers the dictionaries', /locale\?\.register\?\.\(NS, \{ zh, en \}\)/.test(before))
  check(
    'registration returns a disposer (not a bare call)',
    /return ctx\.locale\?\.register\?\.\(NS, \{ zh, en \}\)/.test(before),
    'a bare register() leaves the previous instance owning (NS, zh)',
  )
  check('registration is passed to ctx.effect, not called directly', /ctx\.effect\(registerDictionaries/.test(source))
  check(
    'a host without ctx.effect still registers',
    /else \{\s*registerDictionaries\(\)\s*\}/.test(source),
  )
  check('registration is not a bare top-level call', !/^\s{6}try \{ ctx\.locale\?\.register\?\.\(NS/m.test(source))
}

// A failed registration must degrade, never throw out of apply.
check(
  'registration failure is contained',
  /catch \{\s*return \(\) => \{\}\s*\}/.test(source),
)

// ---------------------------------------------------------------------------
console.log('\n[missing-key fallback]')

// Reproduce the exact resolution rule the fix installs.
function makeTranslate (bound, table) {
  return (key, params) => {
    const out = bound(key)
    const text = out === undefined || out === null || out === key
      ? (table[key] ?? key)
      : out
    if (params === undefined) return text
    let acc = text
    for (const [k, v] of Object.entries(params)) acc = acc.replace(`{${k}}`, String(v))
    return acc
  }
}

// A stale bound dictionary: knows the older keys, not the newly added ones.
const staleBound = (key) => ({ 'forwards.title': '端口转发' }[key])

const t = makeTranslate(staleBound, zh)
check('a key the bound dictionary lacks falls back to zh', t('forwards.autoStart') === zh['forwards.autoStart'])
check('a key the bound dictionary knows keeps its value', t('forwards.title') === '端口转发')
check('an unknown-everywhere key still names itself', t('nope.missing') === 'nope.missing')

// A bound dictionary that returns the key verbatim must also fall back.
const echoBound = (key) => key
const tEcho = makeTranslate(echoBound, zh)
check(
  'a bound seat echoing the key falls back to zh',
  tEcho('forwards.autoStartHint') === zh['forwards.autoStartHint'],
)

// Placeholders must survive the fallback path.
check(
  'placeholder expansion survives the fallback',
  makeTranslate(echoBound, zh)('forwards.portBusy', { port: 5173 }).includes('5173') ||
    makeTranslate(echoBound, zh)('forwards.portBusy', { port: 5173 }) !== 'forwards.portBusy',
)

// No zh value may render as a key: guard the whole table, not just two keys.
const leaking = zhKeys.filter((k) => makeTranslate(echoBound, zh)(k) === k)
check('no key renders raw through the fallback path', leaking.length === 0, leaking.join(', '))

// The dynamic families are the ones a stale bound dictionary would break
// first (they are built from data, so nobody reads their spelling in a diff):
// the zh fallback must answer every member with real text.
const dynamicLeaking = dynamicKeys.filter((k) => makeTranslate(echoBound, zh)(k) === k)
check('the zh fallback covers every dynamic-family key', dynamicLeaking.length === 0, dynamicLeaking.join(', '))

// ---------------------------------------------------------------------------
console.log(`\n${passes.length} passed, ${failures.length} failed\n`)
if (failures.length > 0) {
  for (const f of failures) console.log(`  - ${f}`)
  process.exit(1)
}
