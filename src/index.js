/**
 * dsh-experts — DeepSeek Harness bundle.
 *
 * Registers one skill provider on `ctx.skills`. Every discovered team
 * directory becomes a model-routable skill named `experts-<team>` whose body
 * is composed from the engine workflow template plus the team's roster,
 * persona cards, escalation matrix, and optional TEAM.md prose.
 *
 * M1 additionally listens on `agent/pre-step` to turn plain-text `@专家`
 * mentions into deterministic skill invocations (see src/mention.js).
 *
 * M3 listens on `session/event` to append redacted, LLM-written expert
 * turn summaries to the local wiki (see src/wiki.js).
 *
 * M5-1 watches the team roots so roster edits (new team, edited team.json or
 * persona card) take effect without a plugin restart: the skill provider calls
 * SkillProviderControl.invalidate() and the mention lexicon cache is dropped.
 *
 * M7-1 registers a read-only JSON route on the optional `webServer` service
 * (see src/web.js) feeding the Web UI expert panel (see client.js).
 *
 * Verified harness seams (see docs/seams.md 接点台账):
 * - `inject = ['skills']` (SkillRegistry service name)
 * - `ctx.skills.registerProvider(create)` with `{signal, invalidate}` control
 * - `ctx.on('agent/pre-step', …)` returning PreStepDecision (runtime-tested §8-S1)
 * - user-role messages carry `source.kind === 'user'`; injections ride
 *   `source.kind === 'agent-inject'` (same channel as harness's own injects)
 */

import { resolveConfig } from './config.js'
import { createMentionInjector } from './mention.js'
import { pluginError } from './errors.js'
import { discoverTeams, loadTeam, teamRoots } from './teams.js'
import { createWikiTracker, splitModel } from './wiki.js'
import { createEgressGuard } from './egress.js'
import { createModelHintAuditor } from './modelhint.js'
import { createTeamWatcher } from './watch.js'
import { registerTeamsRoute } from './web.js'

export const version = '0.1.0'
export const name = 'dsh-experts'
export const inject = ['skills', 'workingDirectory', 'llm']

/**
 * Plugin entry. Cordis passes the patch-layer `config` object; invalid config
 * fails loud (INVALID_CONFIG) rather than defaulting silently.
 */
