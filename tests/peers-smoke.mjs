/**
 * Dependency declarations, and the resolution those declarations feed.
 *
 * Declaring the Host packages as `peerDependencies` is NOT enough, and this is
 * the trap this suite exists for: npm 7+ auto-installs a declared peer it cannot
 * find. Without `peerDependenciesMeta`, installing this package pulls in a
 * private copy of the whole Host, and the plugin then loads a second Cordis and
 * a second `dsh-fs` instead of the running Host's: two service registries, split
 * instances — the exact failure the peers exist to prevent.
 *
 * `peerDependenciesMeta.<name>.optional` suppresses that: the install then
 * contains this plugin, the ssh2 runtime tree, and no `@deepseek-ai` at all. The
 * declaration is pinned here so a future edit cannot quietly restore the
 * auto-install.
 *
 * DSH version support is declared top-level in `engines.dsh` (`>=0.2.0-rc.1`):
 * when a manifest carries it, the Host's `app-boot` gate lets that range decide
 * ALONE and no longer consults the peers. The range is an open floor on purpose —
 * it covers every version from the original floor up, including the running
 * 0.2.2-rc.5, and must never degenerate into a single pinned version (the suite
 * proves a pin would silently drop the other supported versions). The peers are
 * still read by the Host, just not as a version gate anymore: `readPeerNames`/
 * `routeLinked` uses this manifest's peer list to decide whether a linked
 * plugin's Host imports route to the running Host. Deleting the peers to
 * "clean up" would remove that, and dropping `engines.dsh` would throw the
 * version declaration back onto the peers (or onto nothing, if they go too).
 *
 * The suite also pins the counterpart decision: `ssh2` is this plugin's OWN
 * dependency, declared in `dependencies` and left to the package manager that
 * installs this package. Nothing here checks whether the user has it — under
 * npm, pnpm and yarn the install supplies it, and when it is genuinely missing
 * the resolution error says so. There is deliberately no runtime installer.
 *
 * Run: node tests/peers-smoke.mjs
 */

import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0
let failures = 0
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}

console.log('\n=== peers smoke ===\n')

const { requirePeer } = await import(pathToFileURL(path.join(pluginRoot, 'lib', 'peers.js')).href)

// ------------------------------------------------- the peer declaration itself
console.log('[host packages are peers, and optional so npm does not install them]')

const manifest = JSON.parse(readFileSync(path.join(pluginRoot, 'package.json'), 'utf8'))
const peers = Object.keys(manifest.peerDependencies ?? {})
const optional = manifest.peerDependenciesMeta ?? {}

check(
  'the manifest declares the Host packages as peers',
  peers.length > 0 && peers.includes('@deepseek-ai/dsh-fs') && peers.includes('@deepseek-ai/dsh-tools'),
  JSON.stringify(peers)
)
check(
  'no Host package is declared as a plain dependency',
  peers.every(peer => (manifest.dependencies ?? {})[peer] === undefined),
  JSON.stringify(manifest.dependencies)
)
// The one that actually stops npm from unpacking the Host tree.
check(
  'every Host peer is marked optional, so npm does not auto-install it',
  peers.every(peer => optional[peer]?.optional === true),
  JSON.stringify(optional)
)
// A meta entry for a package that is not a peer is dead weight and usually the
// sign of a rename that was only half applied.
check(
  'the meta table names nothing that is not a peer',
  Object.keys(optional).every(name => peers.includes(name)),
  JSON.stringify(Object.keys(optional))
)
// `ssh2` is the plugin's own dependency and must stay one: the package manager
// that installs this package supplies it. Moving it to peers would leave nothing
// responsible for it, and moving it out of `dependencies` would hand the job to
// a runtime installer this plugin deliberately does not have.
check(
  'ssh2 stays a real dependency, not a peer',
  (manifest.dependencies ?? {}).ssh2 !== undefined && !peers.includes('ssh2'),
  JSON.stringify({ dependencies: manifest.dependencies, peers })
)

// ---------------------------------------------- top-level engines.dsh: the version declaration
console.log('\n[top-level engines.dsh: the version support declaration]')

