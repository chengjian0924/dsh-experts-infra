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
 * Route contract (both routes: GET/HEAD only, 405 otherwise with an Allow
 * header, 400 on any query string, 500 {"error":{code,message}} failing loud
 * with the engine's precise path — 宪法红线 2):
 *   GET  /api/dsh-experts/teams
 *     200 {"provider", "teams":[{skillName, team, displayName?, description,
 *          whenToUse?, workflow, coordinator, source, rank, experts:[{id, role,
 *          modelHint?, card}], disabledExperts?:[{id, role, modelHint?, card}],
 *          escalations:[{from,to,when,priority}],
 *          reportLanguage, knowledge:{mcp:{server}}?, teamProse?}]} —
 *          `complete:false` is appended when an abort raced the scan
 *          (SkillCandidate observation semantics). M7-1b detail fields
 *          (escalations/reportLanguage/knowledge/teamProse) mirror the
 *          manifest exactly; teamProse is bounded by MAX_TEAM_PROSE_BYTES.
 *   GET  /api/dsh-experts/mention-menu
 *     200 {"provider", "teams":[{name, label?, displayName?, description, search}],
 *          "lexicon":[term, …]} — the composer '@' dropdown payload (P3).
 *          `name` is the team id (kept in the pick payload for fallback; the
 *          engine lexicon carries id + skillName + displayName, and the composer
 *          inserts the Chinese displayName when declared — 2026-12-18),
 *          `label` the coordinator persona title when the card declares one,
 *          `displayName` the team's Chinese label when declared (section header),
 *          `search` a lowercased haystack for the client-side query filter.
 *          Derivation reuses mention.js pure functions so menu, panel and
 *          agent/pre-step can never disagree on what `@<term>` claims.
 *   POST /api/dsh-experts/refresh
 *     200 {"ok":true} — panel write-through invalidation ping (M8). The
 *          client posts once after every successful settings write; the
 *          handler runs the shared invalidator (provider catalog + mention
 *          lexicon). GET/HEAD 405; a request body 400 (fail loud 红线 2).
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
import { buildLexicon, extractTeamDefinition, toLexiconAliases } from './mention.js'
import { hasLiveConfig, schemasteryProbe } from './schema.js'
import { discoverTeams } from './teams.js'

const TEAMS_ROUTE_PATH = '/api/dsh-experts/teams'
const MENTION_MENU_ROUTE_PATH = '/api/dsh-experts/mention-menu'
const REFRESH_ROUTE_PATH = '/api/dsh-experts/refresh'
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
  return registerApiRoute(hostCtx, {
    functionName: 'registerTeamsRoute',
    path: TEAMS_ROUTE_PATH,
    resolved,
    discover,
    logger,
    serialize: serializeTeams,
  })
}

/**
 * Register the read-only mention-menu API route on an acquired webServer.
 *
 * Serves the composer '@' dropdown registered by client.js's inputTriggers
 * source. `resolved`'s mention configuration (aliases, extra terms,
 * arbitration) feeds buildLexicon exactly as the agent/pre-step does.
 *
 * @param {{webServer: {register(route: object): () => void}}} hostCtx context
 *   that already resolved the webServer service (from ctx.inject).
 * @param {{resolved: object, discover?: (options: object) => Promise<object>, logger?: object}} options
 * @returns {() => void} disposer removing the route.
 * @throws INVALID_CONFIG when arguments do not match the contract (红线 2).
 */
export function registerMentionMenuRoute(hostCtx, { resolved, discover, logger } = {}) {
  return registerApiRoute(hostCtx, {
    functionName: 'registerMentionMenuRoute',
    path: MENTION_MENU_ROUTE_PATH,
    resolved,
    discover,
    logger,
    serialize: serializeMentionMenu,
  })
}

/**
 * Shared registration skeleton for both read-only API routes: argument
 * validation under the public wrapper's name, discovery defaulting, and one
 * exact-path WebResourceRoute whose disposer the caller owns.
 */
