/**
 * Behavioural checks for the `apply_patch` seams on the remote half.
 *
 * DSH's `dsh-tool-fs` gained the `apply_patch` tool after 0.2.0-rc.2 — the
 * build this plugin's declared floor (`engines.dsh >=0.2.0-rc.1`) targets — and
 * with it three `ctx.fs` seams the remote half did not implement yet:
 * `patchText`, `deleteFile`, and `moveFile`. On an `ssh://` workspace those
 * calls used to fall through to the LOCAL backend with a remote target and
 * fail, so this suite pins the takeover from both ends:
 *
 * - `patch-fs.js` must install the three names onto the live `ctx.fs` (and
 *   stay installable on a pre-`apply_patch` base that lacks them — there the
 *   takeover is inert because no tool ever calls the seams);
 * - the router's remote implementations must match `fs-local`'s semantics:
 *   the `{version}` intent guards, `FS_STALE_VERSION` / `FS_NOT_REGULAR_FILE`
 *   / `FS_PATCH_MISMATCH` / `FS_SAME_TARGET` / `FS_NOT_OBSERVED` codes,
 *   the LF-normalized diff basis with CRLF restored on publish, the bounded
 *   best-effort `before`, and the retained-source `sourceDeleted: false`
   * outcome when the source unlink fails after the destination landed;
 * - `editText`'s guard must compare the intent's `version` FIELD, not the
 *   intent envelope — comparing the object made every guarded remote edit
 *   stale the moment an `fs/edit-intent` listener returns an intent.
 *
 * The hunk matcher (`applyHunks`) comes from the host's real
 * `@deepseek-ai/dsh-fs-patch` — the plugin deliberately does not reimplement
 * it. That package only exists on hosts that have `apply_patch`, so a checkout
 * whose peer root lacks it still runs every other check here and skips exactly
 * the hunk-application cases, with an honest note.
 *
 * Run: node tests/fs-apply-ops-smoke.mjs
 */

import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

let passed = 0
let failures = 0
let skipped = 0
function check (label, ok, detail) {
  if (ok) {
    passed += 1
    console.log(`  PASS  ${label}`)
  } else {
    failures += 1
    console.log(`  FAIL  ${label}${detail === undefined ? '' : ` — ${detail}`}`)
  }
}
function skip (label, why) {
  skipped += 1
  console.log(`  SKIP  ${label} — ${why}`)
}

console.log('\n=== fs apply_patch seams (remote half) smoke ===\n')

const coreRoot = process.env.DSH_CORE_ROOT
if (!coreRoot) {
  console.log('  SKIP  DSH_CORE_ROOT is not set (needs @deepseek-ai/dsh-fs)')
  console.log(`\n=== ${passed} passed, ${failures} failed, 1 suite skipped ===`)
  process.exit(failures === 0 ? 0 : 1)
}
process.env.DSH_PEER_ROOT = [coreRoot, process.env.DSH_PEER_ROOT].filter(Boolean).join(path.delimiter)

const { RemoteFileSystem } = await import(pathToFileURL(path.join(pluginRoot, 'lib/remote-fs.js')).href)
const { installRemoteFileSystem, uninstallRemoteFileSystem } = await import(pathToFileURL(path.join(pluginRoot, 'lib/patch-fs.js')).href)
const { requirePeer } = await import(pathToFileURL(path.join(pluginRoot, 'lib/peers.js')).href)

// The real matcher, when the running peer root has it. A stub root (bare
// checkout) has no @deepseek-ai/dsh-fs-patch — the checks that need it skip.
let applyHunks
let hasMatcher = true
try {
  applyHunks = requirePeer('@deepseek-ai/dsh-fs-patch').applyHunks
  if (typeof applyHunks !== 'function') throw new Error('applyHunks export missing')
} catch (error) {
  hasMatcher = false
  console.log(`  note: @deepseek-ai/dsh-fs-patch is unavailable here (${error instanceof Error ? error.message : String(error)}); hunk-application checks skip`)
}

