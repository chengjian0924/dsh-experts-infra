/**
 * Plugin config resolution. Cordis passes the `config:` object from the patch
 * layer; env overrides happen in cordis.patch.yml expressions, so here we only
 * validate what arrives. Unknown keys are rejected (typo protection).
 *
 * M8 (2026-12-18): three live team-state keys (disabledTeams, disabledExperts,
 * teamEdits) are validated here but deliberately excluded from the frozen
 * result — they are volatile on the host (settings-form editable) and arrive
 * as cosmokit live refs after `Config()` runs, so a apply-time snapshot would
 * go stale. Live consumers read them through readTeamState() instead.
 * M12 (2026-12-21) added a fourth live key, the collectorEnabled scalar:
 * resolveConfig keeps an apply-time boolean plus the raw handle, and every
 * compose re-reads it through liveCollectorEnabled() — wikiSink precondition
 * included, fail loud on an invalid late flip.
 */

import { pluginError } from './errors.js'
import { MCP_SERVER_NAME } from './mcp.js'
import { CARD_FENCE_PATTERN, MAX_CARD_BYTES } from './manifest.js'

const ALLOWED_KEYS = ['providerName', 'dshHome', 'mentionEnabled', 'mentionMatchMode', 'mentionAliases', 'mentionExtraTerms', 'mentionRenderBody', 'wikiEnabled', 'wikiPath', 'wikiModel', 'wikiMaxTokens', 'wikiRedactPatterns', 'wikiMaxTranscriptChars', 'wikiTimeoutMs', 'wikiTriggerScope', 'wikiSink', 'wikiMemoryStore', 'wikiMemoryDataDir', 'wikiMemoryBin', 'wikiReadEnabled', 'collectorEnabled', 'kbMemoryStore', 'collectorStateStore', 'collectorMinProbeHours', 'collectorRecollectWeeks', 'egressEnabled', 'egressBlockedTools', 'egressMcpAllowServers', 'teamWatchEnabled', 'teamWatchDebounceMs', 'teamWatchPollIntervalMs', 'teamWatchMaxWatchers', 'mentionArbitration', 'modelHintAuditEnabled', 'disabledTeams', 'disabledExperts', 'teamEdits']

/**
 * M10 collector state lives in its own memory space (2026-12-22 拍板). It used
 * to be a JSON file under dshHome; that path is unreachable for a sub-session's
 * file tools (workspace-write sandbox) and a workspace-relative replacement
 * would tie the watermark to the project directory. A memory-space entry is
 * global and writable from inside the sandbox by the mnemon tools themselves.
 */
export const DEFAULT_COLLECTOR_STATE_STORE = 'experts-kb-state'

const TEAM_EDIT_KEYS = ['team', 'description', 'whenToUse', 'experts']
const EXPERT_EDIT_KEYS = ['id', 'card']
const QUALIFIED_EXPERT_KEY = /^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/

/** Empty live team state: nothing disabled, nothing overridden. */
export const EMPTY_TEAM_STATE = Object.freeze({
  disabledTeams: Object.freeze([]),
  disabledExperts: Object.freeze([]),
  teamEdits: Object.freeze([]),
})

/**
 * M12: live read of the collector master switch, mirroring readTeamState()'s
 * channel (raw current settings object → unwrapLive). The volatile schema
 * field lets the panel flip collectorEnabled without a restart, so the
 * apply-time validation in resolveConfig cannot be the last word: the
 * wikiSink=mnemon precondition (宪法红线 2) is re-checked here at every
 * compose and fails loud when the collector is enabled against a sink that
 * cannot carry kb digests.
 * @param {object} config raw (possibly volatile-ref-bearing) settings values
 * @param {string} [wikiSink] effective sink the collector would write through
 * @returns {boolean}
 */