function registerApiRoute(hostCtx, { functionName, path, resolved, discover, logger, serialize, teamState, onStateChange }) {
  if (hostCtx === null || typeof hostCtx !== 'object' || typeof hostCtx.webServer?.register !== 'function') {
    throw pluginError(
      `dsh-experts: ${functionName} requires a context carrying webServer.register (got ${typeof hostCtx})`,
      'INVALID_CONFIG',
    )
  }
  if (resolved === null || typeof resolved !== 'object') {
    throw pluginError(`dsh-experts: ${functionName} requires a resolved config object`, 'INVALID_CONFIG')
  }
  const listTeams = typeof discover === 'function' ? discover : async (options = {}) => discoverTeams(resolved, options)
  // M8 lazy guard (teams route): an external settings-page edit lands without
  // any panel POST /refresh, so each GET compares the live state to the last
  // one it served and invalidates the catalog/lexicon on a change. The first
  // GET only records the baseline.
  let stateBaseline = null

  const dispose = hostCtx.webServer.register({
    kind: 'exact',
    path,
    resource: (request) => {
      // M8 lazy state guard (teams route): an external settings-page edit
      // lands with no POST /refresh, so each request compares the live state
      // to the last served one and invalidates the catalog/lexicon on change.
      // The first request only records the baseline.
      if (typeof teamState === 'function') {
        const stateKey = JSON.stringify(teamState())
        if (stateBaseline !== null && stateBaseline !== stateKey && typeof onStateChange === 'function') {
          try {
            onStateChange()
          } catch (error) {
            logger?.warn?.(`dsh-experts: state-change invalidation failed on ${path}: ${String(error)}`)
          }
        }
        stateBaseline = stateKey
      }
      return apiResource(request, {
        path,
        discover: listTeams,
        logger,
        serialize: (candidates, complete) => serialize(resolved, candidates, complete),
      })
    },
  })
  return typeof dispose === 'function' ? dispose : () => {}
}

/**
 * Register the M8 refresh ping route on an acquired webServer.
 *
 * POST-only: the panel sends it right after a successful settings write so
 * the harness skill catalog and the mention lexicon invalidate immediately.
 * The route is a plain effect owned by the caller's ctx.inject fiber.
 *
 * @param {{webServer: {register(route: object): () => void}}} hostCtx context
 *   that already resolved the webServer service (from ctx.inject).
 * @param {{onRefresh: () => void, logger?: object}} options `onRefresh` runs
 *   the shared invalidator; it must never throw (wrapped, 500 on failure).
 * @returns {() => void} disposer removing the route.
 * @throws INVALID_CONFIG when arguments do not match the contract (红线 2).
 */
export function registerRefreshRoute(hostCtx, { onRefresh, logger } = {}) {
  if (hostCtx === null || typeof hostCtx !== 'object' || typeof hostCtx.webServer?.register !== 'function') {
    throw pluginError(
      'dsh-experts: registerRefreshRoute requires a context carrying webServer.register',
      'INVALID_CONFIG',
    )
  }
  if (typeof onRefresh !== 'function') {
    throw pluginError('dsh-experts: registerRefreshRoute requires an onRefresh function', 'INVALID_CONFIG')
  }
  const dispose = hostCtx.webServer.register({
    kind: 'exact',
    path: REFRESH_ROUTE_PATH,
    resource: async (request) => {
      const method = request?.method ?? 'GET'
      if (method !== 'POST') {
        return jsonResponse(405, {
          error: { code: 'METHOD_NOT_ALLOWED', message: `only POST is supported on ${REFRESH_ROUTE_PATH}` },
        }, { allow: 'POST' })
      }
      try {
        const url = new URL(request.url)
        if (url.search !== '') {
          return jsonResponse(400, { error: { code: 'BAD_REQUEST', message: `${REFRESH_ROUTE_PATH} takes no query parameters` } })
        }
        // Read and drain any body the client sent: refresh carries no data.
        const body = request.body === null || request.body === undefined ? '' : await request.text()
        if (body !== '') {
          return jsonResponse(400, { error: { code: 'BAD_REQUEST', message: `${REFRESH_ROUTE_PATH} takes no request body` } })
        }
      } catch (error) {
        return jsonResponse(400, { error: { code: 'BAD_REQUEST', message: `unreadable request: ${String(error?.message ?? error)}` } })
      }
      try {
        await onRefresh()
        return jsonResponse(200, { ok: true })
      } catch (error) {
        const code = typeof error?.code === 'string' ? error.code : 'REFRESH_FAILED'
        const message = String(error?.message ?? error)
        logger?.warn?.(`dsh-experts: ${REFRESH_ROUTE_PATH} failed: ${message}`)
        return jsonResponse(500, { error: { code, message } })
      }
    },
  })
  return typeof dispose === 'function' ? dispose : () => {}
}

