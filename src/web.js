/**
 * M7-1 web panel data bridge.
 *
 * Registers one read-only JSON resource route on the optional `webServer`
 * service so the Web UI expert panel can render the same roster the skill
 * provider serves. Discovery re-runs per request, so M5-1 hot reload plus a
 * panel refresh already shows roster edits — no second cache to invalidate.
 * Only the bundled layer exists (custom-team channels removed 2026-12-17),
 * so the route takes no per-request parameters.
 *
 * Route contract:
 *   GET  /api/dsh-experts/teams
 *     200 {"provider", "teams":[{skillName, team, description, whenToUse?,
 *          workflow, coordinator, source, rank, experts:[{id, role,
 *          modelHint?, card}]}]} — `complete:false` is appended when an abort
 *          raced the scan (SkillCandidate observation semantics).
 *     405 non-GET/HEAD (Allow header).
 *     500 {"error":{"code","message"}} — invalid team data fails loud (宪法
 *          红线 2) with the engine's precise path in the message.
 *
 * The bridge is inbound-only: it answers requests the profile's web server
 * already admits and initiates no outbound network access, performs no fs
 * writes (engine stays read-only, 宪法红线 4). Registering the route is an
 * effect owned by the nested context `ctx.inject(['webServer'], …)` creates,
 * so profiles without a web server simply skip it.
 *
 * Verified harness seams (docs/seams.md 接点台账):
 * - `webServer.register(WebResourceRoute)` with `{kind:'exact', path,
 *   resource(request) => Promise<Response>}` — cordis_inspect
 *   Service(webServer), 2026-12-17; dshmarket lib/routes.js precedent.
 * - `ctx.inject(['webServer'], hostCtx => …)` optional-service fiber —
 *   dshmarket lib/index.js:206.
 */

import { pluginError } from './errors.js'
import { discoverTeams } from './teams.js'

const TEAMS_ROUTE_PATH = '/api/dsh-experts/teams'
const JSON_HEADERS = {
  'content-type': 'application/json; charset=utf-8',
  'cache-control': 'no-store',
}

/**
 * Register the read-only teams API route on an acquired webServer.
 *
 * @param {{webServer: {register(route: object): () => void}}} hostCtx context
 *   that already resolved the webServer service (from ctx.inject).
 * @param {{resolved: object, discover?: (options: object) => Promise<object>, logger?: object}} options
 *   `discover` defaults to full-root discovery; tests inject a narrower one.
 * @returns {() => void} disposer removing the route.
 * @throws INVALID_CONFIG when arguments do not match the contract (红线 2).
 */
export function registerTeamsRoute(hostCtx, { resolved, discover, logger } = {}) {
  if (hostCtx === null || typeof hostCtx !== 'object' || typeof hostCtx.webServer?.register !== 'function') {
    throw pluginError(
      `dsh-experts: registerTeamsRoute requires a context carrying webServer.register (got ${typeof hostCtx})`,
      'INVALID_CONFIG',
    )
  }
  if (resolved === null || typeof resolved !== 'object') {
    throw pluginError('dsh-experts: registerTeamsRoute requires a resolved config object', 'INVALID_CONFIG')
  }
  const listTeams = typeof discover === 'function' ? discover : async (options = {}) => discoverTeams(resolved, options)

  const dispose = hostCtx.webServer.register({
    kind: 'exact',
    path: TEAMS_ROUTE_PATH,
    resource: (request) => teamsResource(request, resolved, listTeams, logger),
  })
  return typeof dispose === 'function' ? dispose : () => {}
}

/** Resource handler: answer GET/HEAD with the roster JSON, fail loud otherwise. */
async function teamsResource(request, resolved, discover, logger) {
  const method = request?.method ?? 'GET'
  if (method !== 'GET' && method !== 'HEAD') {
    return jsonResponse(405, {
      error: { code: 'METHOD_NOT_ALLOWED', message: `only GET/HEAD is supported on ${TEAMS_ROUTE_PATH}` },
    }, { allow: 'GET, HEAD' })
  }

  try {
    // Reject a query string outright: the single bundled layer takes no
    // per-request scoping, and silently ignoring one would hide caller bugs.
    const url = new URL(request.url)
    if (url.search !== '') {
      return jsonResponse(400, { error: { code: 'BAD_REQUEST', message: `${TEAMS_ROUTE_PATH} takes no query parameters` } })
    }
  } catch (error) {
    return jsonResponse(400, { error: { code: 'BAD_REQUEST', message: `unreadable request URL: ${String(error?.message ?? error)}` } })
  }

  try {
    const result = await discover({
      ...(request?.signal === undefined ? {} : { signal: request.signal }),
    })
    const candidates = Array.isArray(result) ? result : result?.candidates
    if (!Array.isArray(candidates)) {
      throw pluginError('dsh-experts: discovery returned neither a candidate list nor an observation', 'DISCOVERY_FAILED')
    }
    const payload = serializeTeams(resolved, candidates, Array.isArray(result) ? true : result.complete !== false)
    if (method === 'HEAD') return new Response(null, { status: 200, headers: { ...JSON_HEADERS } })
    return jsonResponse(200, payload)
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'DISCOVERY_FAILED'
    const message = String(error?.message ?? error)
    logger?.warn?.(`dsh-experts: ${TEAMS_ROUTE_PATH} failed: ${message}`)
    return jsonResponse(500, { error: { code, message } })
  }
}

/** Project the engine's skill candidates onto the panel's JSON shape. */
function serializeTeams(resolved, candidates, complete) {
  const teams = []
  for (const candidate of candidates) {
    const metadata = candidate?.metadata
    if (metadata?.team === undefined || !Array.isArray(metadata.expertRoster)) {
      throw pluginError(
        `dsh-experts: candidate ${JSON.stringify(candidate?.name)} is missing metadata.expertRoster; candidates are borrowed from this provider only`,
        'INVALID_CONFIG',
      )
    }
    teams.push({
      skillName: candidate.name,
      team: metadata.team,
      description: candidate.description,
      ...(candidate.whenToUse === undefined ? {} : { whenToUse: candidate.whenToUse }),
      workflow: metadata.workflow,
      coordinator: metadata.coordinator,
      source: candidate.source,
      rank: candidate.rank,
      experts: metadata.expertRoster.map((expert) => ({
        id: expert.id,
        role: expert.role,
        ...(expert.modelHint === undefined ? {} : { modelHint: expert.modelHint }),
        card: expert.card,
      })),
    })
  }
  return {
    provider: resolved.providerName,
    teams,
    ...(complete === false ? { complete: false } : {}),
  }
}

function jsonResponse(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), { status, headers: { ...JSON_HEADERS, ...headers } })
}