export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config)

  // ---------- M5-1 team hot reload ----------
  // The harness caches completed skill catalogs, so a roster edit stays invisible
  // until the provider calls SkillProviderControl.invalidate(). One watcher drives
  // every consumer of team data: the harness catalog and the M1 mention lexicon.
  // Roots grow lazily because the project root depends on a session cwd, which is
  // only known once list() runs for that session.
  const invalidators = new Set()
  let injector = null
  let watcher = null

  const invalidateAll = () => {
    for (const invalidate of invalidators) {
      try {
        invalidate()
      } catch (error) {
        ctx.logger?.warn?.(`dsh-experts: invalidate failed: ${String(error)}`)
      }
    }
  }

  const notifyRoots = async (cwd) => {
    if (watcher === null) return
    try {
      await watcher.addRoots(await teamRoots(resolved, typeof cwd === 'string' && cwd !== '' ? cwd : undefined))
    } catch (error) {
      ctx.logger?.warn?.(`dsh-experts: team root refresh failed: ${String(error)}`)
    }
  }

  if (resolved.mentionEnabled) {
    injector = createMentionInjector({
      resolved,
      discover: (options) => discoverTeams(resolved, { ...options, cwd: sessionCwd(ctx, options) }),
      load: (candidate) => loadTeam(resolved, candidate, {}),
      logger: ctx.logger,
      now: () => Date.now(),
      randomId: () => randomUuid(),
    })
    ctx.on('agent/pre-step', injector)
    invalidators.add(injector.invalidate)
  }

  // registerProvider invokes create() synchronously and binds its own disposer to
  // the current cordis layer: fiber disposal unregisters the provider and aborts
  // control.signal. That abort is the watcher's only teardown edge; the plugin uses
  // no unverified host APIs such as ctx.effect or ctx.scope.
  ctx.skills.registerProvider((control) => {
    const invalidateCatalog = () => control.invalidate()
    invalidators.add(invalidateCatalog)
    control.signal.addEventListener(
      'abort',
      () => {
        invalidators.delete(invalidateCatalog)
        watcher?.close()
        watcher = null
      },
      { once: true },
    )

    if (resolved.teamWatchEnabled && watcher === null) {
      watcher = createTeamWatcher({
        roots: [],
        onChange: invalidateAll,
        signal: control.signal,
        debounceMs: resolved.teamWatchDebounceMs,
        pollIntervalMs: resolved.teamWatchPollIntervalMs,
        maxWatchers: resolved.teamWatchMaxWatchers,
        logger: ctx.logger,
      })
      void watcher
        .refresh()
        .catch((error) => ctx.logger?.warn?.(`dsh-experts: team watcher start failed: ${String(error)}`))
      void notifyRoots(undefined)
    }

    return {
      name: resolved.providerName,
      list: async (options = {}) => {
        await notifyRoots(options.cwd ?? sessionCwd(ctx, options))
        return discoverTeams(resolved, options)
      },
      get: async (candidate, options = {}) => loadTeam(resolved, candidate, options),
    }
  })
  // M3/M4 share one session/event dispatcher: wiki needs turn facts, egress
  // needs subagent/catalog lineage. Both are best-effort observers.
  const eventListeners = []

  if (resolved.wikiEnabled) {
    if (ctx.llm?.stream === undefined) {
      throw pluginError('dsh-experts: ctx.llm.stream is unavailable; set wikiEnabled=false or check the harness version', 'MODEL_UNAVAILABLE')
    }
    // Latest durable model/selection seen on any session. wiki.js tracks the
    // per-session value itself; this is only the cross-session fallback that
    // createWikiTracker reads through services.model().
    let lastSelection
    const tracker = createWikiTracker({
      resolved,
      dshHome: resolved.dshHome ?? defaultDshHome(),
      llm: ctx.llm,
      logger: ctx.logger,
      model: () => lastSelection,
      now: () => new Date(),
    })
    ctx.on('session/event', (session, event) => {
      if (event?.type === 'model/selection') {
        const provider = event.data?.provider
        const model = event.data?.model
        if (typeof provider === 'string' && typeof model === 'string') lastSelection = { provider, model }
      }
      tracker.onEvent(session, event)
    })
  }

  if (resolved.egressEnabled) {
    const guard = createEgressGuard({
      resolved,
      dshHome: resolved.dshHome ?? defaultDshHome(),
      logger: ctx.logger,
    })
    ctx.on('tools/pre-execute', guard.onPreExecute)
    eventListeners.push(guard.onEvent)
  }

  if (resolved.modelHintAuditEnabled) {
    // M5-2: observability-only drift audit; hints come from the same cached
    // discovery the provider uses, so M5-1 invalidations propagate here too.
    const auditor = createModelHintAuditor({
      resolved,
      discoverCandidates: async (options) => discoverTeams(resolved, options ?? {}),
      logger: ctx.logger,
    })
    eventListeners.push(auditor.onEvent)
  }

  if (eventListeners.length > 0) {
    ctx.on('session/event', (session, event) => {
      for (const listen of eventListeners) listen(session, event)
    })
  }

  // ---------- M7-1 read-only web panel ----------
  // The panel data bridge rides the optional `webServer` service; profiles
  // without one (headless/CLI runs) skip route registration and everything
  // above keeps working. The nested ctx.inject fiber owns the route effect:
  // service loss disposes it automatically.
  ctx.inject(['webServer'], (hostCtx) => {
    registerTeamsRoute(hostCtx, {
      resolved,
      discover: async (options = {}) => discoverTeams(resolved, options),
      logger: ctx.logger,
    })
  })
}

/**
 * A signal that aborts when this plugin's fiber is disposed, so the watcher stops
 * before teardown rather than holding a timer/fd on a dead registration.
 */
function defaultDshHome() {
  const env = process.env.DSH_HOME
  if (typeof env === 'string' && env.trim() !== '') return env.trim()
  return undefined // wiki.js falls back to homedir()/.dsh
}

/** Best-effort session cwd; discovery degrades to the provider default. */
function sessionCwd(ctx, options) {
  if (typeof options.cwd === 'string' && options.cwd !== '') return options.cwd
  try {
    const agent = options.agent
    if (agent?.session !== undefined) return ctx.workingDirectory.get(agent.session)
  } catch {
    // working directory unavailable: fall through to default discovery roots
  }
  return options.cwd
}

function randomUuid() {
  if (globalThis.crypto?.randomUUID !== undefined) return globalThis.crypto.randomUUID()
  return `m1-${Date.now()}-${Math.random().toString(36).slice(2)}`
}
