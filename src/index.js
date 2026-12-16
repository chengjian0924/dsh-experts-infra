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
import { discoverTeams, loadTeam } from './teams.js'
import { createWikiTracker, splitModel } from './wiki.js'
import { createEgressGuard } from './egress.js'

export const version = '0.1.0'
export const name = 'dsh-experts'
export const inject = ['skills', 'workingDirectory', 'llm']

/**
 * Plugin entry. Cordis passes the patch-layer `config` object; invalid config
 * fails loud (INVALID_CONFIG) rather than defaulting silently.
 */
export function apply(ctx, config = {}) {
  const resolved = resolveConfig(config)
  ctx.skills.registerProvider(() => ({
    name: resolved.providerName,
    list: async (options = {}) => discoverTeams(resolved, options),
    get: async (candidate, options = {}) => loadTeam(resolved, candidate, options),
  }))

  if (resolved.mentionEnabled) {
    const injector = createMentionInjector({
      resolved,
      discover: (options) => discoverTeams(resolved, { ...options, cwd: sessionCwd(ctx, options) }),
      load: (candidate) => loadTeam(resolved, candidate, {}),
      logger: ctx.logger,
      now: () => Date.now(),
      randomId: () => randomUuid(),
    })
    ctx.on('agent/pre-step', injector)
  }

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

  if (eventListeners.length > 0) {
    ctx.on('session/event', (session, event) => {
      for (const listen of eventListeners) listen(session, event)
    })
  }
}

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