// ---------------------------------------------------------------------------
// An in-memory SFTP double: enough of the wire for the mutation seams
// ---------------------------------------------------------------------------
function makeSftp (options = {}) {
  const files = new Map()
  const dirs = new Set(options.dirs ?? ['/root', '/root/src'])
  const failUnlinkOf = options.failUnlinkOf ?? (() => false)
  let nextHandle = 1
  const handles = new Map()
  const missing = () => Object.assign(new Error('no such file'), { code: 2 })
  const entryAt = (target) => {
    if (files.has(target)) return { kind: 'file', bytes: files.get(target) }
    if (dirs.has(target)) return { kind: 'directory' }
    return undefined
  }
  const sftp = {
    _extensions: {},
    stat (target, callback) {
      const entry = entryAt(target)
      if (entry === undefined) { callback(missing()); return }
      callback(null, {
        isFile: () => entry.kind === 'file',
        isDirectory: () => entry.kind === 'directory',
        size: entry.kind === 'file' ? entry.bytes.length : 0,
        mode: entry.kind === 'directory' ? 0o755 : 0o644,
        mtime: 1_700_000_000,
      })
    },
    lstat (target, callback) { sftp.stat(target, callback) },
    realpath (target, callback) { callback(null, target) },
    mkdir (target, attrs, callback) {
      if (typeof attrs === 'function') callback = attrs
      dirs.add(target)
      callback(null)
    },
    chmod (_target, _mode, callback) { callback(null) },
    open (target, flags, mode, callback) {
      if (typeof mode === 'function') callback = mode
      if (flags === 'wx' && files.has(target)) { callback(Object.assign(new Error('already exists'), { code: 11 })); return }
      if (flags === 'r' && !files.has(target)) { callback(missing()); return }
      const handle = { id: nextHandle++, target }
      handles.set(handle.id, handle)
      callback(null, handle)
    },
    close (handle, callback) { handles.delete(handle.id); callback(null) },
    read (handle, buffer, offset, length, position, callback) {
      const current = files.get(handle.target) ?? Buffer.alloc(0)
      const at = position ?? 0
      const slice = current.subarray(at, at + length)
      if (typeof buffer.set === 'function') buffer.set(slice, offset)
      else slice.copy(buffer, offset)
      callback(null, slice.length)
    },
    write (handle, buffer, offset, length, position, callback) {
      const current = files.get(handle.target) ?? Buffer.alloc(0)
      const slice = buffer.subarray(offset, offset + length)
      const at = position ?? current.length
      const next = Buffer.alloc(Math.max(current.length, at + slice.length))
      current.copy(next, 0)
      slice.copy(next, at)
      files.set(handle.target, next)
      callback(null)
    },
    readdir (target, callback) {
      if (!dirs.has(target)) { callback(missing()); return }
      const names = []
      for (const filePath of files.keys()) {
        if (filePath.startsWith(`${target}/`)) names.push({ filename: filePath.slice(target.length + 1), attrs: { isDirectory: () => false } })
      }
      for (const dirPath of dirs) {
        if (dirPath.startsWith(`${target}/`)) names.push({ filename: dirPath.slice(target.length + 1), attrs: { isDirectory: () => true } })
      }
      callback(null, names.filter(entry => !entry.filename.includes('/')))
    },
    rename (from, to, callback) {
      const entry = entryAt(from)
      if (entry === undefined) { callback(missing()); return }
      if (entry.kind === 'file') {
        files.set(to, entry.bytes)
        files.delete(from)
      } else {
        dirs.add(to)
        dirs.delete(from)
      }
      callback(null)
    },
    unlink (target, callback) {
      if (failUnlinkOf(target)) { callback(Object.assign(new Error('unlink refused'), { code: 3 })); return }
      files.delete(target)
      callback(null)
    },
    rmdir (target, callback) { dirs.delete(target); callback(null) },
  }
  return { sftp, files, dirs }
}

/** An engine whose only job is to hand the double to `withSftp`. */
function fakeEngine (sftp) {
  return {
    async withSftp (_alias, operation) { return await operation(sftp) },
    isDisabledTarget: () => false,
  }
}

const remote = (p) => ({ targetKey: `ssh://testhost${p}`, displayPath: `ssh://testhost${p}` })
const ALIAS = 'testhost'