// The Host gates with `semver.satisfies(runtime, range, { includePrerelease: true })`
// (app-boot `unmetRequirements`). This checkout has no `semver` of its own and the
// suite must not add a dependency to get one, so the two range shapes this manifest
// is allowed to use get a minimal comparator: an open `>=X` floor, plus a bare `X`
// exact pin — the pin exists only so the last check can PROVE a pin is not
// multi-version. Precedence follows semver: core fields compare numerically, a
// release outranks its own prerelease, prerelease identifiers compare numerically
// when both are numeric, numerics rank below alphanumerics, alphanumerics compare
// lexically, and a shorter identifier list ranks lower once the shared prefix is
// equal. The parser deliberately does NOT validate semver legality (no
// leading-zero or empty-identifier checks): it only ever sees inputs this suite
// feeds it, and the host does the real gating with real semver.
function dshVersionOf (input) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)(?:-([^.+][^+]*)?)?(?:\+[^]+)?$/.exec(String(input).trim())
  if (match === null) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    pre: match[4] === undefined ? null : match[4].split('.'),
  }
}

function dshVersionCompare (a, b) {
  const va = dshVersionOf(a)
  const vb = dshVersionOf(b)
  if (va === null || vb === null) throw new Error(`not a semver shape: ${va === null ? a : b}`)
  for (const [x, y] of [[va.major, vb.major], [va.minor, vb.minor], [va.patch, vb.patch]]) {
    if (x !== y) return x < y ? -1 : 1
  }
  if (va.pre === null || vb.pre === null) return va.pre === vb.pre ? 0 : (va.pre === null ? 1 : -1)
  const shared = Math.max(va.pre.length, vb.pre.length)
  for (let i = 0; i < shared; i += 1) {
    const x = va.pre[i]
    const y = vb.pre[i]
    if (x === undefined) return -1
    if (y === undefined) return 1
    const rx = /^\d+$/.test(x) ? Number(x) : x
    const ry = /^\d+$/.test(y) ? Number(y) : y
    if (typeof rx === 'number' && typeof ry === 'number') {
      if (rx !== ry) return rx < ry ? -1 : 1
    } else if (typeof rx === 'number' || typeof ry === 'number') {
      return typeof rx === 'number' ? -1 : 1
    } else if (rx !== ry) {
      return rx < ry ? -1 : 1
    }
  }
  return 0
}

// An unreadable version or range shape satisfies nothing: the manifest checks
// above already FAIL with a readable line in that case, and turning an exotic
// future range (`^0.2.0`, `>=0.2.1 <0.3.0`, …) into a counted FAIL beats crashing
// the suite past the point where the summary line can print.
function dshSatisfies (version, range) {
  const text = String(range).trim()
  const floor = text.startsWith('>=') ? text.slice(2) : text
  if (dshVersionOf(version) === null || dshVersionOf(floor) === null) return false
  if (text.startsWith('>=')) return dshVersionCompare(version, floor) >= 0
  return dshVersionCompare(version, floor) === 0
}

check(
  'the manifest declares a top-level engines.dsh range as a non-empty string',
  typeof manifest.engines?.dsh === 'string' && manifest.engines.dsh.trim() !== '',
  JSON.stringify(manifest.engines)
)
check(
  'the declared range is an open >= floor, not a single pinned version',
  typeof manifest.engines?.dsh === 'string' && manifest.engines.dsh.trim().startsWith('>='),
  JSON.stringify(manifest.engines?.dsh)
)
check(
  'the comparator ranks prerelease identifiers numerically (0.2.0-rc.2 above 0.2.0-rc.1)',
  dshVersionCompare('0.2.0-rc.2', '0.2.0-rc.1') > 0
)
check(
  'the comparator ranks a release above its own prerelease (0.2.1 above 0.2.1-rc.1)',
  dshVersionCompare('0.2.1', '0.2.1-rc.1') > 0
)
check(
  'the comparator lets core fields dominate prereleases (0.2.1 above 0.2.0-rc.9)',
  dshVersionCompare('0.2.1', '0.2.0-rc.9') > 0
)
// Multi-version is the point: one range, every supported version. If any of these
// goes red the range shrank — a DSH upgrade must widen or keep it, never narrow it.
for (const [version, why] of [
  ['0.2.0-rc.1', 'the original floor'],
  ['0.2.1', 'the historical stable release'],
  ['0.2.2-rc.5', 'the DSH this upgrade runs on'],
]) {
  check(
    `the engines.dsh range covers ${version} (${why})`,
    dshSatisfies(version, manifest.engines?.dsh),
    JSON.stringify(manifest.engines?.dsh)
  )
}
// The reverse proof for the pin ban: a bare version matches only itself, so a
// manifest pinned to one DSH version would silently stop loading on every other
// supported one. The comparator has to be able to say so.
check(
  'a single-version pin would drop the other supported versions (and the suite can prove it)',
  dshSatisfies('0.2.0-rc.1', '0.2.2-rc.5') === false && dshSatisfies('0.2.1', '0.2.2-rc.5') === false,
  'a bare version must not satisfy the other supported versions'
)

