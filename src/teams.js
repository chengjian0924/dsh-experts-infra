/**
 * Team discovery and loading.
 *
 * Only the bundled <packageRoot>/teams layer is discovered (rank 600, source
 * 'bundled'); user-configured team channels were removed by product decision
 * (2026-12-17) — rosters ship with the plugin. An unreadable root and a
 * malformed team both fail loud with the precise path, and two bundled teams
 * claiming the same name are an authoring bug that fails loud too.
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pluginError } from './errors.js'
import { bundledTeamsDir, templatesDir } from './paths.js'
import { validateTeam } from './manifest.js'
import { composeTeamSkill, readWorkflowTemplate } from './compose.js'

const BUNDLED_RANK = 600

async function listWorkflows() {
  try {
    const entries = await readdir(templatesDir(), { withFileTypes: true })
    return entries.filter((e) => e.isFile() && e.name.endsWith('.md')).map((e) => e.name.slice(0, -3)).sort()
  } catch (cause) {
    throw pluginError(`dsh-experts: workflow templates directory unreadable: ${templatesDir()}`, 'DISCOVERY_FAILED', { cause })
  }
}

async function scanRoot(root, source, rank) {
  let entries
  try {
    entries = await readdir(root, { withFileTypes: true })
  } catch (error) {
    if (error !== null && typeof error === 'object' && (error.code === 'ENOENT' || error.code === 'ENOTDIR')) return []
    throw pluginError(`dsh-experts: team root unreadable: ${root}`, 'DISCOVERY_FAILED', { path: root, cause: error })
  }
  const teams = []
  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue
    let isDir = entry.isDirectory()
    if (!isDir && entry.isSymbolicLink()) {
      // symlinked team dirs are a supported organization form; follow and
      // classify by target type (card containment is enforced separately)
      try {
        isDir = (await stat(join(root, entry.name))).isDirectory()
      } catch {
        isDir = false
      }
    }
    if (isDir) teams.push({ teamDir: resolve(join(root, entry.name)), source, rank })
  }
  return teams
}

/** Cheap name extraction for dedupe; full validation runs on winners only. */
async function readTeamName(teamDir) {
  let raw
  try {
    raw = await readFile(join(teamDir, 'team.json'), 'utf8')
  } catch (cause) {
    throw pluginError(`dsh-experts: team.json not found or unreadable in ${teamDir}`, 'TEAM_READ_FAILED', { teamDir, cause })
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (cause) {
    throw pluginError(`dsh-experts: ${join(teamDir, 'team.json')}: cannot read team name for dedupe: ${cause.message}`, 'INVALID_TEAM', { teamDir })
  }
  if (parsed === null || typeof parsed !== 'object' || typeof parsed.name !== 'string') {
    throw pluginError(`dsh-experts: ${join(teamDir, 'team.json')}: manifest root must be a JSON object with a string "name"`, 'INVALID_TEAM', { teamDir })
  }
  return parsed.name
}

/**
 * Enumerate the discovery roots. Shared by discoverTeams and the M5 team
 * watcher so both see the same layout. `cwd` is accepted for call-shape
 * compatibility and intentionally ignored: no project-scoped layer exists.
 */
export function teamRoots() {
  return [{ path: bundledTeamsDir(), source: 'bundled', rank: BUNDLED_RANK }]
}

export async function discoverTeams(resolved, options = {}) {
  const signal = options.signal
  const roots = teamRoots()

  const availableWorkflows = await listWorkflows()
  let aborted = false
  const scanned = []
  scan: for (const root of roots) {
    for (const team of await scanRoot(root.path, root.source, root.rank)) {
      if (signal !== undefined && signal.aborted) {
        aborted = true
        break scan
      }
      const name = await readTeamName(team.teamDir)
      scanned.push({ name, team })
    }
  }
  const byName = dedupeBundledTeams(scanned)
  const candidates = []
  for (const team of byName.values()) {
    const manifest = await validateTeam(team.teamDir, { availableWorkflows })
    candidates.push(toCandidate(resolved, manifest, team.source, team.rank))
  }
  candidates.sort((a, b) => a.name.localeCompare(b.name))
  return aborted ? { candidates, complete: false } : candidates
}

/**
 * Single-layer dedupe: same-name bundled teams are an authoring bug, not a
 * precedence question, so the collision fails loud (红线 2) with both paths.
 * Pure and exported for direct unit tests with synthetic entries.
 */
export function dedupeBundledTeams(scanned) {
  const byName = new Map()
  for (const { name, team } of scanned) {
    const existing = byName.get(name)
    if (existing === undefined) {
      byName.set(name, team)
      continue
    }
    throw pluginError(
      `dsh-experts: two bundled teams claim the name ${JSON.stringify(name)}: ${existing.teamDir} and ${team.teamDir}`,
      'INVALID_TEAM',
      { name, first: existing.teamDir, second: team.teamDir },
    )
  }
  return byName
}

function toCandidate(resolved, manifest, source, rank) {
  return {
    name: `experts-${manifest.name}`,
    description: manifest.description,
    ...(manifest.whenToUse === undefined ? {} : { whenToUse: manifest.whenToUse }),
    invocation: { modelInvocable: true, userInvocable: true },
    source,
    provider: resolved.providerName,
    resourceBase: { kind: 'directory', path: manifest.teamDir },
    rank,
    locator: { teamDir: manifest.teamDir, source, rank },
    path: join(manifest.teamDir, 'team.json'),
    metadata: candidateMetadata(manifest),
  }
}

/**
 * Candidate metadata shared by list() and get(): everything skill consumers
 * (mention layer, modelhint audit, web panel) need beyond the definition body.
 * Optional manifest features stay absent-on-absence for old consumers.
 *
 * M7-1b (2026-12-17): added escalations / reportLanguage / knowledge /
 * teamProse as additive fields — the read-only panel detail view renders them.
 */
function candidateMetadata(manifest) {
  const coordinator = manifest.experts.find((expert) => expert.role === 'coordinator')
  return {
    team: manifest.name,
    workflow: manifest.workflow,
    coordinator: coordinator.id,
    experts: manifest.experts.map((expert) => expert.id),
    expertRoster: manifest.experts.map((expert) => ({
      id: expert.id,
      role: expert.role,
      card: manifest.cards.get(expert.id),
      // M5-2 audit prerequisite: the hint the lead is expected to pass to
      // subagent. Additive field; absent stays absent for old consumers.
      ...(expert.modelHint === undefined ? {} : { modelHint: expert.modelHint }),
    })),
    // Structural fields (manifest always normalizes these):
    escalations: manifest.escalations.map((esc) => ({ ...esc })),
    reportLanguage: manifest.reportLanguage,
    // Optional features (present only when the team declares them):
    ...(manifest.knowledge?.mcp?.server === undefined
      ? {}
      : { knowledge: { mcp: { server: manifest.knowledge.mcp.server } } }),
    ...(manifest.teamProse === '' ? {} : { teamProse: manifest.teamProse }),
  }
}

/**
 * Load one team's full skill definition for a previously listed candidate.
 * The team is re-validated on load so edits between list() and get() surface
 * as loud errors instead of stale content.
 */
export async function loadTeam(resolved, candidate, options = {}) {
  if (candidate === null || typeof candidate !== 'object') {
    throw pluginError('dsh-experts: get() requires a candidate object from list()', 'INVALID_CONFIG')
  }
  if (options.signal !== undefined && options.signal.aborted) return undefined
  const locator = candidate.locator
  if (locator === null || typeof locator !== 'object' || typeof locator.teamDir !== 'string') {
    throw pluginError('dsh-experts: candidate locator is missing teamDir; candidates are borrowed from this provider only', 'INVALID_CONFIG')
  }
  const availableWorkflows = await listWorkflows()
  const manifest = await validateTeam(locator.teamDir, { availableWorkflows })
  const template = await readWorkflowTemplate(manifest.workflow)
  const content = composeTeamSkill(manifest, template, {
    wikiReadEnabled: resolved.wikiReadEnabled,
    wikiSink: resolved.wikiSink,
    wikiMemoryStore: resolved.wikiMemoryStore,
  })
  return {
    name: `experts-${manifest.name}`,
    description: manifest.description,
    ...(manifest.whenToUse === undefined ? {} : { whenToUse: manifest.whenToUse }),
    invocation: { modelInvocable: true, userInvocable: true },
    source: locator.source,
    // M5-3: rank travels with the definition so the mention layer can arbitrate
    // same-term hits across teams deterministically (additive field, no rename).
    ...(locator.rank === undefined ? {} : { rank: locator.rank }),
    provider: resolved.providerName,
    resourceBase: { kind: 'directory', path: manifest.teamDir },
    content,
    path: join(manifest.teamDir, 'team.json'),
    metadata: {
      team: manifest.name,
      workflow: manifest.workflow,
      coordinator: manifest.experts.find((expert) => expert.role === 'coordinator').id,
      experts: manifest.experts.map((expert) => expert.id),
      expertRoster: manifest.experts.map((expert) => ({
        id: expert.id,
        role: expert.role,
        card: manifest.cards.get(expert.id),
        // M5-2 audit prerequisite: the hint the lead is expected to pass to
        // subagent. Additive field; absent stays absent for old consumers.
        ...(expert.modelHint === undefined ? {} : { modelHint: expert.modelHint }),
      })),
    },
  }
}
