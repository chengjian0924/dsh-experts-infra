/**
 * Team discovery and loading.
 *
 * Only the bundled <packageRoot>/teams layer is discovered (rank 600, source
 * 'bundled'); user-configured team channels were removed by product decision
 * (2026-12-17) — rosters ship with the plugin. An unreadable root and a
 * malformed team both fail loud with the precise path, and two bundled teams
 * claiming the same name are an authoring bug that fails loud too.
 *
 * M8 (2026-12-18): discovery and loading accept `options.teamState`, a
 * function returning the live snapshot from readTeamState(). Disabling and
 * editing apply at both layers so the panel, the skill catalog, and the
 * mention lexicon all see the same effective rosters.
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pluginError } from './errors.js'
import { EMPTY_TEAM_STATE, liveCollectorEnabled } from './config.js'
import { bundledTeamsDir, templatesDir } from './paths.js'
import { validateTeam } from './manifest.js'
import { applyTeamOverlay } from './overlay.js'
import {
  COLLECTOR_SKILL_PREFIX,
  SPECIALIST_SKILL_PREFIX,
  COORDINATOR_SKILL_PREFIX,
  composeCollectorSkill,
  composeCoordinatorSkill,
  composeExpertDirectSkill,
  composePersonaSkill,
  composeTeamSkill,
  readWorkflowTemplate,
} from './compose.js'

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
  const teamState = typeof options.teamState === 'function' ? options.teamState : () => EMPTY_TEAM_STATE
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
  const state = teamState()
  for (const team of byName.values()) {
    const manifest = await validateTeam(team.teamDir, { availableWorkflows })
    const overlay = state.teamEdits.find((edit) => edit.team === manifest.name) ?? null
    const { manifest: effective, disabledRoster, edited } = applyTeamOverlay(manifest, state, overlay)
    candidates.push(toCandidate(resolved, effective, team.source, team.rank, {
      disabled: state.disabledTeams.includes(manifest.name) || undefined,
      edited: edited || undefined,
      disabledRoster: disabledRoster.length > 0 ? disabledRoster : undefined,
    }))
    candidates.push(...internalCandidates(resolved, effective, team.source, team.rank, {
      disabled: state.disabledTeams.includes(manifest.name),
      edited: edited || undefined,
      disabledRoster: disabledRoster.length > 0 ? disabledRoster : undefined,
    }))
  }
  candidates.sort((a, b) => a.name.localeCompare(b.name))
  if (!aborted) assertStateReferences(state, candidates)
  return aborted ? { candidates, complete: false } : candidates
}

/**
 * Cross-team checks for live state: every disabledExperts key and every
 * teamEdits overlay must reference a discovered team. Fail loud (红线 2) so a
 * stale config key (team renamed/removed) surfaces as a precise error instead
 * of being silently ignored.
 */