/** Shared resource handler: serializer JSON on GET/HEAD, fail loud otherwise. */
async function apiResource(request, { path, discover, logger, serialize }) {
  const method = request?.method ?? 'GET'
  if (method !== 'GET' && method !== 'HEAD') {
    return jsonResponse(405, {
      error: { code: 'METHOD_NOT_ALLOWED', message: `only GET/HEAD is supported on ${path}` },
    }, { allow: 'GET, HEAD' })
  }

  try {
    // Reject a query string outright: the single bundled layer takes no
    // per-request scoping, and silently ignoring one would hide caller bugs.
    const url = new URL(request.url)
    if (url.search !== '') {
      return jsonResponse(400, { error: { code: 'BAD_REQUEST', message: `${path} takes no query parameters` } })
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
    const payload = serialize(candidates, Array.isArray(result) ? true : result.complete !== false)
    if (method === 'HEAD') return new Response(null, { status: 200, headers: { ...JSON_HEADERS } })
    return jsonResponse(200, payload)
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'DISCOVERY_FAILED'
    const message = String(error?.message ?? error)
    logger?.warn?.(`dsh-experts: ${path} failed: ${message}`)
    return jsonResponse(500, { error: { code, message } })
  }
}

/** Project the engine's skill candidates onto the panel's JSON shape. */
function serializeTeams(resolved, candidates, complete) {
  const teams = []
  for (const candidate of candidates) {
    const metadata = candidate?.metadata
    if (
      metadata?.team === undefined
      || !Array.isArray(metadata.expertRoster)
      || !Array.isArray(metadata.escalations)
      || (metadata.reportLanguage !== 'zh' && metadata.reportLanguage !== 'en')
    ) {
      throw pluginError(
        `dsh-experts: candidate ${JSON.stringify(candidate?.name)} is missing panel metadata (expertRoster/escalations/reportLanguage); candidates are borrowed from this provider only`,
        'INVALID_CONFIG',
      )
    }
    teams.push({
      skillName: candidate.name,
      team: metadata.team,
      ...(typeof metadata.displayName === 'string' && metadata.displayName !== ''
        ? { displayName: metadata.displayName }
        : {}),
      // M8 live-state flags (absent = active / stock roster):
      ...(metadata.disabled === true ? { disabled: true } : {}),
      ...(metadata.edited === true ? { edited: true } : {}),
      ...(Array.isArray(metadata.disabledExperts) ? { disabledExperts: metadata.disabledExperts } : {}),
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
      // M7-1b detail-view fields (strict: provider always emits them):
      escalations: metadata.escalations,
      reportLanguage: metadata.reportLanguage,
      // Optional manifest features stay optional in the payload:
      ...(metadata.knowledge?.mcp?.server === undefined
        ? {}
        : { knowledge: { mcp: { server: metadata.knowledge.mcp.server } } }),
      ...(typeof metadata.teamProse === 'string' && metadata.teamProse !== ''
        ? { teamProse: metadata.teamProse }
        : {}),
    })
  }
  return {
    provider: resolved.providerName,
    teams,
    // Host diagnostics (M8): why live settings forms are or are not
    // available — the schemastery probe from src/schema.js, so a host where
    // `Config` resolved to undefined says so precisely on the payload.
    liveConfig: {
      available: hasLiveConfig(),
      probe: schemasteryProbe(),
    },
    ...(complete === false ? { complete: false } : {}),
  }
}

/**
 * Project the engine's skill candidates onto the composer '@' menu payload.
 *
 * Team entries keep the dropdown dumb: `name` (team id) is both the pick
 * payload and an always-present engine lexicon term; `label` is the
 * coordinator persona card title (`# 专家：lead（演示负责人）` → `演示负责人`)
 * via the same CARD_TITLE extraction the pre-step lexicon uses; `search` is a
 * precomputed lowercase haystack. `experts` is the pick roster for the
 * composer expert button (coordinator pinned first, entries
 * `{id, coordinator?, label?}`) and is ignored by the '@' dropdown source.
 * The lexicon mirrors buildLexicon output —
 * including config aliases/extra terms — so draft decoration matches the
 * terms the host actually claims.
 */
function serializeMentionMenu(resolved, candidates, complete) {
  const pairs = []
  for (const candidate of candidates) {
    const metadata = candidate?.metadata
    if (
      typeof metadata?.team !== 'string'
      || metadata.team === ''
      || !Array.isArray(metadata.expertRoster)
      || typeof metadata.coordinator !== 'string'
      || metadata.coordinator === ''
    ) {
      throw pluginError(
        `dsh-experts: candidate ${JSON.stringify(candidate?.name)} is missing mention-menu metadata (team/expertRoster/coordinator); candidates are borrowed from this provider only`,
        'INVALID_CONFIG',
      )
    }
    // M8: a disabled team is not invocable, so it never enters the composer
    // menu, its lexicon terms, or the expert-button roster.
    if (metadata.disabled === true) continue
    pairs.push({ candidate, definition: extractTeamDefinition(candidate) })
  }

  const teams = pairs.map(({ candidate, definition }) => {
    const coordinatorId = candidate.metadata.coordinator
    const coordinator = definition.experts.find((expert) => expert.id === coordinatorId)
    // Composer-button roster: coordinator pinned first, manifest order after.
    const roster = [
      ...definition.experts.filter((expert) => expert.id === coordinatorId),
      ...definition.experts.filter((expert) => expert.id !== coordinatorId),
    ]
    const haystack = [
      definition.skillName,
      definition.team,
      candidate.description,
      ...(candidate.whenToUse === undefined ? [] : [candidate.whenToUse]),
      // The Chinese team label is searchable too, so typing 数字银行 surfaces
      // the team even though the inserted token stays the kebab id.
      ...(typeof candidate.metadata.displayName === 'string' && candidate.metadata.displayName !== ''
        ? [candidate.metadata.displayName]
        : []),
      // Persona titles only: expert ids are display-hidden (2026-12-18) and
      // must not stay searchable either.
      ...definition.experts.flatMap((expert) => (expert.cardTitle === undefined ? [] : [expert.cardTitle])),
    ]
    return {
      name: definition.team,
      ...(coordinator?.cardTitle === undefined ? {} : { label: coordinator.cardTitle }),
      // Team display name (displayName) — the composer groups experts under
      // this label so the team→expert containment reads as a section, not a
      // flat list. Falls back to `name` client-side when absent.
      ...(typeof candidate.metadata.displayName === 'string' && candidate.metadata.displayName !== ''
        ? { displayName: candidate.metadata.displayName }
        : {}),
      description: candidate.description,
      search: haystack.join(' ').toLowerCase(),
      experts: roster.map((expert) => ({
        id: expert.id,
        ...(expert.id === coordinatorId ? { coordinator: true } : {}),
        ...(expert.cardTitle === undefined ? {} : { label: expert.cardTitle }),
      })),
    }
  })

  const definitions = pairs.map((pair) => pair.definition)
  const aliases = toLexiconAliases({
    extraTerms: resolved.mentionExtraTerms,
    aliasMap: resolved.mentionAliases,
    definitions,
  })
  const lexicon = buildLexicon(definitions, aliases, resolved.mentionArbitration)
  return {
    provider: resolved.providerName,
    teams,
    lexicon: lexicon.map((entry) => entry.text),
    ...(complete === false ? { complete: false } : {}),
  }
}

function jsonResponse(status, payload, headers = {}) {
  return new Response(JSON.stringify(payload), { status, headers: { ...JSON_HEADERS, ...headers } })
}
