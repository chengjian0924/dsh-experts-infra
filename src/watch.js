/**
 * M5-1 — team hot reload.
 *
 * The harness caches completed skill catalogs; a provider refreshes them by
 * calling the `invalidate()` function handed to `registerProvider`
 * (SkillProviderControl, packages/skill/skill: "Invalidate completed catalogs
 * and notify consumers"). Without it a new or edited team only shows up after
 * a plugin reload — this module removes that restart.
 *
 * Layered, non-recursive `fs.watch` only: watching a root catches team
 * directories being added/removed, watching each team directory catches
 * `team.json` edits, and watching `<team>/experts` catches persona-card edits.
 * Non-recursive is deliberate: recursive watch is unavailable on Linux before
 * Node 20.13 and this package declares `engines.node >= 18` and is CI-tested
 * on ubuntu/windows at 18/20/22.
 *
 * Where watch is unsupported or fails (EPERM/ENOSPC/ERR_FEATURE_UNAVAILABLE_ON_
 * PLATFORM) the module degrades to a cheap mtime/size fingerprint poll, so the
 * behaviour is portable and the failure mode is latency, not silence.
 *
 * Everything is injected (fsWatch/stat/readdir/timers) so the state machine is
 * unit-testable without touching the real filesystem, and watcher/timer handles
 * are unref'd so a parked watcher can never hold a process open.
 */

import { watch as nodeWatch } from 'node:fs'
import { readdir as nodeReaddir, stat as nodeStat } from 'node:fs/promises'
import { join } from 'node:path'

const DEFAULTS = Object.freeze({
  debounceMs: 300,
  pollIntervalMs: 5000,
  maxWatchers: 256,
})

/**
 * Watch the team roots and fire `onChange` (debounced) whenever team data moves.
 *
 * @param services - `{ roots: Array<{path}>, onChange, fsWatch?, stat?, readdir?,
 *   setTimeout?, clearTimeout?, setInterval?, clearInterval?, debounceMs?,
 *   pollIntervalMs?, maxWatchers?, signal?, logger? }`
 * @returns `{ refresh, addRoots, mode, watched(), close() }` — `refresh()`
 *   re-lists the directory set and (re)attaches watchers; `addRoots()` merges
 *   extra roots lazily (a project-scoped root only becomes known once a session
 *   for that cwd is discovered); `mode` is `'watch'`, `'poll'`, or `'idle'`;
 *   `close()` is idempotent and safe to call from a disposal effect.
 */