function assertStateReferences(state, candidates) {
  const names = new Set(
    candidates.map((candidate) => candidate.metadata?.team).filter((name) => typeof name === 'string'),
  )
  for (const key of state.disabledExperts) {
    const team = key.slice(0, key.indexOf('/'))
    if (!names.has(team)) {
      throw pluginError(
        `dsh-experts: disabledExperts references unknown team "${team}" (key ${JSON.stringify(key)})`,
        'INVALID_CONFIG',
      )
    }
  }
  for (const edit of state.teamEdits) {
    if (!names.has(edit.team)) {
      throw pluginError(
        `dsh-experts: teamEdits references unknown team ${JSON.stringify(edit.team)}`,
        'INVALID_CONFIG',
      )
    }
  }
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

/**
 * Internal parts of a team (2026-12-26 three-rule rework): the 总经理件, one 人设件
 * per expert, and the 采集件. They are loadable *prompt bodies*, not teams a user
 * or model may browse:
 * - `userInvocable: false` keeps them out of the slash menu, so a team can only be
 *   entered through `experts-<team>` (slash) or `@` mention — the engine-level half
 *   of "只有显式调用才加载提示词";
 * - `modelInvocable: true` is required, because the entry session dispatches by
 *   *name*: the specialist child loads its own 人设件 (that is what keeps 12 cards
 *   out of the entry context), and the entry loads the 总经理件 for 第 1 步;
 * - `metadata.internal` marks them for the panel, the mention lexicon and the
 *   model-hint audit, which all skip them.
 * Names never start with `experts-` (src/wiki.js:271 slices that prefix off any
 * load marker to resolve the owning team, so a prefixed part would mis-attribute).
 */
function internalCandidates(resolved, manifest, source, rank, flags = {}) {
  const disabled = flags.disabled === true
  const out = []
  const coordinator = manifest.experts.find((expert) => expert.role === 'coordinator')
  const base = (name, expertId, role) => ({
    name,
    description: `dsh-experts 内部件（${manifest.name} · ${role}），仅在专家团流程内按名装载，不是团队，请勿自主调用。`,
    invocation: { modelInvocable: true, userInvocable: false },
    source,
    provider: resolved.providerName,
    resourceBase: { kind: 'directory', path: manifest.teamDir },
    rank,
    locator: { teamDir: manifest.teamDir, source, rank, variant: role, expertId },
    path: join(manifest.teamDir, 'team.json'),
    metadata: {
      team: manifest.name,
      internal: true,
      role,
      expertId,
      ...(disabled ? { disabled: true } : {}),
      ...(flags.edited === undefined ? {} : { edited: true }),
    },
  })
  if (coordinator !== undefined) {
    out.push(base(`${COORDINATOR_SKILL_PREFIX}${manifest.name}-${coordinator.id}`, coordinator.id, 'coordinator'))
  }
  for (const expert of manifest.experts) {
    out.push(base(`${SPECIALIST_SKILL_PREFIX}${manifest.name}-${expert.id}`, expert.id, 'persona'))
  }
  if (resolved.wikiSink === 'mnemon') {
    out.push(base(`${COLLECTOR_SKILL_PREFIX}${manifest.name}`, undefined, 'collector'))
  }
  return out
}

function toCandidate(resolved, manifest, source, rank, flags = {}) {
  return {
    name: `experts-${manifest.name}`,
    description: manifest.description,
    ...(manifest.whenToUse === undefined ? {} : { whenToUse: manifest.whenToUse }),
    // 2026-12-26: the 团长协议 is explicit-invocation only. modelInvocable=false keeps
    // this candidate out of the model's skill catalog (dsh-tool-skill refuses the load
    // with SKILL_NOT_MODEL_INVOCABLE), so an unrelated task never sees expert prompts
    // at all; the slash menu and our `@` mention injection both still work, they go
    // through userInvocable.
    invocation: { modelInvocable: false, userInvocable: true },
    source,
    provider: resolved.providerName,
    resourceBase: { kind: 'directory', path: manifest.teamDir },
    rank,
    locator: { teamDir: manifest.teamDir, source, rank },
    path: join(manifest.teamDir, 'team.json'),
    metadata: {
      ...candidateMetadata(manifest),
      // M8 live state flags (additive; absent stays absent for old consumers):
      ...(flags.disabled === undefined ? {} : { disabled: true }),
      ...(flags.edited === undefined ? {} : { edited: true }),
      ...(flags.disabledRoster === undefined ? {} : { disabledExperts: flags.disabledRoster }),
    },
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
    ...(manifest.displayName === undefined ? {} : { displayName: manifest.displayName }),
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
     // 2026-12-22: this card is a teamEdits override masking the file card.
     ...(Array.isArray(manifest.overriddenExperts) && manifest.overriddenExperts.includes(expert.id)
       ? { overridden: true }
       : {}),
   })),
   // Structural fields (manifest always normalizes these):
    escalations: manifest.escalations.map((esc) => ({ ...esc })),
    reportLanguage: manifest.reportLanguage,
    // Optional features (present only when the team declares them):
    ...(manifest.knowledge?.mcp?.server === undefined
      ? {}
      : {
        knowledge: {
          mcp: { server: manifest.knowledge.mcp.server },
          // 库内实况文件只回显路径：正文是装配用的，面板不重复拿一份
          ...(typeof manifest.knowledge.notes === 'string' && manifest.knowledge.notes !== ''
            ? { notes: manifest.knowledge.notes }
            : {}),
        },
      }),
    ...(manifest.teamProse === '' ? {} : { teamProse: manifest.teamProse }),
  }
}

/**
 * Load one team's full skill definition for a previously listed candidate.
 * The team is re-validated on load so edits between list() and get() surface
 * as loud errors instead of stale content.
 *
 * M8: a team whose live state is disabled resolves to `undefined` (the skill
 * stays listed for the panel but loads nothing — same semantics as any other
 * unloadable candidate), and teamEdits/card overlays apply to the body.
 */
/**
 * Resolve one team by name for callers that hold no candidate (the `@专家` mention
 * path, 2026-12-26). Scans the single bundled layer, so a name that is not a
 * discovered team fails loud with the roots searched; the overlay/live-state pass
 * matches discoverTeams so a disabled team or expert never silently degrades.
 */
