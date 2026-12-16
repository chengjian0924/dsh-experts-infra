/**
 * Plugin config resolution. Cordis passes the `config:` object from the patch
 * layer; env overrides happen in cordis.patch.yml expressions, so here we only
 * validate what arrives. Unknown keys are rejected (typo protection).
 */

import { pluginError } from './errors.js'

const ALLOWED_KEYS = ['providerName', 'includeDefaultRoots', 'dshHome', 'teamDirs', 'includeBundledTeams', 'mentionEnabled', 'mentionMatchMode', 'mentionAliases', 'mentionExtraTerms', 'mentionRenderBody', 'wikiEnabled', 'wikiPath', 'wikiModel', 'wikiMaxTokens', 'wikiRedactPatterns', 'wikiMaxTranscriptChars', 'wikiTimeoutMs', 'wikiTriggerScope', 'wikiReadEnabled', 'egressEnabled', 'egressBlockedTools', 'teamWatchEnabled', 'teamWatchDebounceMs', 'teamWatchPollIntervalMs', 'teamWatchMaxWatchers', 'mentionArbitration', 'modelHintAuditEnabled']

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
  return Object.freeze({
    providerName: nonEmptyString(config.providerName, 'dsh-experts', 'providerName'),
    includeDefaultRoots: strictBoolean(config.includeDefaultRoots, true, 'includeDefaultRoots'),
    dshHome,
    teamDirs: stringArray(config.teamDirs, [], 'teamDirs'),
    includeBundledTeams: strictBoolean(config.includeBundledTeams, true, 'includeBundledTeams'),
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
    wikiReadEnabled: strictBoolean(config.wikiReadEnabled, true, 'wikiReadEnabled'),
    egressEnabled: strictBoolean(config.egressEnabled, true, 'egressEnabled'),
    egressBlockedTools: stringArray(config.egressBlockedTools, ['web_search', 'web_fetch'], 'egressBlockedTools'),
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