/** A router over one double, with the root mounted. */
function routerOver (double) {
  const router = new RemoteFileSystem({ engine: fakeEngine(double.sftp), base: {}, baseProto: {} })
  router.addRoot(ALIAS, '/root')
  return router
}

/** Run one router call, capturing the typed error code instead of throwing. */
async function codeOf (promise) {
  try {
    await promise
    return undefined
  } catch (error) {
    return error?.code
  }
}

const HUNK_LINES = (oldText, newText) => `@@\n${oldText.split('\n').map(line => `-${line}`).join('\n')}\n${newText.split('\n').map(line => `+${line}`).join('\n')}\n`

// ---------------------------------------------------------------------------
// Section A: the takeover list itself
// ---------------------------------------------------------------------------
console.log('\n[takeover: patch-fs installs the apply_patch seams]')
{
  const double = makeSftp()
  class LocalBackend {
    async patchText () { return 'local-patch' }
    async deleteFile () { return 'local-delete' }
    async moveFile () { return 'local-move' }
    async watch () { return async () => {} }
  }
  const target = new LocalBackend()
  const ctx = { get: (name) => (name === 'fs' ? target : undefined), logger: undefined }
  const router = installRemoteFileSystem(ctx, { engine: fakeEngine(double.sftp) }, RemoteFileSystem)
  router.addRoot(ALIAS, '/root')
  check('install returns the router and marks the instance',
    router !== undefined && target[Symbol.for('dsh-ssh-workspace.installed')] === router)
  const owns = (name) => Object.prototype.hasOwnProperty.call(target, name)
  check('patchText is taken over on the live service', owns('patchText'))
  check('deleteFile is taken over on the live service', owns('deleteFile'))
  check('moveFile is taken over on the live service', owns('moveFile'))
  check('a local target still reaches the surrounding backend',
    await target.patchText({ targetKey: '/tmp/local.txt', displayPath: '/tmp/local.txt' }, []) === 'local-patch')
  const sftpTouched = { count: 0 }
  const originalWithSftp = router.engine.withSftp
  router.engine.withSftp = async (...args) => { sftpTouched.count += 1; return await originalWithSftp(...args) }
  await target.deleteFile(remote('/root/src/gone.txt'), undefined, undefined, undefined).catch(() => {})
  check('a remote target reaches the SFTP half, not the local backend', sftpTouched.count === 1, `withSftp=${sftpTouched.count}`)
  uninstallRemoteFileSystem(target)
  check('uninstall removes the takeover own-properties', !owns('patchText') && !owns('deleteFile') && !owns('moveFile'))
}

console.log('\n[takeover: a pre-apply_patch host stays installable]')
{
  // 0.2.0-rc.2's local backend has none of the three seams. Install must not
  // mind, local calls must say so honestly, and a remote call must still work.
  const double = makeSftp()
  class OldBackend {
    async writeText () { return 'old-local' }
  }
  const target = new OldBackend()
  const ctx = { get: (name) => (name === 'fs' ? target : undefined), logger: undefined }
  const router = installRemoteFileSystem(ctx, { engine: fakeEngine(double.sftp) }, RemoteFileSystem)
  router.addRoot(ALIAS, '/root')
  check('install succeeds on a backend that lacks the new seams', router !== undefined)
  let localFailure
  try {
    await target.patchText({ targetKey: '/tmp/x', displayPath: '/tmp/x' }, [])
  } catch (error) {
    localFailure = error
  }
  check('a local call on a seam the old backend lacks reports the gap by name',
    localFailure instanceof Error && localFailure.message.includes('does not implement patchText()'),
    String(localFailure?.message))
  double.files.set('/root/src/a.js', Buffer.from('hello\n'))
  if (hasMatcher) {
    const patched = await target.patchText(remote('/root/src/a.js'), [{ lineNumber: 1, oldLines: ['hello'], newLines: ['world'], isEndOfFile: false }], undefined, undefined, undefined)
    check('a remote patch works even without local seam support',
      double.files.get('/root/src/a.js').toString() === 'world\n' && patched?.after === 'world\n',
      String(patched?.after))
  } else {
    skip('a remote patch works even without local seam support', 'no @deepseek-ai/dsh-fs-patch in the peer root')
  }
  uninstallRemoteFileSystem(target)
}

