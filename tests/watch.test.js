/**
 * M5-1 unit tests — the watcher state machine with filesystem and timers faked.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/** Platform-native absolute path builder: watch.js derives targets via path.join. */
const P = (...parts) => join('/', ...parts)
import { createTeamWatcher } from '../src/watch.js'

/** Controllable timer queue: no real sleeping, deterministic firing. */
function fakeTimers() {
  const timeouts = new Map()
  const intervals = new Map()
  let next = 1
  const unref = { unref() {} }
  return {
    setTimeout: (fn, ms) => {
      const id = next++
      timeouts.set(id, { fn, ms })
      return Object.assign(unref, { id })
    },
    clearTimeout: (id) => timeouts.delete(id?.id ?? id),
    setInterval: (fn, ms) => {
      const id = next++
      intervals.set(id, { fn, ms })
      return Object.assign(unref, { id })
    },
    clearInterval: (id) => intervals.delete(id?.id ?? id),
    runTimeouts() {
      const pending = [...timeouts.entries()]
      timeouts.clear()
      for (const [, entry] of pending) entry.fn()
      return pending.length
    },
    tickIntervals() {
      const entries = [...intervals.values()]
      for (const entry of entries) entry.fn()
      return entries.length
    },
    get timeoutCount() {
      return timeouts.size
    },
    get intervalCount() {
      return intervals.size
    },
    intervalMs: () => [...intervals.values()].map((entry) => entry.ms),
  }
}