// ------------------------------------------------------- real resolution
console.log('\n[real resolution]')

// Production shape: the dependency is installed in this package's own tree.
// The constructor is not called here, so what matters is that the module object
// arrives with the seam engine.js imports.
const ssh2 = requirePeer('ssh2')
check('requirePeer("ssh2") resolves in a normal checkout', typeof ssh2.Client === 'function')
check('requirePeer memoizes a successful load', requirePeer('ssh2') === ssh2)

const missing = (() => {
  try {
    requirePeer('@deepseek-ai/definitely-not-installed')
    return null
  } catch (error) {
    return error
  }
})()
check('a missing Host peer throws', missing instanceof Error)
check(
  'the missing-peer message names the specifier and lists where it looked',
  missing !== null &&
    /definitely-not-installed/.test(missing.message) &&
    /node_modules/.test(missing.message),
  missing === null ? 'did not throw' : missing.message
)
// The failure has two very different owners, and the message is the only place
// a user learns which one to chase: a Host peer comes from the running DSH
// installation, while `ssh2` comes from whatever installed THIS plugin. Calling
// `ssh2` a peer points the reader at `peerDependencies`, where nothing is wrong
// and nothing can be fixed.
check(
  'the missing-peer message calls the package a peer, and points at the Host',
  missing !== null &&
    /DSH peer package/.test(missing.message) &&
    /running DSH host/i.test(missing.message),
  missing === null ? 'did not throw' : missing.message
)
// A message that reads as broken English is a message people skim past; the
// article has to agree with the noun it introduces.
check(
  'the missing-peer message reads as a sentence',
  missing !== null &&
    /cannot resolve the DSH peer package "/.test(missing.message) &&
    !/\bthe the\b/i.test(missing.message),
  missing === null ? 'did not throw' : missing.message
)

const missingDependency = (() => {
  try {
    requirePeer('@deepseek-ai/definitely-not-installed', { kind: 'dependency' })
    return null
  } catch (error) {
    return error
  }
})()
check('a missing own dependency throws', missingDependency instanceof Error)
check(
  'the missing-dependency message does NOT call the package a peer',
  missingDependency !== null && !/peer package/i.test(missingDependency.message),
  missingDependency === null ? 'did not throw' : missingDependency.message
)
check(
  'the missing-dependency message names the install command that fixes it',
  missingDependency !== null && /npm (ci|install)/.test(missingDependency.message),
  missingDependency === null ? 'did not throw' : missingDependency.message
)
// The role must reach the real caller, not just the helper: engine.js loads
// `ssh2` through this module, so a missing ssh2 has to read as a dependency.
const engineSource = readFileSync(path.join(pluginRoot, 'lib', 'engine.js'), 'utf8')
check(
  'engine.js loads ssh2 as a dependency, so a missing tree is not blamed on the Host',
  /requirePeer\(\s*['"]ssh2['"]\s*,\s*\{\s*kind:\s*['"]dependency['"]/.test(engineSource),
  engineSource.match(/requirePeer\([^)]*\)/)?.[0] ?? 'no requirePeer call found'
)

console.log(`\n=== ${passed} passed, ${failures} failed ===`)
process.exit(failures === 0 ? 0 : 1)