// ---------------------------------------------------------------------------
// Section B: patchText semantics
// ---------------------------------------------------------------------------
console.log('\n[patchText: remote hunks, guards, and mismatch]')
{
  const double = makeSftp()
  double.files.set('/root/src/a.js', Buffer.from('one\ntwo\nthree\n'))
  const router = routerOver(double)
  const target = remote('/root/src/a.js')

  if (hasMatcher) {
    const hunks = parseHunksOf('-two\n+TWO\n')
    const outcome = await router.patchText(target, hunks, undefined, undefined, undefined)
    check('patchText applies the hunk and returns the LF basis pair',
      outcome?.before === 'one\ntwo\nthree\n' && outcome?.after === 'one\nTWO\nthree\n',
      JSON.stringify(outcome))
    check('patchText publishes the patched bytes', double.files.get('/root/src/a.js').toString() === 'one\nTWO\nthree\n')
  } else {
    skip('patchText applies the hunk', 'no @deepseek-ai/dsh-fs-patch in the peer root')
    skip('patchText publishes the patched bytes', 'no @deepseek-ai/dsh-fs-patch in the peer root')
  }

  const afterStat = await router.stat(target, undefined)
  const staleCode = await codeOf(router.patchText(
    target,
    [{ lineNumber: 1, oldLines: ['nope'], newLines: ['x'], isEndOfFile: false }],
    { version: '999:0:0' },
    undefined,
    undefined,
  ))
  check('patchText refuses a stale intent with FS_STALE_VERSION', staleCode === 'FS_STALE_VERSION', String(staleCode))
  const freshCode = hasMatcher
    ? await codeOf(router.patchText(target, parseHunksOf('-TWO\n+two\n'), { version: afterStat?.version }, undefined, undefined))
    : undefined
  if (hasMatcher) check('patchText accepts a fresh intent ({version} envelope)', freshCode === undefined, String(freshCode))
  else skip('patchText accepts a fresh intent', 'no @deepseek-ai/dsh-fs-patch in the peer root')

  const mismatchCode = hasMatcher
    ? await codeOf(router.patchText(target, [{ lineNumber: 1, oldLines: ['absent-line'], newLines: ['x'], isEndOfFile: false }], undefined, undefined, undefined))
    : undefined
  if (hasMatcher) check('an unmatched hunk reports FS_PATCH_MISMATCH', mismatchCode === 'FS_PATCH_MISMATCH', String(mismatchCode))
  else skip('an unmatched hunk reports FS_PATCH_MISMATCH', 'no @deepseek-ai/dsh-fs-patch in the peer root')

  const dirCode = await codeOf(router.patchText(remote('/root/src'), [], undefined, undefined, undefined))
  check('a directory target reports FS_NOT_REGULAR_FILE', dirCode === 'FS_NOT_REGULAR_FILE', String(dirCode))

  const crlf = makeSftp()
  crlf.files.set('/root/src/win.txt', Buffer.from('alpha\r\nbeta\r\n', 'utf8'))
  const crlfRouter = routerOver(crlf)
  if (hasMatcher) {
    const outcome = await crlfRouter.patchText(remote('/root/src/win.txt'), parseHunksOf('-beta\n+BETA\n'), undefined, undefined, undefined)
    check('patchText restores the stored CRLF style on publish',
      crlf.files.get('/root/src/win.txt').toString('utf8') === 'alpha\r\nBETA\r\n' && outcome?.after === 'alpha\nBETA\n',
      JSON.stringify(crlf.files.get('/root/src/win.txt').toString('utf8')))
  } else {
    skip('patchText restores the stored CRLF style on publish', 'no @deepseek-ai/dsh-fs-patch in the peer root')
  }
}

