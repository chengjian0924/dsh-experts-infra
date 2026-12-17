/**
 * M5-2 - modelHint drift auditor (post-hoc, observability only).
 *
 * Hard enforcement of the roster `modelHint` is out of plugin reach: the
 * subagent tool only exposes provider/model when the host sets
 * `modelSelection: true` (default false), and PreToolDecision explicitly
 * excludes input rewriting (docs/seams.md S6). What the plugin CAN do is
 * observe what the lead actually dispatched.
 *
 * Signal sources, both appended to the child session's own log and both
 * delivered through the shared `session/event` feed:
 * - `subagent/descriptor` identifies the child (`label` = "<team> lead" /
 *   "<team> expert:<id>", composed by the workflow template). On harness
 *   0.2.2-rc.5 the write site also snapshots the dispatched model into the
 *   descriptor (`agentProvider`/`agentModel`); on 0.3.0-rc.1+ the descriptor
 *   carries only version/mode/provider/label (verified: dsh-subagent
 *   src/manager.ts startLocalNamed + a real child session log), so the actual
 *   model is taken from the child session's own `request/context` event
 *   (data.model / data.provider) instead.
 * - `request/context` arrives per LLM request; only the first one after the
 *   descriptor audits, so multi-turn children report once.
 *
 * Contract (deliberately weak so it can never break a session):
 * - one warning per child session, model names only (no user content),
 * - lead labels, unlabeled children and sessions without a roster hint are
 *   skipped after leaving a masked observation record,
 * - if the event feed never delivers child events, the auditor is silent:
 *   observability of child sessions is not proven on every host build,
 * - every internal error is swallowed into a single warn (fail-open).
 *
 * Records go through the host's plugin-record channel, NOT plain
 * session.append: a `plugin:`-typed record must be committed with the
 * ignorable marker by `appendPluginRecord` from '@deepseek-ai/dsh-session-store'
 * (plain append rejects plugin types, and any append made synchronously
 * inside a `session/event` listener is refused by the store's reentrancy
 * guard — dsh-session-store lib publicationEntry). Every record is therefore
 * deferred to a microtask after the dispatch boundary closes. When the
 * package cannot be resolved from this plugin's install location (external
 * plugins get no host node_modules chain), the channel degrades with one
 * warning while the drift warning above stays the primary output.
 */

const AUDIT_LIMIT = 1024 // bounded bookkeeping; auditing simply stops growing past it

/** Coarse label shape for the observation record: protocol tokens only, never the raw label (it is model-authored free text). */
function classifyLabel(label) {
  if (typeof label !== 'string' || label === '') return 'none'
  if (/^(\S+)\s+expert:(\S+)$/.test(label)) return 'expert'
  if (/^(\S+)\s+lead$/.test(label)) return 'lead'
  return 'other'
}

/**
 * @param services - `{ resolved, discoverCandidates?, logger?, recordSink? }`.
 *   `discoverCandidates` injects the team listing (defaults to none, which
 *   keeps the auditor inert); hints refresh lazily after a TTL so M5-1 hot
 *   reloads propagate without a per-event filesystem walk.
 *   `recordSink(session, type, data)` injects the plugin-record channel for
 *   tests; without it the auditor resolves `appendPluginRecord` from
 *   '@deepseek-ai/dsh-session-store' by a lazy dynamic import and degrades
 *   with one warning when the host package graph does not expose it.
 * @returns `{ onEvent, auditedCount, deviations, reset() }` - `onEvent` wires
 *   into the shared `session/event` dispatcher.
 */