export function liveCollectorEnabled(config = {}, wikiSink = undefined) {
  const value = unwrapLive(config.collectorEnabled)
  if (value === undefined || value === null || value === false) return false
  if (value !== true) {
    throw pluginError(
      'dsh-experts: collectorEnabled must be a boolean',
      'INVALID_CONFIG',
      { got: String(value) },
    )
  }
  const sink = wikiSink !== undefined ? wikiSink : unwrapLive(config.wikiSink)
  if (sink !== 'mnemon') {
    throw pluginError(
      `dsh-experts: collectorEnabled was switched on but wikiSink is "${String(sink)}" — the experts-kb collector requires the mnemon sink; set wikiSink first or disable the collector`,
      'INVALID_CONFIG',
      { wikiSink: sink },
    )
  }
  return true
}

/**
 * Unwrap a cosmokit volatile live reference to its current value. Values
 * marked volatile in the schema (see schema.js) reach `apply()` as
 * `{ get() }` refs once the host loader has run `Config()`; plain values
 * (hosts without schemastery, unit tests) pass through unchanged.
 */
export function unwrapLive(value) {
  if (value !== null && typeof value === 'object' && typeof value.get === 'function') {
    return value.get()
  }
  return value
}

function nonEmptyString(value, fallback, field) {
  const resolved = value === null ? invalidNull(field) : value ?? fallback
  if (typeof resolved !== 'string' || resolved.trim() === '') {
    throw pluginError(`dsh-experts: ${field} must be a non-empty string`, 'INVALID_CONFIG')
  }
  return resolved.trim()
}

function strictBoolean(value, fallback, field) {
  const resolved = value === null ? invalidNull(field) : value ?? fallback
  if (typeof resolved !== 'boolean') {
    throw pluginError(`dsh-experts: ${field} must be a boolean`, 'INVALID_CONFIG')
  }
  return resolved
}

function stringArray(value, fallback, field) {
  const resolved = value === null ? invalidNull(field) : value ?? fallback
  if (!Array.isArray(resolved) || resolved.some((item) => typeof item !== 'string' || item.trim() === '')) {
    throw pluginError(`dsh-experts: ${field} must be an array of non-empty strings`, 'INVALID_CONFIG')
  }
  return resolved.map((item) => item.trim())
}

function invalidNull(field) {
  throw pluginError(`dsh-experts: ${field} must not be null (omit the key to use the default)`, 'INVALID_CONFIG')
}

/**
 * Collector state-file path: inline-rendered into skill bodies, so it must be
 * single-line markdown-safe text (no backticks, pipes, NUL or control chars),
 * same stance as manifest inline fields. Relative values are resolved against
 * dshHome by the caller.
 */
/** M4 blocked-tool entries: exact names or `prefix*` wildcards (trailing star only). */
function blockedTools(value) {
  const resolved = value === null ? invalidNull('egressBlockedTools') : value ?? ['web_search', 'web_fetch']
  if (!Array.isArray(resolved) || resolved.some((item) => typeof item !== 'string' || item.trim() === '')) {
    throw pluginError('dsh-experts: egressBlockedTools must be an array of non-empty strings', 'INVALID_CONFIG')
  }
  for (const entry of resolved) {
    const star = entry.indexOf('*')
    if (star === -1) continue
    if (star !== entry.length - 1) {
      throw pluginError(
        `dsh-experts: egressBlockedTools wildcard must be a trailing "*": ${JSON.stringify(entry)}`,
        'INVALID_CONFIG',
      )
    }
    if (star === 0) {
      throw pluginError(
        'dsh-experts: egressBlockedTools entry "*" would block every tool; name concrete tools or prefixes instead',
        'INVALID_CONFIG',
      )
    }
  }
  return resolved.map((entry) => entry.trim())
}

/**
 * M4 MCP allowlist (egressMcpAllowServers): undefined = no MCP gating (v0.1
 * compatibility); an array = only these MCP server names may be called inside
 * expert trees (empty array = block every mcp__* tool).
 */
