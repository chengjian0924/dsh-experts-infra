/**
 * Plugin config resolution. Cordis passes the `config:` object from the patch
 * layer; env overrides happen in cordis.patch.yml expressions, so here we only
 * validate what arrives. Unknown keys are rejected (typo protection).
 */

import { pluginError } from './errors.js'
import { MCP_SERVER_NAME } from './mcp.js'

const ALLOWED_KEYS = ['providerName', 'dshHome', 'mentionEnabled', 'mentionMatchMode', 'mentionAliases', 'mentionExtraTerms', 'mentionRenderBody', 'wikiEnabled', 'wikiPath', 'wikiModel', 'wikiMaxTokens', 'wikiRedactPatterns', 'wikiMaxTranscriptChars', 'wikiTimeoutMs', 'wikiTriggerScope', 'wikiSink', 'wikiMemoryStore', 'wikiMemoryDataDir', 'wikiMemoryBin', 'wikiReadEnabled', 'egressEnabled', 'egressBlockedTools', 'egressMcpAllowServers', 'teamWatchEnabled', 'teamWatchDebounceMs', 'teamWatchPollIntervalMs', 'teamWatchMaxWatchers', 'mentionArbitration', 'modelHintAuditEnabled']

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
  const unknown = Object.keys(config).filter((key) => !ALLOWED_KEYS.includes(key))
  if (unknown.length > 0) {
    throw pluginError(
      `dsh-experts: unknown config key(s) ${unknown.join(', ')}; allowed: ${ALLOWED_KEYS.join(', ')}`,
      'INVALID_CONFIG',
    )
  }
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
    wikiModel: nonEmptyString(config.wikiModel, 'follow', 'wikiModel'),
    wikiMaxTokens: positiveInt(config.wikiMaxTokens, 600, 'wikiMaxTokens'),
    wikiRedactPatterns: stringArray(config.wikiRedactPatterns, [], 'wikiRedactPatterns'),
    wikiMaxTranscriptChars: positiveInt(config.wikiMaxTranscriptChars, 16000, 'wikiMaxTranscriptChars'),
    wikiTimeoutMs: positiveInt(config.wikiTimeoutMs, 30000, 'wikiTimeoutMs'),
    wikiTriggerScope: triggerScope(config.wikiTriggerScope),
    wikiSink,
    wikiMemoryStore,
    wikiMemoryDataDir,
    wikiMemoryBin,
    wikiReadEnabled: strictBoolean(config.wikiReadEnabled, true, 'wikiReadEnabled'),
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

/** Wiki trigger breadth: expert-label (default, lead tag protocol) or any subagent. */
function triggerScope(value) {
  const resolved = value === null ? invalidNull('wikiTriggerScope') : value ?? 'expert-label'
  if (resolved !== 'expert-label' && resolved !== 'any-subagent') {
    throw pluginError(`dsh-experts: wikiTriggerScope must be "expert-label" or "any-subagent", got ${JSON.stringify(value)}`, 'INVALID_CONFIG')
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
