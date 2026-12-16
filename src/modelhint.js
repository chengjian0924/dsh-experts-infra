/**
 * M5-2 - modelHint drift auditor (post-hoc, observability only).
 *
 * Hard enforcement of the roster `modelHint` is out of plugin reach: the
 * subagent tool only exposes provider/model when the host sets
 * `modelSelection: true` (default false), and PreToolDecision explicitly
 * excludes input rewriting (docs/seams.md S6). What the plugin CAN do is
 * observe what the lead actually dispatched: every session-backed child
 * appends a `subagent/descriptor` event to its own session, and continuable
 * descriptors carry `agentProvider`/`agentModel` (verified against harness
 * snapshots and packages/subagent/subagent/src/descriptor.ts).
 *
 * Contract (deliberately weak so it can never break a session):
 * - one warning per child session, model names only (no user content),
 * - one-shot descriptors (no model fields) and unlabeled children are skipped,
 * - if the event feed never delivers descriptors, the auditor is silent:
 *   observability of child sessions is not proven on every host build,
 * - every internal error is swallowed into a single warn (fail-open).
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
 * @param services - `{ resolved, discoverCandidates?, logger? }`.
 *   `discoverCandidates` injects the team listing (defaults to none, which
 *   keeps the auditor inert); hints refresh lazily after a TTL so M5-1 hot
 *   reloads propagate without a per-event filesystem walk.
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
  const seenSessions = new Set() // child session ids already warned/skipped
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

  function onEvent(session, event) {
    try {
      if (event?.type !== 'subagent/descriptor') return
      const sessionId = session?.header?.id
      if (typeof sessionId !== 'string' || seenSessions.has(sessionId) || seenSessions.size >= AUDIT_LIMIT) return
      const data = event.data ?? {}
      // Persist one masked observation per child session: this is the only
      // proof that child descriptors reach the plugin feed at all (the feed
      // contract for child sessions is not verified on every host build).
      if (!observedSessions.has(sessionId)) {
        if (observedSessions.size >= AUDIT_LIMIT) return
        observedSessions.add(sessionId)
        try {
          session?.append?.('plugin:dsh-experts/modelhint', {
            outcome: 'observed',
            mode: typeof data.mode === 'string' ? data.mode : 'unknown',
            labelKind: classifyLabel(data.label),
            modelFields: typeof data.agentModel === 'string',
          })
        } catch {
          // observability never breaks the audit
        }
      }
      const label = typeof data.label === 'string' ? data.label : ''
      const match = /^(\S+)\s+expert:(\S+)$/.exec(label)
      if (match === null) return // lead/one-shot/main-session children are not roster-auditable
      if (typeof data.agentModel !== 'string') return // one-shot shape: no fields to audit
      seenSessions.add(sessionId)
      void check(sessionId, match[1], match[2], data.agentProvider, data.agentModel).catch(() => {})
    } catch (error) {
      logger?.warn?.(`dsh-experts: modelHint audit ignored an event: ${String(error)}`)
    }
  }

  async function check(sessionId, team, expertId, provider, model) {
    const map = await hintsMap()
    const hint = map.get(`${team}/${expertId}`)
    if (hint === undefined) return // no hint declared: nothing to be consistent with
    const actual = typeof provider === 'string' && provider !== '' ? `${provider}/${model}` : model
    if (actual === hint || model === hint || model.endsWith(hint) || hint.endsWith(model)) return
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
      observedSessions.clear()
      deviations = 0
    },
  }
}