function mcpAllowServers(value) {
  const resolved = value === null ? invalidNull('egressMcpAllowServers') : value
  if (resolved === undefined) return undefined
  if (!Array.isArray(resolved) || resolved.some((item) => typeof item !== 'string')) {
    throw pluginError('dsh-experts: egressMcpAllowServers must be an array of MCP server names', 'INVALID_CONFIG')
  }
  for (const server of resolved) {
    if (!MCP_SERVER_NAME.test(server)) {
      throw pluginError(
        `dsh-experts: egressMcpAllowServers entry must be an MCP server name ([A-Za-z0-9_-]{1,32}), got ${JSON.stringify(server)}`,
        'INVALID_CONFIG',
      )
    }
  }
  return Object.freeze(resolved.map((server) => server.trim()))
}

/** Validate and normalize raw plugin config into a frozen options object. */
export function resolveConfig(config = {}) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw pluginError('dsh-experts: config must be an object', 'INVALID_CONFIG')
  }
  // 2026-12-22：collectorStatePath 退役（状态改存 collectorStateStore 记忆空间）。
  // 残留键单独报错而不是落到泛化 unknown-key——红线 2 要求一次定位到字段并给出迁移键名。
  if ('collectorStatePath' in config) {
    throw pluginError(
      `dsh-experts: collectorStatePath was removed on 2026-12-22 (collector state is a memory-space entry now, not a file); use collectorStateStore (default ${DEFAULT_COLLECTOR_STATE_STORE}) instead`,
      'INVALID_CONFIG',
    )
  }
  const unknown = Object.keys(config).filter((key) => !ALLOWED_KEYS.includes(key))
  if (unknown.length > 0) {
    throw pluginError(
      `dsh-experts: unknown config key(s) ${unknown.join(', ')}; allowed: ${ALLOWED_KEYS.join(', ')}`,
      'INVALID_CONFIG',
    )
  }
  // Validate the live team-state keys once at apply time (fail loud early);
  // their live values are re-read through readTeamState() on every use.
  stringArray(unwrapLive(config.disabledTeams), [], 'disabledTeams')
  disabledExpertKeys(unwrapLive(config.disabledExperts))
  teamEdits(unwrapLive(config.teamEdits))
  if (config.dshHome !== undefined) nonEmptyString(config.dshHome, undefined, 'dshHome') // null is rejected here too
  const dshHome = config.dshHome === undefined ? undefined : config.dshHome.trim()
  const wikiSink = sinkMode(config.wikiSink)
  const wikiMemoryStore = optionalNonEmptyString(config.wikiMemoryStore, 'wikiMemoryStore')
  const wikiMemoryDataDir = optionalNonEmptyString(config.wikiMemoryDataDir, 'wikiMemoryDataDir')
  const wikiMemoryBin = config.wikiMemoryBin === undefined ? 'mnemon' : optionalNonEmptyString(config.wikiMemoryBin, 'wikiMemoryBin')
  if (wikiSink === 'mnemon' && wikiMemoryStore === undefined) {
    throw pluginError(
      'dsh-experts: wikiSink "mnemon" requires wikiMemoryStore (the dsh-mnemon memory-space store id to write into)',
      'INVALID_CONFIG',
    )
  }
  // M10 collector (knowledge-base cache sub-session). The policy is only
  // meaningful in memory-space mode: the collector writes kb digests into a
  // dsh-mnemon store via the mnemon tool surface. Enabling it otherwise is a
  // config mistake — fail loud instead of rendering a dead policy (红线 2).
  // Accept a volatile live ref (panel seam S13) as well as a plain value;
  // apply-time validation uses the current value only — teams.js re-checks
  // the wikiSink precondition when the live ref later flips.
  const collectorEnabled = strictBoolean(unwrapLive(config.collectorEnabled), false, 'collectorEnabled')
  if (collectorEnabled && wikiSink !== 'mnemon') {
    throw pluginError(
      'dsh-experts: collectorEnabled requires wikiSink "mnemon" (the collector caches knowledge-base summaries into a memory space)',
      'INVALID_CONFIG',
    )
  }
  const kbMemoryStore = nonEmptyString(config.kbMemoryStore, 'experts-kb', 'kbMemoryStore')
  const collectorMinProbeHours = positiveInt(config.collectorMinProbeHours, 6, 'collectorMinProbeHours')
  const collectorRecollectWeeks = positiveInt(config.collectorRecollectWeeks, 4, 'collectorRecollectWeeks')
  // 2026-12-22 拍板（内网取证，docs/seams.md §20 S18）：采集状态不再是文件——旧默认
  // `<dshHome>/experts/collector/kb-state.json` 在采集子会话的 workspace-write 沙箱内
  // 恒 `Operation not permitted`，改成工作区相对路径又把水位线绑死在单个项目目录上。
  // 状态改为 collectorStateStore 空间里的一条全局记忆（记忆工具不过文件沙箱，实测可用）。
  // store id 的 charset 门控在 compose.js：渲染进技能 body 前按 kb 空间同一 slug 校验。
  const collectorStateStore = nonEmptyString(config.collectorStateStore, DEFAULT_COLLECTOR_STATE_STORE, 'collectorStateStore')
  return Object.freeze({
    providerName: nonEmptyString(config.providerName, 'dsh-experts', 'providerName'),
    dshHome,
    mentionEnabled: strictBoolean(config.mentionEnabled, true, 'mentionEnabled'),
    mentionMatchMode: matchMode(config.mentionMatchMode),
    mentionExtraTerms: stringArray(config.mentionExtraTerms, [], 'mentionExtraTerms'),
    mentionAliases: aliasMap(config.mentionAliases),
    mentionRenderBody: strictBoolean(config.mentionRenderBody, true, 'mentionRenderBody'),
    wikiEnabled: strictBoolean(config.wikiEnabled, true, 'wikiEnabled'),
    wikiPath: nonEmptyString(config.wikiPath, 'wiki.md', 'wikiPath'),
    wikiModel: nonEmptyString(unwrapLive(config.wikiModel), 'follow', 'wikiModel'),
    // 默认 2000（原 600）：真机本会话 `seq7044 / turn26` 空正文的收尾 reason 是 `max-tokens` 而 text 块为零
    // （2026-12-30 行为观测：本机 njcb/auto 走高推理档，reasoning 计入 output 侧，600 全烧在思考里）。
    // 300 字纪要约 500-700 token，留出思考余量后 2000 仍是保守值。
    wikiMaxTokens: positiveInt(config.wikiMaxTokens, 2000, 'wikiMaxTokens'),
    wikiRedactPatterns: stringArray(config.wikiRedactPatterns, [], 'wikiRedactPatterns'),
    wikiMaxTranscriptChars: positiveInt(config.wikiMaxTranscriptChars, 16000, 'wikiMaxTranscriptChars'),
    wikiTimeoutMs: positiveInt(config.wikiTimeoutMs, 30000, 'wikiTimeoutMs'),
    wikiTriggerScope: triggerScope(config.wikiTriggerScope),
    wikiSink,
    wikiMemoryStore,
    wikiMemoryDataDir,
    wikiMemoryBin,
    wikiReadEnabled: strictBoolean(config.wikiReadEnabled, true, 'wikiReadEnabled'),
    collectorEnabled,
    // M12: raw handle for live re-reads (a volatile ref updates in place;
    // plain values stay plain). liveCollectorEnabled() is the only consumer.
    collectorEnabledLive: config.collectorEnabled,
    kbMemoryStore,
    collectorStateStore,
    collectorMinProbeHours,
    collectorRecollectWeeks,
    egressEnabled: strictBoolean(config.egressEnabled, true, 'egressEnabled'),
    egressBlockedTools: blockedTools(config.egressBlockedTools),
    egressMcpAllowServers: mcpAllowServers(config.egressMcpAllowServers),
    teamWatchEnabled: strictBoolean(config.teamWatchEnabled, true, 'teamWatchEnabled'),
    teamWatchDebounceMs: positiveInt(config.teamWatchDebounceMs, 300, 'teamWatchDebounceMs'),
    teamWatchPollIntervalMs: positiveInt(config.teamWatchPollIntervalMs, 5000, 'teamWatchPollIntervalMs'),
    teamWatchMaxWatchers: positiveInt(config.teamWatchMaxWatchers, 256, 'teamWatchMaxWatchers'),
    mentionArbitration: arbitration(config.mentionArbitration),
    modelHintAuditEnabled: strictBoolean(config.modelHintAuditEnabled, true, 'modelHintAuditEnabled'),
  })
}