async function resolveTeamManifest(resolved, teamName, options = {}) {
  const teamState = typeof options.teamState === 'function' ? options.teamState : () => EMPTY_TEAM_STATE
  const availableWorkflows = await listWorkflows()
  const state = teamState()
  for (const root of teamRoots()) {
    for (const team of await scanRoot(root.path, root.source, root.rank)) {
      let name
      try {
        name = await readTeamName(team.teamDir)
      } catch (error) {
        if (teamName === undefined) throw error
        continue
      }
      if (name !== teamName) continue
      const manifest = await validateTeam(team.teamDir, { availableWorkflows })
      const overlay = state.teamEdits.find((edit) => edit.team === manifest.name) ?? null
      const { manifest: effective, disabledRoster } = applyTeamOverlay(manifest, state, overlay)
      return { manifest: effective, state, disabledRoster, locator: { teamDir: team.teamDir, source: team.source, rank: team.rank } }
    }
  }
  throw pluginError(
    `dsh-experts: no team named "${teamName}" under ${teamRoots().map((root) => root.path).join(', ')}`,
    'TEAM_NOT_FOUND',
    { teamName },
  )
}

/**
 * 单专家正文（`@某专家`，2026-12-26）：只有这位专家的人设卡 + 单专家协议，
 * 团长协议与其他 12 张卡都不进上下文。返回 null 表示团队整体停用（调用方据此
 * 回落到团提示）；专家单独停用是配置状态错误，fail loud 给出可操作的键名。
 */
export async function loadExpertDirectBody(resolved, teamName, expertId, options = {}) {
  const { manifest, state, disabledRoster, locator } = await resolveTeamManifest(resolved, teamName, options)
  if (state.disabledTeams.includes(manifest.name)) return null
  if (!manifest.experts.some((expert) => expert.id === expertId)) {
    throw pluginError(
      `dsh-experts: team "${manifest.name}" has no expert "${expertId}" (roster: ${manifest.experts.map((expert) => expert.id).join(', ')})`,
      'INVALID_TEAM',
      { team: manifest.name, expertId, teamDir: manifest.teamDir },
    )
  }
  if (disabledRoster.some((expert) => expert.id === expertId)) {
    throw pluginError(
      `dsh-experts: expert "${manifest.name}/${expertId}" is disabled in the panel; re-enable it to invoke it directly`,
      'INVALID_CONFIG',
      { team: manifest.name, expertId },
    )
  }
  const template = await readWorkflowTemplate(manifest.workflow)
  return composeExpertDirectSkill(manifest, template, expertId, {
    wikiReadEnabled: resolved.wikiReadEnabled,
    wikiSink: resolved.wikiSink,
    wikiMemoryStore: resolved.wikiMemoryStore,
    teamName: manifest.name,
    mcpServer: manifest.knowledge?.mcp?.server,
  })
}