export function createTeamWatcher(services) {
  const onChange = services.onChange
  const fsWatch = services.fsWatch ?? nodeWatch
  const stat = services.stat ?? nodeStat
  const readdir = services.readdir ?? nodeReaddir
  const setTimer = services.setTimeout ?? ((fn, ms) => globalThis.setTimeout(fn, ms))
  const clearTimer = services.clearTimeout ?? ((id) => globalThis.clearTimeout(id))
  const setPeriodic = services.setInterval ?? ((fn, ms) => globalThis.setInterval(fn, ms))
  const clearPeriodic = services.clearInterval ?? ((id) => globalThis.clearInterval(id))
  const debounceMs = services.debounceMs ?? DEFAULTS.debounceMs
  const pollIntervalMs = services.pollIntervalMs ?? DEFAULTS.pollIntervalMs
  const maxWatchers = services.maxWatchers ?? DEFAULTS.maxWatchers
  const logger = services.logger
  if (typeof onChange !== 'function') throw new TypeError('createTeamWatcher: onChange is required')

  const roots = []
  const rootPaths = new Set()
  const addRoot = (entry) => {
    const path = typeof entry === 'string' ? entry : entry?.path
    if (typeof path !== 'string' || path === '' || rootPaths.has(path)) return false
    rootPaths.add(path)
    roots.push({ path })
    return true
  }
  for (const entry of services.roots ?? []) addRoot(entry)

  const watchers = new Map() // path -> close()
  let timer = null
  let pollFingerprint = ''
  let closed = false
  let debounceHandle = null
  let pendingRefresh = false
  let warnedWatch = false
  let refreshInFlight = null
  let refreshAgain = false

  /** One change burst = one refresh + one invalidation, after debounceMs idle. */
  function markChange() {
    if (closed) return
    pendingRefresh = true
    if (debounceHandle !== null) return
    debounceHandle = setTimer(() => {
      debounceHandle = null
      if (closed) return
      pendingRefresh = false
      void runRefresh().catch((error) => logger?.warn?.(`dsh-experts: team watcher refresh failed: ${String(error)}`))
      try {
        onChange()
      } catch (error) {
        logger?.warn?.(`dsh-experts: team watcher invalidate failed: ${String(error)}`)
      }
    }, debounceMs)
    debounceHandle?.unref?.()
  }

  function attach(target) {
    if (closed || typeof fsWatch !== 'function') return false
    if (watchers.has(target) || watchers.size >= maxWatchers) return watchers.has(target)
    let handle
    try {
      handle = fsWatch(target, { persistent: false, recursive: false }, () => {
        if (closed) return
        markChange() // a team dir may have appeared/disappeared: the burst refresh re-lists
      })
    } catch (error) {
      if (!warnedWatch) {
        warnedWatch = true
        logger?.warn?.(`dsh-experts: team watch unavailable, falling back to ${pollIntervalMs}ms polling: ${String(error)}`)
      }
      return false
    }
    handle?.unref?.()
    watchers.set(target, () => {
      try {
        handle?.close?.()
      } catch {
        // already closed
      }
    })
    handle?.on?.('error', () => {
      watchers.delete(target)
      try {
        handle?.close?.()
      } catch {
        // already closed
      }
      startPolling() // one dead watcher must not silence hot reload
    })
    return true
  }

  async function listTeamDirs(root) {
    if (typeof readdir !== 'function') return []
    let entries
    try {
      entries = await readdir(root, { withFileTypes: true })
    } catch {
      return [] // missing root = nothing to watch (discovery skips it too)
    }
    return (entries ?? [])
      .filter(
        (entry) =>
          entry !== null &&
          typeof entry.name === 'string' &&
          !entry.name.startsWith('.') &&
          entry.name !== 'node_modules' &&
          (typeof entry.isDirectory !== 'function' || entry.isDirectory()),
      )
      .map((entry) => join(root, entry.name))
  }

  async function refresh() {
    if (closed) return
    const wanted = new Set()
    for (const root of roots) {
      wanted.add(root.path)
      for (const teamDir of await listTeamDirs(root.path)) {
        wanted.add(teamDir)
        wanted.add(join(teamDir, 'experts'))
      }
    }
    for (const [target, stop] of watchers) {
      if (wanted.has(target)) continue
      stop()
      watchers.delete(target)
    }
    let attached = 0
    for (const target of wanted) {
      if (watchers.has(target)) continue
      if (typeof stat === 'function') {
        try {
          const info = await stat(target)
          if (info !== null && typeof info.isDirectory === 'function' && !info.isDirectory()) continue
        } catch {
          continue // not there (yet): the root watcher will trigger a later refresh
        }
      }
      if (attach(target)) attached += 1
      if (watchers.size >= maxWatchers) break
    }
    if (attached === 0 && watchers.size === 0) startPolling()
  }

  /** Collapse concurrent refreshes: one in flight, at most one follow-up. */
  function runRefresh() {
    if (refreshInFlight !== null) {
      refreshAgain = true
      return refreshInFlight
    }
    refreshInFlight = (async () => {
      do {
        refreshAgain = false
        await refresh()
      } while (refreshAgain && !closed)
    })().finally(() => {
      refreshInFlight = null
    })
    return refreshInFlight
  }

  async function addRoots(newRoots) {
    if (closed) return false
    let changed = false
    for (const entry of newRoots ?? []) changed = addRoot(entry) || changed
    if (changed) await runRefresh()
    return changed
  }

  async function fingerprint() {
    if (typeof stat !== 'function') return ''
    const parts = []
    for (const root of roots) {
      parts.push(root.path)
      for (const teamDir of await listTeamDirs(root.path)) {
        for (const probe of [teamDir, join(teamDir, 'team.json'), join(teamDir, 'experts')]) {
          try {
            const info = await stat(probe)
            parts.push(`${probe}:${info?.mtimeMs}:${info?.size}`)
          } catch {
            parts.push(`${probe}:-`)
          }
        }
      }
    }
    return parts.join('|')
  }

  function stopPolling() {
    if (timer === null) return
    clearPeriodic(timer)
    timer = null
  }

  function startPolling() {
    if (closed || timer !== null) return
    timer = setPeriodic(() => {
      fingerprint()
        .then((value) => {
          if (pollFingerprint === '') {
            pollFingerprint = value // first sample is the baseline, not a change
            return
          }
          if (value === pollFingerprint) return
          pollFingerprint = value
          markChange()
        })
        .catch((error) => logger?.warn?.(`dsh-experts: team watcher poll failed: ${String(error)}`))
    }, pollIntervalMs)
    timer?.unref?.()
  }

  function close() {
    if (closed) return
    closed = true
    if (debounceHandle !== null) {
      clearTimer(debounceHandle)
      debounceHandle = null
    }
    stopPolling()
    for (const [, stop] of watchers) stop()
    watchers.clear()
  }

  services.signal?.addEventListener?.('abort', () => close(), { once: true })

  return {
    refresh: () => runRefresh(),
    addRoots,
    close,
    watched: () => [...watchers.keys()],
    get mode() {
      if (watchers.size > 0) return 'watch'
      return timer !== null ? 'poll' : 'idle'
    },
  }
}