/**
 * Live snapshot of the three volatile team-state keys. Volatile refs are
 * unwrapped and the values re-validated on every read, so a host-side
 * settings write that somehow bypasses schema validation still fails loud
 * here (红线 2) instead of silently poisoning discovery.
 * @param {Record<string, unknown>} config raw plugin config object
 */
export function readTeamState(config = {}) {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) {
    throw pluginError('dsh-experts: config must be an object', 'INVALID_CONFIG')
  }
  return Object.freeze({
    disabledTeams: Object.freeze(stringArray(unwrapLive(config.disabledTeams), [], 'disabledTeams')),
    disabledExperts: disabledExpertKeys(unwrapLive(config.disabledExperts)),
    teamEdits: teamEdits(unwrapLive(config.teamEdits)),
  })
}

/** disabledExperts entries are qualified "teamId/expertId" keys. */
function disabledExpertKeys(value) {
  const resolved = value === null ? invalidNull('disabledExperts') : value ?? []
  if (!Array.isArray(resolved) || resolved.some((item) => typeof item !== 'string' || item.trim() === '')) {
    throw pluginError('dsh-experts: disabledExperts must be an array of "teamId/expertId" keys', 'INVALID_CONFIG')
  }
  for (const entry of resolved) {
    if (!QUALIFIED_EXPERT_KEY.test(entry.trim())) {
      throw pluginError(
        `dsh-experts: disabledExperts entry must look like "teamId/expertId", got ${JSON.stringify(entry)}`,
        'INVALID_CONFIG',
      )
    }
  }
  return Object.freeze(resolved.map((item) => item.trim()))
}

