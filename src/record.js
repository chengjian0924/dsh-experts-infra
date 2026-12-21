/**
 * Shared plugin record channel (S17).
 *
 * Session persistence validates stored logs against a CLOSED event vocabulary
 * (storage-contract `validateStoredEvents`): a reader refuses any unknown event
 * type whose envelope lacks `ignorable: true`, and live `Session.append()`
 * cannot set that marker — so a raw `plugin:dsh-experts/*` append permanently
 * breaks history loading for the affected session. The supported write channel
 * is `appendPluginRecord(session, type, data)` from
 * `@deepseek-ai/dsh-session-store`, the same channel the host's own
 * timeline/worktree records use. Evidence: docs/seams.md S17.
 *
 * The host import stays dynamic (runtime graph, not a package dependency). If
 * resolution fails we warn ONCE per channel and then skip records — an audit
 * outcome may be lost, but it must never break the session nor be faked.
 */

/** Only this file may spell out the record namespace; guard test enforces it. */
export const RECORD_NAMESPACE = 'plugin:dsh-experts/'

/**
 * @param services - `{ recordSink?, logger? }`; `recordSink(session, type, data)`
 *   is the test seam.
 * @param logger - plugin logger (warn on degradation, loud exactly once).
 * @param reasonLabel - short module tag used in rejection warnings
 *   (e.g. 'modelHint', 'wiki', 'egress') so each consumer's log wording stays
 *   stable for its own tests.
 * @returns record(session, type, data) - fire-and-forget audit record writer.
 */
export function createRecordChannel(services, logger, reasonLabel = 'audit') {
  let sinkState = 'unsettled' // unsettled | ok | unavailable
  function resolveRecordSink() {
    if (services.recordSink !== undefined) return Promise.resolve(services.recordSink)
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
              'outcomes stay in the log only',
          )
        }
        return null
      })
  }

  /**
   * Deferred to a microtask: appendPluginRecord rejects an append made while
   * the session/event dispatch that observed the event is still publishing
   * (reentrancy guard), so the record commits just after the event settles.
   */
  return function record(session, type, data) {
    if (session === undefined || session === null) return
    queueMicrotask(() => {
      void resolveRecordSink().then((append) => {
        if (append === null) return
        try {
          append(session, type, data)
        } catch (error) {
          logger?.warn?.(`dsh-experts: ${reasonLabel} record rejected: ${String(error)}`)
        }
      })
    })
  }
}