// ---------------------------------------------------------------------------
// Section C: deleteFile semantics
// ---------------------------------------------------------------------------
console.log('\n[deleteFile: basis, guards, and refusal codes]')
{
  const double = makeSftp()
  double.files.set('/root/src/a.js', Buffer.from('keep me\n'))
  const router = routerOver(double)
  const target = remote('/root/src/a.js')

  const outcome = await router.deleteFile(target, undefined, undefined, undefined)
  check('deleteFile removes the file and reports the LF basis',
    !double.files.has('/root/src/a.js') && outcome?.before === 'keep me\n', JSON.stringify(outcome))

  double.files.set('/root/src/b.js', Buffer.from('x\n'))
  const stale = await codeOf(router.deleteFile(remote('/root/src/b.js'), { version: 'bad' }, undefined, undefined))
  check('deleteFile refuses a stale intent with FS_STALE_VERSION', stale === 'FS_STALE_VERSION', String(stale))
  check('the refused deletion leaves the file in place', double.files.has('/root/src/b.js'))

  const dirCode = await codeOf(router.deleteFile(remote('/root/src'), undefined, undefined, undefined))
  check('deleteFile refuses a directory with FS_NOT_REGULAR_FILE', dirCode === 'FS_NOT_REGULAR_FILE', String(dirCode))

  double.files.set('/root/src/bin.dat', Buffer.from([0x64, 0x00, 0x61]))
  const binary = await router.deleteFile(remote('/root/src/bin.dat'), undefined, undefined, undefined)
  check('a binary file deletes anyway with before: null',
    !double.files.has('/root/src/bin.dat') && binary?.before === null, JSON.stringify(binary))
}

// ---------------------------------------------------------------------------
// Section D: moveFile semantics
// ---------------------------------------------------------------------------
console.log('\n[moveFile: publish-then-remove, guards, retained source]')
{
  const double = makeSftp()
  double.files.set('/root/src/a.js', Buffer.from('contents\n'))
  const router = routerOver(double)

  const createOutcome = await router.moveFile(remote('/root/src/a.js'), remote('/root/src/b.js'), {}, undefined, undefined)
  check('moveFile to a fresh destination creates it and removes the source',
    createOutcome?.sourceDeleted === true &&
    createOutcome?.destination?.operation === 'create' &&
    double.files.get('/root/src/b.js').toString() === 'contents\n' &&
    !double.files.has('/root/src/a.js'),
    JSON.stringify(createOutcome))
  check('sourceBefore carries the moved text', createOutcome?.sourceBefore === 'contents\n', JSON.stringify(createOutcome?.sourceBefore))

  double.files.set('/root/src/c.js', Buffer.from('old destination\n'))
  double.files.set('/root/src/b.js', Buffer.from('moved content\n'))
  const updateOutcome = await router.moveFile(remote('/root/src/b.js'), remote('/root/src/c.js'), {}, undefined, undefined)
  check('moveFile over an existing destination reports update + the old basis',
    updateOutcome?.destination?.operation === 'update' &&
    updateOutcome?.destination?.before === 'old destination\n' &&
    updateOutcome?.destination?.after === 'moved content\n' &&
    double.files.get('/root/src/c.js').toString() === 'moved content\n',
    JSON.stringify(updateOutcome))

  const same = await codeOf(router.moveFile(remote('/root/src/c.js'), remote('/root/src/c.js'), {}, undefined, undefined))
  check('moving a file onto itself reports FS_SAME_TARGET', same === 'FS_SAME_TARGET', String(same))

  const mixed = await codeOf(router.moveFile(remote('/root/src/c.js'), { targetKey: '/tmp/local', displayPath: '/tmp/local' }, {}, undefined, undefined))
  check('a cross-world move is refused (FS_IO_ERROR), not silently dropped', mixed === 'FS_IO_ERROR', String(mixed))

  double.files.set('/root/src/d.js', Buffer.from('stable\n'))
  const stale = await codeOf(router.moveFile(remote('/root/src/d.js'), remote('/root/src/e.js'), { expectedSource: { version: 'bad' } }, undefined, undefined))
  check('moveFile refuses a stale source intent with FS_STALE_VERSION', stale === 'FS_STALE_VERSION', String(stale))

  double.files.set('/root/src/f.js', Buffer.from('mover\n'))
  double.files.set('/root/src/g.js', Buffer.from('occupied\n'))
  const occupied = await codeOf(router.moveFile(
    remote('/root/src/f.js'),
    remote('/root/src/g.js'),
    { expectedDestination: { kind: 'createIfAbsent' } },
    undefined,
    undefined,
  ))
  check('createIfAbsent over an existing destination reports FS_NOT_OBSERVED', occupied === 'FS_NOT_OBSERVED', String(occupied))

  double.files.set('/root/src/h.js', Buffer.from('doomed source\n'))
  // A separate double whose unlink refuses exactly the source path, so the
  // destination publishes but the source removal fails — the retained-source
  // shape the outcome must report instead of failing the whole move.
  const stuck = makeSftp({ failUnlinkOf: (p) => p === '/root/src/h.js' })
  stuck.files.set('/root/src/h.js', Buffer.from('doomed source\n'))
  const stuckRouter = new RemoteFileSystem({ engine: fakeEngine(stuck.sftp), base: {}, baseProto: {} })
  stuckRouter.addRoot(ALIAS, '/root')
  const retained = await stuckRouter.moveFile(remote('/root/src/h.js'), remote('/root/src/i.js'), {}, undefined, undefined)
  check('a failed source removal reports sourceDeleted: false with the failure',
    retained?.sourceDeleted === false &&
    retained?.sourceFailure?.code === 'FS_PERMISSION_DENIED' &&
    retained?.destination?.after === 'doomed source\n',
    JSON.stringify(retained))
  check('the destination stays published when the source removal fails',
    stuck.files.get('/root/src/i.js').toString() === 'doomed source\n')

  if (hasMatcher) {
    double.files.set('/root/src/j.js', Buffer.from('old text\n'))
    const patchedMove = await router.moveFile(remote('/root/src/j.js'), remote('/root/src/k.js'), { hunks: parseHunksOf('-old text\n+new text\n') }, undefined, undefined)
    check('moveFile applies hunks between the two effects',
      patchedMove?.destination?.after === 'new text\n' && double.files.get('/root/src/k.js').toString() === 'new text\n',
      JSON.stringify(patchedMove))
  } else {
    skip('moveFile applies hunks between the two effects', 'no @deepseek-ai/dsh-fs-patch in the peer root')
  }
}