/** Single-line, pipe-free inline text (same rule as manifest.js inline fields). */
function inlineTextField(value, field) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw pluginError(`dsh-experts: ${field} must be a non-empty string`, 'INVALID_CONFIG')
  }
  const trimmed = value.trim()
  if (/[\n\r|]/.test(trimmed)) {
    throw pluginError(`dsh-experts: ${field} must be single-line and pipe-free (it is inlined into the skill body tables)`, 'INVALID_CONFIG')
  }
  return trimmed
}

/**
 * teamEdits: ordered team overlays. One overlay per team (duplicates fail
 * loud); expert card overrides follow the manifest card rules byte-for-byte
 * (MAX_CARD_BYTES / CARD_FENCE_PATTERN from manifest.js — single source of
 * truth). Returns a frozen array of frozen overlays.
 */
function teamEdits(value) {
  const resolved = value === null ? invalidNull('teamEdits') : value ?? []
  if (!Array.isArray(resolved)) {
    throw pluginError('dsh-experts: teamEdits must be an array of team overlays', 'INVALID_CONFIG')
  }
  const seen = new Set()
  const out = []
  for (const [index, entry] of resolved.entries()) {
    if (entry === null || typeof entry !== 'object' || Array.isArray(entry)) {
      throw pluginError(`dsh-experts: teamEdits[${index}] must be an object`, 'INVALID_CONFIG')
    }
    const unknown = Object.keys(entry).filter((key) => !TEAM_EDIT_KEYS.includes(key))
    if (unknown.length > 0) {
      throw pluginError(
        `dsh-experts: teamEdits[${index}] has unknown key(s) ${unknown.join(', ')}; allowed: ${TEAM_EDIT_KEYS.join(', ')}`,
        'INVALID_CONFIG',
      )
    }
    if (typeof entry.team !== 'string' || entry.team.trim() === '') {
      throw pluginError(`dsh-experts: teamEdits[${index}].team must be a non-empty team id`, 'INVALID_CONFIG')
    }
    const team = entry.team.trim()
    if (seen.has(team)) {
      throw pluginError(`dsh-experts: teamEdits has more than one overlay for team ${JSON.stringify(team)}`, 'INVALID_CONFIG')
    }
    seen.add(team)
    const overlay = { team }
    if (entry.description !== undefined) overlay.description = inlineTextField(entry.description, `teamEdits[${index}].description`)
    if (entry.whenToUse !== undefined) overlay.whenToUse = inlineTextField(entry.whenToUse, `teamEdits[${index}].whenToUse`)
    if (entry.experts !== undefined) {
      if (!Array.isArray(entry.experts)) {
        throw pluginError(`dsh-experts: teamEdits[${index}].experts must be an array of expert overlays`, 'INVALID_CONFIG')
      }
      const expertIds = new Set()
      overlay.experts = Object.freeze(entry.experts.map((expert, expertIndex) => {
        const field = `teamEdits[${index}].experts[${expertIndex}]`
        if (expert === null || typeof expert !== 'object' || Array.isArray(expert)) {
          throw pluginError(`dsh-experts: ${field} must be an object`, 'INVALID_CONFIG')
        }
        const expertUnknown = Object.keys(expert).filter((key) => !EXPERT_EDIT_KEYS.includes(key))
        if (expertUnknown.length > 0) {
          throw pluginError(
            `dsh-experts: ${field} has unknown key(s) ${expertUnknown.join(', ')}; allowed: ${EXPERT_EDIT_KEYS.join(', ')}`,
            'INVALID_CONFIG',
          )
        }
        if (typeof expert.id !== 'string' || expert.id.trim() === '') {
          throw pluginError(`dsh-experts: ${field}.id must be a non-empty expert id`, 'INVALID_CONFIG')
        }
        const id = expert.id.trim()
        if (expertIds.has(id)) {
          throw pluginError(`dsh-experts: teamEdits[${index}].experts has a duplicate overlay for expert ${JSON.stringify(id)}`, 'INVALID_CONFIG')
        }
        expertIds.add(id)
        if (typeof expert.card !== 'string') {
          throw pluginError(`dsh-experts: ${field}.card must be a string`, 'INVALID_CONFIG')
        }
        if (Buffer.byteLength(expert.card, 'utf8') > MAX_CARD_BYTES) {
          throw pluginError(`dsh-experts: ${field}.card exceeds ${MAX_CARD_BYTES} bytes`, 'INVALID_CONFIG')
        }
        if (CARD_FENCE_PATTERN.test(expert.card)) {
          throw pluginError(`dsh-experts: ${field}.card contains a 4+ backtick fence line which would break skill-body fencing`, 'INVALID_CONFIG')
        }
        if (expert.card.includes('\0')) {
          throw pluginError(`dsh-experts: ${field}.card must not contain NUL`, 'INVALID_CONFIG')
        }
        return Object.freeze({ id, card: expert.card })
      }))
    }
    out.push(Object.freeze(overlay))
  }
  return Object.freeze(out)
}

