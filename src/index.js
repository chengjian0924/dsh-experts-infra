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
 * M5-1 watches the bundled teams root so edits (team.json or persona card)
 * take effect without a plugin restart while developing the plugin: the skill
 * provider calls SkillProviderControl.invalidate() and the mention lexicon
 * cache is dropped. Shipped rosters change with the plugin version.
 *
 * M7-1 registers a read-only JSON route on the optional `webServer` service
 * (see src/web.js) feeding the Web UI expert panel (see client.js).
 *
 * M8 (2026-12-18) adds live team state: the panel disables teams/experts and
 * edits persona cards through the host settings namespace (`ctx.remote.settings`
 * client-side; `ctx.settings` node-side), and every consumer here reads the
 * three volatile keys (`disabledTeams`, `disabledExperts`, `teamEdits`)
 * through one live reader so writes take effect without a plugin remount.
 * (An explicit POST /api/dsh-experts/refresh ping existed in M8 but had zero
 * callers in the client; invalidation rides the routes' state-fingerprint
 * comparison instead — removed 2026-12-21 after the dead-code audit.)
 *
 * Verified harness seams (see docs/seams.md 接点台账):
 * - `inject = ['skills']` (SkillRegistry service name)
 * - `ctx.skills.registerProvider(create)` with `{signal, invalidate}` control
 * - `ctx.on('agent/pre-step', …)` returning PreStepDecision (runtime-tested §8-S1)
 * - user-role messages carry `source.kind === 'user'`; injections ride
 *   `source.kind === 'agent-inject'` (same channel as harness's own injects)
 */

import { liveCollectorEnabled, readTeamState, resolveConfig } from './config.js'
import { createMentionInjector } from './mention.js'
import { pluginError } from './errors.js'
import { discoverTeams, loadExpertDirectBody, loadTeam, teamRoots } from './teams.js'
import { createWikiTracker, splitModel } from './wiki.js'
import { createEgressGuard } from './egress.js'
import { createModelHintAuditor } from './modelhint.js'
import { createTeamWatcher } from './watch.js'
import { registerMentionMenuRoute, registerTeamsRoute } from './web.js'

export const version = '0.1.0'
export const name = 'dsh-experts'
export const inject = ['skills', 'llm']
// Host settings-form schema for the three live keys (src/schema.js resolves
// the host's schemastery; undefined on hosts without it, where the panel
// degrades to read-only).
export { Config } from './schema.js'

/**
 * Plugin entry. Cordis passes the patch-layer `config` object; invalid config
 * fails loud (INVALID_CONFIG) rather than defaulting silently.
 */
export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config)

  // ---------- M8 live team state ----------
  // Volatile settings writes call fiber.resolveConfig() on the running fiber,
  // so the settings service's describe() (which reads the fiber's effective
  // config) always answers fresh values — the verified live channel. The
  // settings service is core on DSH hosts; when it is absent this falls back
  // to the apply-time snapshot (writes still persist for the next start).
  let liveSettings = null
  ctx.inject(['settings'], (settings) => {
    liveSettings = settings
    return () => {
      liveSettings = null
    }
  })
  const currentRawSettings = () => {
    if (liveSettings !== null) {
      try {
        const descriptor = liveSettings.describe().find((row) => row.ns === 'dsh-experts')
        if (descriptor !== undefined && descriptor.value !== null && typeof descriptor.value === 'object') {
          return descriptor.value
        }
      } catch (error) {
        ctx.logger?.warn?.(`dsh-experts: live settings read failed, falling back to startup config: ${String(error)}`)
      }
    }
    return config
  }
  const teamState = () => readTeamState(currentRawSettings())
  // M12: same live channel for the collector switch. wikiSink stays the
  // apply-time value (it is not volatile): it is what the collector would
  // actually write through. An invalid pair (switch on + non-mnemon sink)
  // throws INVALID_CONFIG at compose time instead of degrading silently.
  const collectorState = () => liveCollectorEnabled(currentRawSettings(), resolved.wikiSink)

  // ---------- M5-1 team hot reload ----------
  // The harness caches completed skill catalogs, so an edit stays invisible
  // until the provider calls SkillProviderControl.invalidate(). One watcher drives
  // every consumer of team data: the harness catalog and the M1 mention lexicon.
  // The bundled root is fixed, so roots are attached once at registration.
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

  if (resolved.mentionEnabled) {
    injector = createMentionInjector({
      resolved,
      discover: (options) => discoverTeams(resolved, { ...options, teamState }),
      load: (candidate) => loadTeam(resolved, candidate, { teamState, collectorState }),
      // 单专家正文（@团/专家 或 @中文头衔）：只组装这一位的人设卡 + 单专家协议。
      loadDirectBody: (team, expertId) => loadExpertDirectBody(resolved, team, expertId, { teamState }),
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
        roots: teamRoots(),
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
    }

    return {
      name: resolved.providerName,
      list: async (options = {}) => {
        return discoverTeams(resolved, { ...options, teamState })
      },
      get: async (candidate, options = {}) => loadTeam(resolved, candidate, { ...options, teamState, collectorState }),
    }
  })
  // M3/M4 share one session/event dispatcher: wiki needs turn facts, egress
  // needs subagent/catalog lineage. Both are best-effort observers.
  const eventListeners = []

  // M3 ops hint for the panel (2026-12-23): the tracker's outcome counters are
  // runtime state, so the route gets a callback instead of a snapshot. Stays
  // undefined when wikiEnabled=false — the payload then carries no wikiOps key.
  let wikiStats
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
    wikiStats = () => tracker.stats()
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
      discoverCandidates: async (options) => discoverTeams(resolved, { ...options, teamState }),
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
      discover: async (options = {}) => discoverTeams(resolved, { ...options, teamState }),
      teamState,
      onStateChange: invalidateAll,
      logger: ctx.logger,
      ...(wikiStats === undefined ? {} : { wikiStats }),
    })
    // P3 composer '@' menu: same discovery, mention-derived payload; the
    // client module's inputTriggers source consumes it.
    registerMentionMenuRoute(hostCtx, {
      resolved,
      discover: async (options = {}) => discoverTeams(resolved, { ...options, teamState }),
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

function randomUuid() {
  if (globalThis.crypto?.randomUUID !== undefined) return globalThis.crypto.randomUUID()
  return `m1-${Date.now()}-${Math.random().toString(36).slice(2)}`
}
