/**
 * Strict team manifest (team.json) validation.
 *
 * Teams are DATA, never code: the accepted schema is a closed set of fields,
 * unknown keys are rejected as typos, every file reference must resolve inside
 * the team directory, and every cross-reference must name a roster expert.
 * Validation failures throw INVALID_TEAM with the file path and the exact
 * reason — never silently drop a team.
 */

import { readFile, realpath, stat } from 'node:fs/promises'
import { basename, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { pluginError } from './errors.js'
import { MCP_SERVER_NAME } from './mcp.js'

const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const PRIORITIES = ['P0', 'P1', 'P2']
const EXPERT_KEYS = ['id', 'role', 'card', 'modelHint']
const ESCALATION_KEYS = ['from', 'to', 'when', 'priority']
const MANIFEST_KEYS = ['name', 'displayName', 'description', 'whenToUse', 'workflow', 'knowledge', 'experts', 'escalations', 'reportLanguage']
const KNOWLEDGE_KEYS = ['mcp', 'notes']
const KNOWLEDGE_MCP_KEYS = ['server']
const MAX_EXPERTS = 13
const MAX_DESCRIPTION = 500
const MAX_DISPLAY_NAME = 100
const MAX_CARD_BYTES = 32 * 1024
const CARD_FENCE_PATTERN = /^\s*`{4,}/m

// 2026-12-28: 「库内实况」从 compose.js 常量搬进团队数据文件（team.json
// knowledge.notes 指向它）。文本被逐字拼进装配段落中间，所以约束与人设卡片同源：
// 单行、无管道符、无 4+ 反引号围栏、有字节上限。分节名是封闭词汇表——多一节即拼写错误。
const MAX_KB_NOTES_BYTES = 16 * 1024
const MAX_KB_NOTES_SECTION_BYTES = 8 * 1024
const KB_NOTES_SECTIONS = Object.freeze(['检索实况', '采集手册短式'])
const KB_NOTES_KEYS = Object.freeze(['search', 'handbook'])

// Single source of truth for the card-size/fence limits; config.js reuses
// both for teamEdits card overrides so file cards and edited cards follow
// exactly one rule set.
export { MAX_CARD_BYTES, CARD_FENCE_PATTERN }

/**
 * Persona card title line — the ONE place this shape is parsed (compose renders
 * dispatch targets and the `@team/expert` lexicon both need it, so it must not
 * drift between them): `# 专家：ai-innovation（人工智能创新部经理）`.
 * Group 1 is the expert id, group 2 the Chinese title (undefined when absent).
 */
export const CARD_TITLE = /^#\s*专家：\s*(\S+?)(?:（(.+?)）)?\s*$/m

/** Chinese title of a persona card body, or undefined when the card has none. */
export function cardTitle(cardText) {
  const title = CARD_TITLE.exec(String(cardText ?? ''))
  return title?.[2] !== undefined && title[2].trim() !== '' ? title[2].trim() : undefined
}
const MAX_TEAM_PROSE_BYTES = 64 * 1024

function fail(teamDir, message) {
  throw pluginError(`dsh-experts: ${join(teamDir, 'team.json')}: ${message}`, 'INVALID_TEAM', { teamDir })
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/**
 * Free-text fields that are interpolated into the skill body (tables, headers)
 * must stay single-line and pipe-free, or they could forge markdown structure.
 */
function assertSafeInlineText(teamDir, value, field) {
  if (/[\n\r|]/.test(value)) {
    fail(teamDir, `${field} must be a single line without "|" (would break markdown structure): ${JSON.stringify(value)}`)
  }
}

function rejectUnknownKeys(teamDir, object, allowed, where) {
  const unknown = Object.keys(object).filter((key) => !allowed.includes(key))
  if (unknown.length > 0) {
    fail(teamDir, `unknown key(s) ${unknown.join(', ')} in ${where}; allowed: ${allowed.join(', ')}`)
  }
}

/**
 * Verify a card path stays inside the team directory after normalization and
 * symlink resolution. Absolute paths, drive-prefixed paths (`C:foo` is
 * drive-relative on win32 and escapes via resolve), NUL bytes, and `..`
 * escapes are rejected on every platform.
 */
async function assertInsideTeamDir(teamDir, cardPath, label = 'expert card') {
  if (typeof cardPath !== 'string' || cardPath.trim() === '') {
    fail(teamDir, `${label} must be a non-empty relative path, got ${JSON.stringify(cardPath)}`)
  }
  if (cardPath.includes('\0')) {
    fail(teamDir, `${label} path contains a NUL byte: ${JSON.stringify(cardPath)}`)
  }
  if (isAbsolute(cardPath)) {
    fail(teamDir, `${label} must be relative, got absolute path ${cardPath}`)
  }
  if (/^[A-Za-z]:/.test(cardPath)) {
    fail(teamDir, `${label} must not carry a drive prefix: ${cardPath}`)
  }
  const resolved = resolve(teamDir, cardPath)
  const rel = relative(teamDir, resolved)
  if (rel === '' || rel === '..' || rel.startsWith(`..${sep}`)) {
    fail(teamDir, `${label} escapes the team directory: ${cardPath}`)
  }
  let realTarget
  let realTeamDir
  try {
    realTarget = await realpath(resolved)
    realTeamDir = await realpath(teamDir)
  } catch {
    return resolved // nonexistent targets are reported by the caller's existence check
  }
  const realRel = relative(realTeamDir, realTarget)
  if (realRel === '' || realRel === '..' || realRel.startsWith('..\\') || realRel.startsWith('../')) {
    fail(teamDir, `${label} escapes the team directory via symlink: ${cardPath}`)
  }
  return resolved
}

/**
 * Read the team's KB-reality notes (team.json `knowledge.notes`) into
 * `{ search, handbook }` — the two passages compose splices into the assembled
 * bodies. Kept out of the skill text on purpose: the file's own preamble and
 * maintainer comments are data-side only, never model-facing.
 */
async function readKbNotes(teamDir, notesPath) {
  const resolved = await assertInsideTeamDir(teamDir, notesPath, 'knowledge.notes')
  let info
  try {
    info = await stat(resolved)
  } catch (cause) {
    throw pluginError(
      `dsh-experts: knowledge.notes file not found: ${resolved} (referenced by ${join(teamDir, 'team.json')})`,
      'KB_NOTES_READ_FAILED',
      { teamDir, path: resolved, cause },
    )
  }
  if (!info.isFile()) {
    throw pluginError(
      `dsh-experts: knowledge.notes is not a regular file: ${resolved}`,
      'KB_NOTES_READ_FAILED',
      { teamDir, path: resolved },
    )
  }
  if (info.size > MAX_KB_NOTES_BYTES) {
    fail(teamDir, `knowledge.notes exceeds ${MAX_KB_NOTES_BYTES} bytes: ${notesPath} (${info.size} bytes)`)
  }
  let content
  try {
    content = await readFile(resolved, 'utf8')
  } catch (cause) {
    throw pluginError(
      `dsh-experts: knowledge.notes unreadable: ${resolved}`,
      'KB_NOTES_READ_FAILED',
      { teamDir, path: resolved, cause },
    )
  }

  const bodies = new Map()
  let current = null
  for (const line of content.split('\n')) {
    const heading = /^##\s+(.+?)\s*$/.exec(line)
    if (heading !== null) {
      const title = heading[1].trim()
      if (!KB_NOTES_SECTIONS.includes(title)) {
        fail(teamDir, `knowledge.notes has unknown section "## ${title}" (${notesPath}); allowed: ${KB_NOTES_SECTIONS.map((section) => `## ${section}`).join(', ')}`)
      }
      if (bodies.has(title)) fail(teamDir, `knowledge.notes repeats section "## ${title}" (${notesPath})`)
      current = []
      bodies.set(title, current)
      continue
    }
    current?.push(line)
  }

  const notes = {}
  for (const [index, title] of KB_NOTES_SECTIONS.entries()) {
    const key = KB_NOTES_KEYS[index]
    if (!bodies.has(title)) {
      fail(teamDir, `knowledge.notes is missing section "## ${title}" (${notesPath}); required sections: ${KB_NOTES_SECTIONS.map((section) => `## ${section}`).join(', ')}`)
    }
    const body = bodies.get(title).join('\n').trim()
    if (body === '') fail(teamDir, `knowledge.notes section "## ${title}" is empty (${notesPath})`)
    if (body.includes('\n')) {
      fail(teamDir, `knowledge.notes section "## ${title}" must be a single line (it is spliced inline into an assembled paragraph): ${notesPath}`)
    }
    if (body.includes('|')) fail(teamDir, `knowledge.notes section "## ${title}" contains "|" (would break markdown structure): ${notesPath}`)
    if (CARD_FENCE_PATTERN.test(body)) {
      fail(teamDir, `knowledge.notes section "## ${title}" contains a 4+ backtick fence line which would break skill-body fencing: ${notesPath}`)
    }
    const bytes = Buffer.byteLength(body, 'utf8')
    if (bytes > MAX_KB_NOTES_SECTION_BYTES) {
      fail(teamDir, `knowledge.notes section "## ${title}" exceeds ${MAX_KB_NOTES_SECTION_BYTES} bytes (${bytes}): ${notesPath}`)
    }
    notes[key] = body
  }
  return Object.freeze(notes)
}

async function readCard(teamDir, cardPath) {
  const resolved = await assertInsideTeamDir(teamDir, cardPath)
  let info
  try {
    info = await stat(resolved)
  } catch (cause) {
    throw pluginError(
      `dsh-experts: expert card not found: ${resolved} (referenced by ${join(teamDir, 'team.json')})`,
      'CARD_READ_FAILED',
      { teamDir, path: resolved, cause },
    )
  }
  if (!info.isFile()) {
    throw pluginError(`dsh-experts: expert card is not a regular file: ${resolved}`, 'CARD_READ_FAILED', {
      teamDir,
      path: resolved,
    })
  }
  if (info.size > MAX_CARD_BYTES) {
    fail(teamDir, `expert card exceeds ${MAX_CARD_BYTES} bytes: ${cardPath} (${info.size} bytes)`)
  }
  let content
  try {
    content = await readFile(resolved, 'utf8')
  } catch (cause) {
    throw pluginError(`dsh-experts: expert card unreadable: ${resolved}`, 'CARD_READ_FAILED', {
      teamDir,
      path: resolved,
      cause,
    })
  }
  if (CARD_FENCE_PATTERN.test(content)) {
    fail(teamDir, `expert card contains a 4+ backtick fence line which would break skill-body fencing: ${cardPath}`)
  }
  return content
}

/**
 * Validate one team directory and return its normalized manifest plus loaded
 * artifacts. Throws INVALID_TEAM / CARD_READ_FAILED on any violation.
 *
 * @param {string} teamDir absolute team directory
 * @param {{availableWorkflows: readonly string[]}} context
 */
export async function validateTeam(teamDir, { availableWorkflows }) {
  if (!isWorkflowList(availableWorkflows)) {
    throw pluginError('dsh-experts: availableWorkflows must be an array of template names', 'INVALID_CONFIG')
  }
  let raw
  try {
    raw = await readFile(join(teamDir, 'team.json'), 'utf8')
  } catch (cause) {
    throw pluginError(`dsh-experts: team.json not found or unreadable in ${teamDir}`, 'TEAM_READ_FAILED', {
      teamDir,
      cause,
    })
  }
  let parsed
  try {
    parsed = JSON.parse(raw)
  } catch (cause) {
    fail(teamDir, `invalid JSON: ${cause.message}`)
  }
  if (!isPlainObject(parsed)) fail(teamDir, 'manifest root must be a JSON object')
  rejectUnknownKeys(teamDir, parsed, MANIFEST_KEYS, 'manifest root')

  const name = parsed.name
  if (typeof name !== 'string' || !KEBAB.test(name)) fail(teamDir, `name must be kebab-case, got ${JSON.stringify(name)}`)
  const dirName = basename(teamDir)
  if (name !== dirName) fail(teamDir, `name "${name}" must equal the team directory name "${dirName}"`)

  // displayName is an optional panel-facing label (e.g. the Chinese team name).
  // It is never interpolated into the skill body, but stays single-line so it
  // cannot forge a table row if a consumer ever inlines it.
  const displayName = parsed.displayName
  if (displayName !== undefined && (typeof displayName !== 'string' || displayName.trim() === '')) {
    fail(teamDir, 'displayName must be a non-empty string when present')
  }
  if (displayName !== undefined) {
    if (displayName.length > MAX_DISPLAY_NAME) fail(teamDir, `displayName exceeds ${MAX_DISPLAY_NAME} characters`)
    assertSafeInlineText(teamDir, displayName, 'displayName')
  }

  const description = parsed.description
  if (typeof description !== 'string' || description.trim() === '') fail(teamDir, 'description must be a non-empty string')
  if (description.length > MAX_DESCRIPTION) fail(teamDir, `description exceeds ${MAX_DESCRIPTION} characters`)
  assertSafeInlineText(teamDir, description, 'description')

  const whenToUse = parsed.whenToUse
  if (whenToUse !== undefined && (typeof whenToUse !== 'string' || whenToUse.trim() === '')) {
    fail(teamDir, 'whenToUse must be a non-empty string when present')
  }
  if (whenToUse !== undefined) assertSafeInlineText(teamDir, whenToUse, 'whenToUse')

  const workflow = parsed.workflow
  if (typeof workflow !== 'string' || !availableWorkflows.includes(workflow)) {
    fail(teamDir, `workflow must be one of [${availableWorkflows.join(', ')}], got ${JSON.stringify(workflow)}`)
  }

  const experts = parsed.experts
  if (!Array.isArray(experts) || experts.length === 0) fail(teamDir, 'experts must be a non-empty array')
  if (experts.length > MAX_EXPERTS) fail(teamDir, `experts exceeds the maximum of ${MAX_EXPERTS}`)

  const ids = new Set()
  const cards = new Map()
  let coordinators = 0
  for (const [index, expert] of experts.entries()) {
    if (!isPlainObject(expert)) fail(teamDir, `experts[${index}] must be an object`)
    rejectUnknownKeys(teamDir, expert, EXPERT_KEYS, `experts[${index}]`)
    const id = expert.id
    if (typeof id !== 'string' || !KEBAB.test(id)) {
      fail(teamDir, `experts[${index}].id must be kebab-case, got ${JSON.stringify(id)}`)
    }
    if (ids.has(id)) fail(teamDir, `duplicate expert id "${id}"`)
    ids.add(id)
    const role = expert.role === undefined ? 'specialist' : expert.role
    if (role !== 'coordinator' && role !== 'specialist') {
      fail(teamDir, `experts[${index}].role must be "coordinator" or "specialist", got ${JSON.stringify(expert.role)}`)
    }
    if (role === 'coordinator') coordinators += 1
    if (expert.modelHint !== undefined && (typeof expert.modelHint !== 'string' || expert.modelHint.trim() === '')) {
      fail(teamDir, `experts[${index}].modelHint must be a non-empty string when present`)
    }
    if (expert.modelHint !== undefined) assertSafeInlineText(teamDir, expert.modelHint, `experts[${index}].modelHint`)
    cards.set(id, await readCard(teamDir, expert.card))
  }
  if (coordinators !== 1) {
    fail(teamDir, `exactly one expert must have role "coordinator", found ${coordinators}`)
  }

  const escalations = parsed.escalations ?? []
  if (!Array.isArray(escalations)) fail(teamDir, 'escalations must be an array')
  for (const [index, esc] of escalations.entries()) {
    if (!isPlainObject(esc)) fail(teamDir, `escalations[${index}] must be an object`)
    rejectUnknownKeys(teamDir, esc, ESCALATION_KEYS, `escalations[${index}]`)
    if (!ids.has(esc.from)) fail(teamDir, `escalations[${index}].from references unknown expert "${esc.from}"`)
    if (!ids.has(esc.to)) fail(teamDir, `escalations[${index}].to references unknown expert "${esc.to}"`)
    if (esc.from === esc.to) fail(teamDir, `escalations[${index}] cannot target itself (${esc.from})`)
    if (typeof esc.when !== 'string' || esc.when.trim() === '') {
      fail(teamDir, `escalations[${index}].when must be a non-empty string`)
    }
    assertSafeInlineText(teamDir, esc.when, `escalations[${index}].when`)
    if (!PRIORITIES.includes(esc.priority)) {
      fail(teamDir, `escalations[${index}].priority must be one of [${PRIORITIES.join(', ')}], got ${JSON.stringify(esc.priority)}`)
    }
  }

  const reportLanguage = parsed.reportLanguage ?? 'zh'
  if (reportLanguage !== 'zh' && reportLanguage !== 'en') {
    fail(teamDir, `reportLanguage must be "zh" or "en", got ${JSON.stringify(parsed.reportLanguage)}`)
  }

  const knowledge = parsed.knowledge
  let kbNotes
  if (knowledge !== undefined) {
    if (!isPlainObject(knowledge)) fail(teamDir, 'knowledge must be an object')
    rejectUnknownKeys(teamDir, knowledge, KNOWLEDGE_KEYS, 'knowledge')
    const mcp = knowledge.mcp
    if (mcp !== undefined) {
      if (!isPlainObject(mcp)) fail(teamDir, 'knowledge.mcp must be an object')
      rejectUnknownKeys(teamDir, mcp, KNOWLEDGE_MCP_KEYS, 'knowledge.mcp')
      if (typeof mcp.server !== 'string' || !MCP_SERVER_NAME.test(mcp.server)) {
        fail(teamDir, `knowledge.mcp.server must be an MCP server name ([A-Za-z0-9_-]{1,32}), got ${JSON.stringify(mcp.server)}`)
      }
    }
    // 库内实况文件：只有接了知识库通道的团队才谈得上「库内怎么检索」，
    // 声明 notes 却没 server 一律按拼写/配置错误对待（fail loud，不静默忽略）。
    const notes = knowledge.notes
    if (notes !== undefined) {
      if (typeof notes !== 'string' || notes.trim() === '') {
        fail(teamDir, `knowledge.notes must be a non-empty relative path, got ${JSON.stringify(notes)}`)
      }
      if (mcp?.server === undefined) {
        fail(teamDir, 'knowledge.notes requires knowledge.mcp.server (库内实况只对声明了知识库通道的团队有意义)')
      }
      kbNotes = await readKbNotes(teamDir, notes.trim())
    }
  }

  let teamProse = ''
  const prosePath = join(teamDir, 'TEAM.md')
  let proseStat
  try {
    proseStat = await stat(prosePath)
  } catch (cause) {
    if (cause !== null && typeof cause === 'object' && cause.code === 'ENOENT') {
      proseStat = undefined // TEAM.md is optional prose; absence is fine
    } else {
      throw pluginError(`dsh-experts: TEAM.md unreadable: ${prosePath}`, 'TEAM_READ_FAILED', { teamDir, cause })
    }
  }
  if (proseStat !== undefined && proseStat.isFile()) {
    if (proseStat.size > MAX_TEAM_PROSE_BYTES) {
      fail(teamDir, `TEAM.md exceeds ${MAX_TEAM_PROSE_BYTES} bytes (${proseStat.size})`)
    }
    try {
      teamProse = await readFile(prosePath, 'utf8')
    } catch (cause) {
      throw pluginError(`dsh-experts: TEAM.md unreadable: ${prosePath}`, 'TEAM_READ_FAILED', { teamDir, cause })
    }
  }

  return Object.freeze({
    name,
    displayName: displayName === undefined ? undefined : displayName.trim(),
    description: description.trim(),
    whenToUse: whenToUse === undefined ? undefined : whenToUse.trim(),
    workflow,
    reportLanguage,
    knowledge: knowledge === undefined ? undefined : Object.freeze({
      mcp: knowledge.mcp === undefined ? undefined : Object.freeze({ server: knowledge.mcp.server }),
      ...(knowledge.notes === undefined ? {} : { notes: knowledge.notes.trim() }),
    }),
    ...(kbNotes === undefined ? {} : { kbNotes }),
    experts: Object.freeze(
      experts.map((expert) => ({
        id: expert.id,
        role: expert.role === undefined ? 'specialist' : expert.role,
        card: expert.card,
        modelHint: expert.modelHint,
      })),
    ),
    escalations: Object.freeze(escalations.map((esc) => ({ ...esc }))),
    teamDir,
    teamProse,
    cards: Object.freeze(cards),
  })
}

function isWorkflowList(value) {
  return Array.isArray(value) && value.every((item) => typeof item === 'string' && item.trim() !== '')
}