/** alias map: { "<alias text>": "<team name>" }; keys and values are non-empty strings. */
function aliasMap(value) {
  const resolved = value === null ? invalidNull('mentionAliases') : value ?? {}
  if (resolved === null || typeof resolved !== 'object' || Array.isArray(resolved)) {
    throw pluginError('dsh-experts: mentionAliases must be an object mapping alias to team name', 'INVALID_CONFIG')
  }
  for (const [alias, team] of Object.entries(resolved)) {
    if (alias.trim() === '' || typeof team !== 'string' || team.trim() === '') {
      throw pluginError(`dsh-experts: mentionAliases entry "${alias}" must map to a non-empty team-name string`, 'INVALID_CONFIG')
    }
  }
  return Object.freeze({ ...resolved })
}

/**
 * Wiki trigger breadth.
 * - `skill-load` (default since 2026-12-23): the team skill was loaded this
 *   turn (slash `/experts-<team>`, the `skill` tool, a `@team` mention
 *   injection) OR a labelled expert dispatch happened. Fixes the reported
 *   internal-deployment gap where a simple question got a one-shot answer
 *   with no dispatch, so M3 never wrote and the memory space stayed empty.
 * - `expert-label`: strict legacy — only a `subagent` call tagged with the
 *   lead/expert protocol label counts.
 * - `any-subagent`: any subagent dispatch in the turn counts.
 * - `expert-load`: a load signal alone triggers — the team card **or** the
 *   single-expert body (`# 专家团：<team> · 单专家：<title>`), so an `@某专家`
 *   turn leaves a trace without inventing a dispatch (2026-12-28 拍板). Under
 *   `skill-load` a solo-only load stays silent: that gate means "the team card
 *   was consulted", and the solo entry is signed and structured differently.
 */