export async function loadTeam(resolved, candidate, options = {}) {
  if (candidate === null || typeof candidate !== 'object') {
    throw pluginError('dsh-experts: get() requires a candidate object from list()', 'INVALID_CONFIG')
  }
  if (options.signal !== undefined && options.signal.aborted) return undefined
  const teamState = typeof options.teamState === 'function' ? options.teamState : () => EMPTY_TEAM_STATE
  const locator = candidate.locator
  if (locator === null || typeof locator !== 'object' || typeof locator.teamDir !== 'string') {
    throw pluginError('dsh-experts: candidate locator is missing teamDir; candidates are borrowed from this provider only', 'INVALID_CONFIG')
  }
  const availableWorkflows = await listWorkflows()
  const state = teamState()
  // M12: the collector switch is live (volatile). Callers pass the same raw
  // settings accessor channel as teamState (index.js collectorState); without
  // one (CLI/tests) the resolved snapshot answers, still through
  // liveCollectorEnabled so the wikiSink precondition holds either way.
  const collectorEnabled = typeof options.collectorState === 'function'
    ? options.collectorState()
    : liveCollectorEnabled(
      { collectorEnabled: resolved.collectorEnabledLive ?? resolved.collectorEnabled },
      resolved.wikiSink,
    )
  const manifest = await validateTeam(locator.teamDir, { availableWorkflows })
  if (state.disabledTeams.includes(manifest.name)) return undefined
  const overlay = state.teamEdits.find((edit) => edit.team === manifest.name) ?? null
  const { manifest: effective, disabledRoster, edited } = applyTeamOverlay(manifest, state, overlay)
  const template = await readWorkflowTemplate(manifest.workflow)
  const composeOptions = {
    wikiReadEnabled: resolved.wikiReadEnabled,
    wikiSink: resolved.wikiSink,
    wikiMemoryStore: resolved.wikiMemoryStore,
    collectorEnabled,
    kbMemoryStore: resolved.kbMemoryStore,
    collectorStateStore: resolved.collectorStateStore,
    collectorMinProbeHours: resolved.collectorMinProbeHours,
    collectorRecollectWeeks: resolved.collectorRecollectWeeks,
    teamName: effective.name,
    mcpServer: effective.knowledge?.mcp?.server,
    // 采集手册内联的库内实况短式与面板同源（团队数据文件，热生效）。
    kbNotesHandbook: effective.kbNotes?.handbook,
  }
  // One candidate per body (2026-12-26): `locator.variant` picks which prompt the
  // host is about to inject. The team candidate is the 团长协议; the internals are
  // loaded by name during the flow. A persona for a roster member removed by
  // teamEdits between list() and get() resolves to undefined, like any
  // unloadable candidate.
  const variant = typeof locator.variant === 'string' ? locator.variant : 'team'
  const expertId = typeof locator.expertId === 'string' && locator.expertId !== '' ? locator.expertId : undefined
  let name = `experts-${effective.name}`
  let description = effective.description
  let invocation = { modelInvocable: false, userInvocable: true }
  let content
  if (variant === 'coordinator' && expertId !== undefined) {
    name = `${COORDINATOR_SKILL_PREFIX}${effective.name}-${expertId}`
    description = `专家团内部件（${effective.name}）：${expertId} 的研判与定稿协议，仅由团长装载`
    invocation = { modelInvocable: true, userInvocable: false }
    content = composeCoordinatorSkill(effective, template, composeOptions)
  } else if (variant === 'persona' && expertId !== undefined) {
    if (!effective.experts.some((expert) => expert.id === expertId)) return undefined
    name = `${SPECIALIST_SKILL_PREFIX}${effective.name}-${expertId}`
    description = `专家团内部件（${effective.name}）：${expertId} 的人设卡与输出契约，仅由派遣方装载`
    invocation = { modelInvocable: true, userInvocable: false }
    content = composePersonaSkill(effective, template, expertId, composeOptions)
  } else if (variant === 'collector') {
    name = `${COLLECTOR_SKILL_PREFIX}${effective.name}`
    description = `专家团内部件（${effective.name}）：知识库缓存采集作业手册，仅由采集子会话装载`
    invocation = { modelInvocable: true, userInvocable: false }
    content = composeCollectorSkill(effective, composeOptions)
    if (content === null) return undefined
  } else {
    content = composeTeamSkill(effective, template, composeOptions)
  }
  return {
    name,
    description,
    ...(effective.whenToUse === undefined ? {} : { whenToUse: effective.whenToUse }),
    invocation,
    source: locator.source,
    // M5-3: rank travels with the definition so the mention layer can arbitrate
    // same-term hits across teams deterministically (additive field, no rename).
    ...(locator.rank === undefined ? {} : { rank: locator.rank }),
    provider: resolved.providerName,
    resourceBase: { kind: 'directory', path: effective.teamDir },
    content,
    path: join(effective.teamDir, 'team.json'),
    metadata: {
      team: effective.name,
      ...(effective.displayName === undefined ? {} : { displayName: effective.displayName }),
      workflow: effective.workflow,
      coordinator: effective.experts.find((expert) => expert.role === 'coordinator').id,
      experts: effective.experts.map((expert) => expert.id),
     expertRoster: effective.experts.map((expert) => ({
       id: expert.id,
       role: expert.role,
       card: effective.cards.get(expert.id),
       // M5-2 audit prerequisite: the hint the lead is expected to pass to
       // subagent. Additive field; absent stays absent for old consumers.
       ...(expert.modelHint === undefined ? {} : { modelHint: expert.modelHint }),
       // 2026-12-22: this card is a teamEdits override masking the file card.
       ...(Array.isArray(effective.overriddenExperts) && effective.overriddenExperts.includes(expert.id)
         ? { overridden: true }
         : {}),
     })),
      // M8 live state flags (additive):
      ...(edited ? { edited: true } : {}),
      ...(disabledRoster.length > 0 ? { disabledExperts: disabledRoster } : {}),
      ...(variant === 'team' ? {} : { internal: true, role: variant, ...(expertId === undefined ? {} : { expertId }) }),
    },
  }
}
