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
 * The host import stays dynamic (runtime graph, not a package dependency). A plugin
 * installed outside the host's own node_modules tree cannot resolve that bare
 * specifier (this repo has no node_modules/@deepseek-ai, and the active profile's
 * @deepseek-ai/ only carries cosmokit / dsh-client-ui-sidechat / schemastery — the
 * reason M3 outcomes were invisible all of 2026-12-22..28). So after the bare
 * specifier we try the packaged host module by absolute URL: `process.resourcesPath`
 * + `app.asar/dsh/node_modules/@deepseek-ai/dsh-session-store/lib/index.js`
 * (verified on this install 2026-12-28: the module loads and exports
 * `appendPluginRecord` as a function). `process.resourcesPath` is undefined under
 * plain node, so tests and CLI runs simply fall through to the warning.
 *
 * If every route fails we warn ONCE per channel and then skip records — an audit
 * outcome may be lost, but it must never break the session nor be faked. The
 * counters behind `stats()` (panel wikiOps) keep working either way, so a dropped
 * record never means a dropped outcome.
 */

import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

/** Only this file may spell out the record namespace; guard test enforces it. */
export const RECORD_NAMESPACE = 'plugin:dsh-experts/'

/** Host-side package that owns the ignorable plugin-record channel. */
export const SESSION_STORE_PACKAGE = '@deepseek-ai/dsh-session-store'

/** Where the packaged app keeps its own node_modules, relative to Resources. */
export const HOST_MODULE_ROOTS = ['app.asar/dsh/node_modules', 'app.asar/node_modules']

/**
 * Absolute import URLs to try after the bare specifier fails.
 * @param resourcesPath - Electron's `process.resourcesPath` (undefined in plain node).
 * @returns string[] of file URLs (empty when there is no packaged host tree).
 */
export function hostSessionStoreUrls(resourcesPath = process.resourcesPath) {
  if (typeof resourcesPath !== 'string' || resourcesPath === '') return []
  return HOST_MODULE_ROOTS.map((root) => pathToFileURL(join(resourcesPath, root, SESSION_STORE_PACKAGE, 'lib', 'index.js')).href)
}

/**
 * @param services - `{ recordSink?, logger? }`; `recordSink(session, type, data)`
 *   is the test seam.
 *   `hostSessionStoreUrls` overrides the packaged-host candidates (tests).
 * @param logger - plugin logger (warn on degradation, loud exactly once).
 * @param reasonLabel - short module tag used in rejection warnings
 *   (e.g. 'modelHint', 'wiki', 'egress') so each consumer's log wording stays
 *   stable for its own tests.
 * @returns record(session, type, data) - fire-and-forget audit record writer.
 */
export function createRecordChannel(services, logger, reasonLabel = 'audit') {
  let sinkState = 'unsettled' // unsettled | ok | unavailable
  const candidates = services.hostSessionStoreUrls ?? hostSessionStoreUrls()

  function takeAppender(module) {
    if (typeof module?.appendPluginRecord !== 'function') return undefined
    sinkState = 'ok'
    return module.appendPluginRecord
  }

  async function resolveRecordSink() {
    if (services.recordSink !== undefined) {
      sinkState = 'ok'
      return services.recordSink
    }
    let appender = undefined
    try {
      appender = takeAppender(await import(SESSION_STORE_PACKAGE))
    } catch {
      appender = undefined // not resolvable from this plugin's tree: try the host's own
    }
    if (appender !== undefined) return appender
    for (const url of candidates) {
      try {
        appender = takeAppender(await import(url))
      } catch {
        appender = undefined
      }
      if (appender !== undefined) return appender
    }
    if (sinkState !== 'unavailable') {
      sinkState = 'unavailable'
      logger?.warn?.(
        'dsh-experts: plugin-record channel unavailable (host node_modules does not expose dsh-session-store); ' +
          'outcomes stay in the log only',
      )
    }
    return null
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