function triggerScope(value) {
  const resolved = value === null ? invalidNull('wikiTriggerScope') : value ?? 'skill-load'
  const allowed = ['skill-load', 'expert-label', 'expert-load', 'any-subagent']
  if (!allowed.includes(resolved)) {
    throw pluginError(
      `dsh-experts: wikiTriggerScope must be one of ${allowed.map((v) => JSON.stringify(v)).join(', ')}, got ${JSON.stringify(value)}`,
      'INVALID_CONFIG',
    )
  }
  return resolved
}

/** Wiki write destination: the local wiki file (default) or a dsh-mnemon memory space. */
function sinkMode(value) {
  const resolved = value === null ? invalidNull('wikiSink') : value ?? 'file'
  if (resolved !== 'file' && resolved !== 'mnemon') {
    throw pluginError(`dsh-experts: wikiSink must be "file" or "mnemon", got ${JSON.stringify(value)}`, 'INVALID_CONFIG')
  }
  return resolved
}

/** Optional string key: undefined passes through; null/empty/non-string fail loud. */
function optionalNonEmptyString(value, field) {
  if (value === undefined) return undefined
  return nonEmptyString(value, undefined, field)
}

/** Positive integer tunable with a bounded default. */
function positiveInt(value, fallback, field) {
  const resolved = value === null ? invalidNull(field) : value ?? fallback
  if (!Number.isInteger(resolved) || resolved <= 0) {
    throw pluginError(`dsh-experts: ${field} must be a positive integer`, 'INVALID_CONFIG')
  }
  return resolved
}

/** Alias map { "<alias text>": "<team name>" }; both sides non-empty trimmed strings. */
function stringMap(value, fallback, field) {
  const resolved = value === null ? invalidNull(field) : value ?? fallback
  if (resolved === null || typeof resolved !== 'object' || Array.isArray(resolved)) {
    throw pluginError(`dsh-experts: ${field} must be an object of string keys to string values`, 'INVALID_CONFIG')
  }
  const out = {}
  for (const [key, item] of Object.entries(resolved)) {
    if (typeof item !== 'string' || item.trim() === '') {
      throw pluginError(`dsh-experts: ${field}["${key}"] must be a non-empty string`, 'INVALID_CONFIG')
    }
    out[key.trim()] = item.trim()
  }
  return out
}

/** M5-3 cross-team ambiguity policy: 'ask' the user, or resolve to the nearest (lowest-rank) team. */
function arbitration(value) {
  const resolved = value === null ? invalidNull('mentionArbitration') : value ?? 'ask'
  if (resolved !== 'ask' && resolved !== 'nearest') {
    throw pluginError(`dsh-experts: mentionArbitration must be "ask" or "nearest", got ${JSON.stringify(value)}`, 'INVALID_CONFIG')
  }
  return resolved
}

/** matchMode enum: the two supported mention matching semantics. */
function matchMode(value) {
  const resolved = value === null ? invalidNull('mentionMatchMode') : value ?? 'exact'
  if (resolved !== 'exact' && resolved !== 'prefix') {
    throw pluginError(`dsh-experts: mentionMatchMode must be "exact" or "prefix", got ${JSON.stringify(value)}`, 'INVALID_CONFIG')
  }
  return resolved
}