export function createModelHintAuditor(services) {
  const { resolved, logger } = services
  const discover = services.discoverCandidates ?? (async () => [])
  const now = services.now ?? (() => Date.now())
  const ttlMs = services.hintTtlMs ?? 60_000

  let hints = null // Map("team/expert-id" -> modelHint string)
  let expiry = 0
  let refreshInFlight = null
  const seenSessions = new Set() // child session ids already audited or skipped
  const pending = new Map() // child session id -> { team, expertId } awaiting its first request/context
  const observedSessions = new Set() // ids with a persisted observation record
  let deviations = 0

  async function hintsMap() {
    if (hints !== null && expiry > now()) return hints
    if (refreshInFlight === null) {
      refreshInFlight = (async () => {
        const map = new Map()
        for (const candidate of await discover({})) {
          const team = candidate?.metadata?.team
          for (const expert of candidate?.metadata?.expertRoster ?? []) {
            if (typeof team === 'string' && typeof expert?.id === 'string' && typeof expert.modelHint === 'string') {
              map.set(`${team}/${expert.id}`, expert.modelHint)
            }
          }
        }
        return map
      })()
        .then((map) => {
          hints = map
          expiry = now() + ttlMs
          return map
        })
        .catch((error) => {
          logger?.warn?.(`dsh-experts: modelHint refresh failed, audit skipped: ${String(error)}`)
          return hints ?? new Map()
        })
        .finally(() => {
          refreshInFlight = null
        })
    }
    return refreshInFlight
  }

  /** Best-effort masked record; never lets a persistence failure break the audit. */
  let sinkState = 'unsettled' // unsettled | ok | unavailable
  function resolveRecordSink() {
    if (services.recordSink !== undefined) return Promise.resolve(services.recordSink)
    // Dynamic import keeps the plugin importable when the host package graph
    // does not expose dsh-session-store to external installs.
    return import('@deepseek-ai/dsh-session-store')
      .then((module) => {
        if (typeof module.appendPluginRecord !== 'function') throw new TypeError('appendPluginRecord is not exported')
        sinkState = 'ok'
        return module.appendPluginRecord
      })
      .catch(() => {
        if (sinkState !== 'unavailable') {
          sinkState = 'unavailable'
          logger?.warn?.(
            'dsh-experts: plugin-record channel unavailable (host node_modules does not expose dsh-session-store); ' +
              'audit outcomes stay in the log only',
          )
        }
        return null
      })
  }

  /**
   * Deferred to a microtask: appendPluginRecord refuses an append made while
   * the session/event dispatch that observed the event is still publishing
   * (reentrancy guard), and a `plugin:`-typed record must be committed with
   * the ignorable marker by that channel instead of plain session.append.
   */
  function record(session, data) {
    if (session === undefined || session === null) return
    queueMicrotask(() => {
      void resolveRecordSink().then((append) => {
        if (append === null) return
        try {
          append(session, 'plugin:dsh-experts/modelhint', data)
        } catch (error) {
          logger?.warn?.(`dsh-experts: modelHint record rejected: ${String(error)}`)
        }
      })
    })
  }

  function onEvent(session, event) {
    try {
      if (event?.type === 'subagent/descriptor') onDescriptor(session, event)
      else if (event?.type === 'request/context') onRequestContext(session, event)
    } catch (error) {
      logger?.warn?.(`dsh-experts: modelHint audit ignored an event: ${String(error)}`)
    }
  }

  function onDescriptor(session, event) {
    const sessionId = session?.header?.id
    if (typeof sessionId !== 'string' || seenSessions.has(sessionId) || pending.has(sessionId)) return
    if (seenSessions.size + pending.size >= AUDIT_LIMIT) return
    const data = event.data ?? {}
    // Persist one masked observation per child session: this is the only
    // proof that child descriptors reach the plugin feed at all (the feed
    // contract for child sessions is not verified on every host build).
    if (!observedSessions.has(sessionId)) {
      if (observedSessions.size >= AUDIT_LIMIT) return
      observedSessions.add(sessionId)
      record(session, {
        outcome: 'observed',
        mode: typeof data.mode === 'string' ? data.mode : 'unknown',
        labelKind: classifyLabel(data.label),
        modelFields: typeof data.agentModel === 'string',
      })
    }
    const label = typeof data.label === 'string' ? data.label : ''
    const match = /^(\S+)\s+expert:(\S+)$/.exec(label)
    if (match === null) {
      seenSessions.add(sessionId) // lead/one-shot/main-session children are not roster-auditable
      return
    }
    if (typeof data.agentModel === 'string') {
      // Host builds that snapshot the dispatched model into the descriptor
      // (0.2.2-rc.5 manager.ts): audit immediately.
      seenSessions.add(sessionId)
      void check(session, match[1], match[2], data.agentProvider, data.agentModel).catch(() => {})
      return
    }
    // 0.3.0-rc.1+ descriptor carries no model fields: the actual model
    // surfaces on this child session's first `request/context` event.
    pending.set(sessionId, { team: match[1], expertId: match[2] })
  }

  function onRequestContext(session, event) {
    const sessionId = session?.header?.id
    if (typeof sessionId !== 'string' || !pending.has(sessionId)) return
    const data = event.data ?? {}
    if (typeof data.model !== 'string' || data.model === '') return
    const { team, expertId } = pending.get(sessionId)
    pending.delete(sessionId)
    seenSessions.add(sessionId)
    void check(session, team, expertId, data.provider, data.model).catch(() => {})
  }

  async function check(session, team, expertId, provider, model) {
    const map = await hintsMap()
    const hint = map.get(`${team}/${expertId}`)
    if (hint === undefined) {
      // no hint declared: nothing to be consistent with
      record(session, { outcome: 'no-hint', labelKind: 'expert' })
      return
    }
    const actual = typeof provider === 'string' && provider !== '' ? `${provider}/${model}` : model
    const drifted = !(actual === hint || model === hint || model.endsWith(hint) || hint.endsWith(model))
    record(session, { outcome: drifted ? 'drift' : 'consistent', labelKind: 'expert' })
    if (!drifted) return
    deviations += 1
    logger?.warn?.(
      `dsh-experts: modelHint drift: ${team}/${expertId} dispatched on ${actual}, roster hint is ${hint} ` +
        '(plugin cannot force models unless the host enables modelSelection; see docs/seams.md S6)',
    )
  }

  return {
    onEvent,
    get auditedCount() {
      return seenSessions.size
    },
    get deviations() {
      return deviations
    },
    get observedCount() {
      return observedSessions.size
    },
    /** Drop cached hints and per-session marks (tests / hot-reload edge). */
    reset() {
      hints = null
      expiry = 0
      seenSessions.clear()
      pending.clear()
      observedSessions.clear()
      deviations = 0
    },
  }
}