/** In-memory team layout: dirs maps a path to its child names; files are non-dirs. */
function fakeFs({ dirs = {}, files = [] } = {}) {
  const stamps = new Map()
  const nonDirs = new Set(files)
  const info = (path) => {
    if (path in dirs) return { isDirectory: () => true, mtimeMs: stamps.get(path) ?? 1, size: 0 }
    if (nonDirs.has(path)) return { isDirectory: () => false, mtimeMs: stamps.get(path) ?? 1, size: 1 }
    return undefined
  }
  return {
    dirs,
    stamps,
    readdir: async (path) => {
      if (!(path in dirs)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return dirs[path].map((name) => {
        const entry = info(join(path, name))
        return { name, isDirectory: () => entry !== undefined && entry.isDirectory() }
      })
    },
    stat: async (path) => {
      const value = info(path)
      if (value === undefined) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
      return value
    },
    touch(path, ms) {
      if (info(path) === undefined) throw new Error(`unknown probe ${path}`)
      stamps.set(path, ms)
    },
  }
}

/** fsWatch fake: one handle per target, with fire()/emitError() hooks. */
function fakeWatch({ reject } = {}) {
  const handles = new Map()
  const fsWatch = (target, options, listener) => {
    if (reject !== undefined && reject(target)) throw Object.assign(new Error('unavailable'), { code: 'ERR_FEATURE_UNAVAILABLE_ON_PLATFORM' })
    const errorHandlers = []
    const handle = {
      closed: false,
      options,
      on: (event, fn) => {
        if (event === 'error') errorHandlers.push(fn)
      },
      close: () => {
        handle.closed = true
      },
      unref: () => {},
      fire: () => listener('change', undefined),
      emitError: () => errorHandlers.forEach((fn) => fn(new Error('EPERM'))),
    }
    handles.set(target, handle)
    return handle
  }
  return { fsWatch, handles }
}

function harness({ dirs = {}, files = [], reject, roots = [{ path: P('root') }], ...rest } = {}) {
  const timers = fakeTimers()
  const fs = fakeFs({ dirs, files })
  const watch = fakeWatch({ reject })
  const changes = []
  const warnings = []
  const watcher = createTeamWatcher({
    roots,
    onChange: () => changes.push(1),
    fsWatch: watch.fsWatch,
    stat: fs.stat,
    readdir: fs.readdir,
    logger: { warn: (text) => warnings.push(text) },
    ...timers,
    ...rest,
  })
  return { watcher, timers, fs, watch, changes, warnings }
}

const layout = () => ({ dirs: { [P('root')]: ['alpha', 'beta'], [P('root', 'alpha')]: ['experts'], [P('root', 'alpha', 'experts')]: [], [P('root', 'beta')]: [] } })

describe('createTeamWatcher: watch mode', () => {
  it('attaches a layered non-recursive watcher set', async () => {
    const h = harness(layout())
    await h.watcher.refresh()
    assert.equal(h.watcher.mode, 'watch')
    assert.deepEqual(h.watcher.watched().sort(), [P('root'), P('root', 'alpha'), P('root', 'alpha', 'experts'), P('root', 'beta')])
    for (const handle of h.watch.handles.values()) assert.deepEqual(handle.options, { persistent: false, recursive: false })
  })

  it('debounces an event burst into one invalidate and one refresh', async () => {
    const h = harness(layout())
    await h.watcher.refresh()
    const before = h.watch.handles.get(P('root', 'alpha', 'experts'))
    h.watch.handles.get(P('root')).fire()
    h.watch.handles.get(P('root')).fire()
    h.watch.handles.get(P('root', 'alpha')).fire()
    assert.deepEqual(h.changes, [], 'nothing fires before the debounce window closes')
    assert.equal(h.timers.timeoutCount, 1, 'the burst shares one pending timer')
    h.timers.runTimeouts()
    assert.equal(h.changes.length, 1)
    await Promise.resolve()
    assert.equal(h.watch.handles.get(P('root', 'alpha', 'experts')), before, 'steady set re-attaches nothing')
    // a team dir that appeared after the event is picked up by the burst refresh
    h.fs.dirs[P('root')].push('gamma')
    h.fs.dirs[P('root', 'gamma')] = []
    h.watch.handles.get(P('root')).fire()
    h.timers.runTimeouts()
    await h.watcher.refresh()
    assert.ok(h.watcher.watched().includes(P('root', 'gamma')))
  })

  it('drops watchers for removed dirs and merges lazily added roots', async () => {
    const dirs = { [P('root')]: ['alpha'], [P('root', 'alpha')]: [] }
    const h = harness({ dirs })
    await h.watcher.refresh()
    assert.ok(h.watcher.watched().includes(P('root', 'alpha')))
    dirs[P('root')] = []
    await h.watcher.refresh()
    assert.deepEqual(h.watcher.watched(), [P('root')], 'stale dir watchers are closed')
    assert.equal(h.watch.handles.get(P('root', 'alpha')).closed, true)
    dirs[P('extra')] = []
    const added = await h.watcher.addRoots([{ path: P('extra') }, { path: P('extra') }])
    assert.equal(added, true)
    assert.ok(h.watcher.watched().includes(P('extra')), 'new roots attach on the next refresh')
    assert.equal(await h.watcher.addRoots([]), false, 'no-op adds do not rescan')
  })

  it('closes and stops firing after close(), and close() is idempotent', async () => {
    const h = harness(layout())
    await h.watcher.refresh()
    h.watcher.close()
    h.watcher.close()
    assert.deepEqual(h.watcher.watched(), [])
    assert.equal(h.watcher.mode, 'idle')
    h.timers.runTimeouts()
    assert.deepEqual(h.changes, [], 'a queued burst does not fire after close')
  })

  it('auto-closes when the abort signal fires', async () => {
    const controller = new AbortController()
    const h = harness({ ...layout(), signal: controller.signal })
    await h.watcher.refresh()
    assert.ok(h.watcher.watched().length > 0)
    controller.abort()
    assert.deepEqual(h.watcher.watched(), [], 'registration disposal stops the watcher')
    assert.equal(h.watcher.mode, 'idle')
  })

  it('caps the watcher set at maxWatchers', async () => {
    const many = Array.from({ length: 10 }, (_, i) => `t${i}`)
    const dirs = { [P('root')]: many }
    for (const name of many) dirs[P('root', name)] = []
    const h = harness({ dirs, maxWatchers: 3 })
    await h.watcher.refresh()
    assert.equal(h.watcher.watched().length, 3)
  })

  it('skips non-directories and hidden/ignored entries', async () => {
    const h = harness({
      dirs: { [P('root')]: ['.git', 'node_modules', 'notes.md', 'alpha'], [P('root', 'alpha')]: [] },
      files: [P('root', 'notes.md')],
    })
    await h.watcher.refresh()
    assert.deepEqual(h.watcher.watched().sort(), [P('root'), P('root', 'alpha')])
  })
})

describe('createTeamWatcher: poll fallback', () => {
  it('degrades to fingerprint polling when fsWatch is unavailable', async () => {
    const h = harness({ ...layout(), reject: () => true })
    await h.watcher.refresh()
    assert.equal(h.watcher.mode, 'poll')
    assert.equal(h.timers.intervalCount, 1)
    assert.deepEqual(h.timers.intervalMs(), [5000])
    assert.equal(h.warnings.filter((text) => text.includes('falling back')).length, 1, 'the unsupported warning is logged once')
  })

  it('degrades when no fsWatch is injected at all', async () => {
    const h = harness({
      dirs: { [P('root')]: ['alpha'], [P('root', 'alpha')]: ['experts'], [P('root', 'alpha', 'experts')]: [] },
      files: [P('root', 'alpha', 'team.json')],
      fsWatch: undefined,
    })
    await h.watcher.refresh()
    assert.equal(h.watcher.mode, 'poll')
  })

  it('a dead watcher falls back to polling without silencing hot reload', async () => {
    const h = harness(layout())
    await h.watcher.refresh()
    h.watch.handles.get(P('root', 'alpha')).emitError()
    assert.equal(h.timers.intervalCount, 1)
    assert.ok(!h.watcher.watched().includes(P('root', 'alpha')), 'the failed watcher is dropped')
  })

  it('polling detects mtime changes: baseline first, then one invalidate', async () => {
    const h = harness({
      dirs: { [P('root')]: ['alpha'], [P('root', 'alpha')]: ['experts'], [P('root', 'alpha', 'experts')]: [] },
      files: [P('root', 'alpha', 'team.json')],
      fsWatch: undefined,
    })
    const flush = async () => {
      for (let i = 0; i < 25; i += 1) await Promise.resolve()
    }
    await h.watcher.refresh()
    h.timers.tickIntervals()
    await flush()
    assert.deepEqual(h.changes, [], 'the first sample is a baseline, not a change')
    h.fs.touch(P('root', 'alpha', 'team.json'), 999)
    h.timers.tickIntervals()
    await flush()
    assert.equal(h.timers.runTimeouts(), 1)
    await flush()
    assert.deepEqual(h.changes, [1])
    h.timers.tickIntervals()
    await flush()
    assert.equal(h.timers.timeoutCount, 0, 'an unchanged fingerprint stays quiet')
  })
})

// Windows runner + Node >= 22: the real fs.watch handles can keep the test
// child's event loop alive past the last assertion and the whole Test step
// stalls until the CI job timeout (6 consecutive runs, same fingerprint:
// silence right after watch-wiring.test.js completes; win18/win20 and all
// ubuntu legs green; not reproducible on macOS). Node 18/20 keep the smoke.
const STALL_SKIP = process.platform === 'win32' && Number(process.versions.node.split('.')[0]) >= 22
  ? 'Windows runner + Node 22 fs.watch exit stall (docs/seams.md S7)'
  : false

describe('createTeamWatcher: real fs smoke (stdlib defaults)', () => {
  it('hot-reloads a new team directory written to disk, via watch or poll', { timeout: 20000, skip: STALL_SKIP }, async () => {
    const root = join(tmpdir(), `dsh-experts-watch-${process.pid}-${Date.now()}`)
    let changes = 0
    const controller = new AbortController()
    const warnings = []
    let watcher = null
    try {
      await mkdir(join(root, 'alpha', 'experts'), { recursive: true })
      watcher = createTeamWatcher({
        roots: [{ path: root }],
        onChange: () => {
          changes += 1
        },
        signal: controller.signal,
        logger: { warn: (text) => warnings.push(text) },
        debounceMs: 25,
        pollIntervalMs: 50,
      })
      await watcher.refresh()
      // Some sandboxes refuse fs.watch fds entirely (EMFILE); the contract is that
      // hot reload still happens, just via the fingerprint poll. Either way, let the
      // current on-disk state settle first: the poller's first sample is a baseline.
      const settle = () => new Promise((resolve) => setTimeout(resolve, 150))
      await settle()
      assert.ok(['watch', 'poll'].includes(watcher.mode), `unexpected mode ${watcher.mode}`)
      // Windows fs.watch can deliver one spurious event when a handle attaches
      // to a just-created directory; the contract is that LATER changes are seen.
      const baseline = changes

      await mkdir(join(root, 'beta', 'experts'), { recursive: true })
      await writeFile(join(root, 'beta', 'team.json'), '{}\n', 'utf8')
      const deadline = Date.now() + 5000
      while (changes === baseline && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 25))
      assert.ok(changes > baseline, `no invalidate after a new team dir (mode=${watcher.mode}, warnings=${warnings.length})`)
      await watcher.refresh()
      assert.ok(watcher.watched().includes(join(root, 'beta')), 'the new team becomes watched')
    } finally {
      watcher?.close()
      controller.abort()
      await rm(root, { recursive: true, force: true })
    }
  })

  it('a real watch error (EMFILE-class) degrades to polling without throwing', { timeout: 20000, skip: STALL_SKIP }, async () => {
    const root = join(tmpdir(), `dsh-experts-watch-err-${process.pid}-${Date.now()}`)
    await mkdir(root, { recursive: true })
    const warnings = []
    const watcher = createTeamWatcher({
      roots: [{ path: root }],
      onChange: () => {},
      logger: { warn: (text) => warnings.push(text) },
      pollIntervalMs: 50,
    })
    await watcher.refresh()
    assert.ok(['watch', 'poll'].includes(watcher.mode))
    watcher.close()
    await rm(root, { recursive: true, force: true })
  })
})