// ---------------------------------------------------------------------------
// Section E: the editText guard regression
// ---------------------------------------------------------------------------
console.log('\n[editText: the intent envelope is unwrapped]')
{
  const double = makeSftp()
  double.files.set('/root/src/a.js', Buffer.from('hello\n'))
  const router = routerOver(double)
  const target = remote('/root/src/a.js')
  const info = await router.stat(target, undefined)

  const fresh = await router.editText(
    target,
    { oldString: 'hello', newString: 'hi', replaceAll: false },
    { version: info?.version },
    undefined,
    undefined,
  )
  check('a matching {version} intent edits (the guard reads the field, not the envelope)',
    fresh?.after === 'hi\n' && double.files.get('/root/src/a.js').toString() === 'hi\n',
    JSON.stringify(fresh))

  double.files.set('/root/src/b.js', Buffer.from('hello\n'))
  const stale = await codeOf(router.editText(
    remote('/root/src/b.js'),
    { oldString: 'hello', newString: 'hi', replaceAll: false },
    { version: 'wrong' },
    undefined,
    undefined,
  ))
  check('a mismatched {version} intent still reports FS_STALE_VERSION', stale === 'FS_STALE_VERSION', String(stale))
}

console.log(`\n=== ${passed} passed, ${failures} failed, ${skipped} skipped ===`)
process.exit(failures === 0 ? 0 : 1)

/** Parse a one-hunk unified-style snippet with the host's own parser when available. */
function parseHunksOf (snippet) {
  // The suite builds single hunks directly: parsePatch belongs to the host
  // package surface, and the shape is stable (lineNumber/context/old/new/EOF).
  const oldLines = []
  const newLines = []
  for (const line of snippet.split('\n')) {
    if (line.startsWith('-')) oldLines.push(line.slice(1))
    else if (line.startsWith('+')) newLines.push(line.slice(1))
  }
  return [{ lineNumber: 1, oldLines, newLines, isEndOfFile: false }]
}
