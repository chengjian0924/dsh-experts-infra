/**
 * Error factory shared by every module.
 *
 * ERROR_CODES is the single source of truth for the stable error-code
 * vocabulary; the guard test asserts every code used by `pluginError` calls
 * across src/ is declared here, and every declared code is actually used.
 *
 * Every error carries an own `failure` data property agreeing with `code`, so
 * harness layers that normalize adapter throws keep the facts (same pattern as
 * dsh-vision-provider).
 */

export const ERROR_CODES = Object.freeze([
  'INVALID_CONFIG', // plugin config failed validation
  'INVALID_TEAM', // team manifest (team.json) failed validation
  'CARD_READ_FAILED', // an expert card referenced by the manifest is unreadable
  'KB_NOTES_READ_FAILED', // the knowledge.notes facts file referenced by team.json is missing or unreadable
  'TEMPLATE_MISSING', // the workflow named by a team has no template file
  'TEAM_NOT_FOUND', // a mention or load asked for a team name that discovery does not know
  'TEAM_READ_FAILED', // team directory, team.json, or TEAM.md could not be read
  'DISCOVERY_FAILED', // scanning a team root or rendering a template failed
  'MODEL_UNAVAILABLE', // an injected model provider is required but missing
  'WIKI_FAILED', // an M3 summary request or its stream contract failed (never surfaces to the user turn)
  'WIKI_EMPTY_SUMMARY', // the summary stream completed but produced no text — never written as an empty wiki entry
  'MNEMON_WRITE_FAILED', // an M3 mnemon-sink CLI write failed (never surfaces to the user turn)
  'MNEMON_CONTENT_OVERFLOW', // mnemon content exceeds the CLI byte cap even after chunking (safety valve)
  'MNEMON_CLI_NOT_FOUND', // no executable mnemon CLI could be located for the mnemon sink (see README P4)
])

export function pluginError(message, code, details = {}) {
  const error = new Error(message, details.cause === undefined ? undefined : { cause: details.cause })
  error.code = code
  error.failure = Object.freeze({
    message,
    code,
    ...(details.teamDir === undefined ? {} : { teamDir: details.teamDir }),
    ...(details.path === undefined ? {} : { path: details.path }),
  })
  if (details.teamDir !== undefined) error.teamDir = details.teamDir
  if (details.path !== undefined) error.path = details.path
  return error
}
