/**
 * M1 — deterministic `@专家` text detection.
 *
 * The harness client is untouched, so `@数字银行管理部专家` arrives as plain
 * text inside the user's message. This module scans claimed user messages at
 * `agent/pre-step` and, on a roster hit, appends one injected instruction
 * message that asks the model to load and run `experts-<team>` — replicating
 * the determinism of a native user-explicit `/experts-<team>` invocation
 * without composer chips or URI support.
 *
 * Everything here is pure (no fs, no ctx) so the unit tests can exercise the
 * matching rules directly; `src/index.js` wires the cache and the hook.
 *
 * Lexicon entries come from team DATA, never hardcoded:
 * - the skill name itself (`experts-<team>`),
 * - the team name (`<team>`),
 * - the parenthesised display name on a persona card title line
 *   (`# 专家：director（数字银行管理部总经理）` → `数字银行管理部总经理`),
 * - explicit `mention.aliases` config (`"数字银行管理部": "njcb-digital-banking"`).
 * - each team's manifest `displayName` (the Chinese label the composer inserts,
 *   2026-12-18: team picks surface as @中文团队名, not the kebab id).
 *
 * Expert ids are deliberately NOT lexicon terms: ids are internal protocol
 * (qualified `@team/<id>` syntax, dispatch descriptions) and never surface in
 * user-visible suggestion lists (2026-12-18 decision: Chinese-title display
 * everywhere, ids hidden).
 */

const CJK = '\u4e00-\u9fff\u3400-\u4dbf'
const WORD_CHARS = new Set(['-', '_', '.'])
const isWordChar = (ch) =>
  ch !== undefined &&
  (/[A-Za-z0-9]/.test(ch) || WORD_CHARS.has(ch) || new RegExp(`[${CJK}]`).test(ch))

/**
 * Build the alias -> target lexicon from loaded team definitions.
 *
 * @param definitions - array of
 *   `{ skillName, team, rank?, experts: [{ id, cardTitle }] }` (see extractTeamDefinition)
 * @param aliases - `{ "<alias text>": "<team name>" }` from config
 * @param arbitration - `'ask'` (default) or `'nearest'`: what a same-word hit on
 *   several teams means. 'nearest' resolves it to the lowest rank (project beats
 *   user beats bundled) instead of asking the user.
 * @returns sorted (longest first) array of `{ text, matches }`
 */
export function buildLexicon(definitions, aliases = {}, arbitration = 'ask') {
  const entries = new Map()
  // One bucket key per (text). A team contributes at most ONE entry per text:
  // the team's own name colliding with its expert id (a roster that names its
  // only expert after the team) must not read as a cross-team ambiguity.
  const add = (text, entry) => {
    const key = text.trim()
    if (key === '') return
    const bucket = entries.get(key) ?? []
    if (bucket.some((item) => item.skillName === entry.skillName)) return
    bucket.push(entry)
    entries.set(key, bucket)
  }
  for (const definition of definitions) {
    const own = (extra = {}) => ({
      skillName: definition.skillName,
      team: definition.team,
      ...(definition.rank === undefined ? {} : { rank: definition.rank }),
      ...extra,
    })
    add(definition.skillName, own())
    add(definition.team, own())
    // Chinese team label (manifest displayName): the composer inserts it for
    // whole-team dispatch, so it must claim like the kebab id does. add()
    // dedups by skillName, so a displayName that repeats the team id costs
    // nothing.
    if (definition.displayName !== undefined) add(definition.displayName, own())
    for (const expert of definition.experts) {
      // Only the cardTitle becomes a mention term; the expert id stays
      // internal (qualified syntax resolves ids via expertIds, not the lexicon).
      if (expert.cardTitle !== undefined) add(expert.cardTitle, own({ expertId: expert.id }))
    }
  }
  for (const [alias, team] of Object.entries(aliases)) {
    const definition = definitions.find((d) => d.team === team)
    if (definition === undefined) continue // alias to unknown team: ignored, discovery stays authoritative
    add(alias, { skillName: definition.skillName, team: definition.team, ...(definition.rank === undefined ? {} : { rank: definition.rank }) })
  }
  const lexicon = []
  for (const [text, bucket] of entries) {
    lexicon.push({ text, matches: arbitrate(bucket, arbitration) })
  }
  lexicon.sort((a, b) => b.text.length - a.text.length || a.text.localeCompare(b.text))
  return lexicon
}

/**
 * Deterministic cross-team arbitration for one lexicon text.
 *
 * 'ask' (default): a multi-team word stays ambiguous and the engine asks the
 * user to disambiguate (or to use the qualified `@team/expert` form).
 * 'nearest': collapse to the lowest rank, ties broken by skill name so the
 * outcome never depends on discovery ordering.
 */
export function arbitrate(matches, strategy = 'ask') {
  if (strategy !== 'nearest' || matches.length < 2) return matches
  const sorted = [...matches].sort(
    (a, b) => (a.rank ?? Number.POSITIVE_INFINITY) - (b.rank ?? Number.POSITIVE_INFINITY) || a.skillName.localeCompare(b.skillName),
  )
  return [sorted[0]]
}

/** Qualified mention syntax: `@<team>[/<expert>]` — an explicit, never-ambiguous target. */
const QUALIFIED = /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\/([A-Za-z0-9][A-Za-z0-9._-]*))?/
const TEAM_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

/**
 * Match a qualified `@team/expert` mention against the discovered teams.
 *
 * @returns `{ qualified: true, skillName, team, expertId?, unknownExpert? }` on a
 *   known team hit, `{ qualified: true, unknownTeam: true }` when the token after
 *   `@` is team-shaped but no team carries that name, else `undefined` (the text
 *   is left to the alias lexicon, so `@someone@example.com` stays normal text).
 */
export function matchQualified(rest, teamByName) {
  const found = QUALIFIED.exec(rest)
  if (found === null) return undefined
  const [, team, expertId] = found
  if (!TEAM_NAME.test(team)) return undefined
  const definition = teamByName.get(team)
  if (definition === undefined) {
    // Only claim the token when a slash follows (`@nosuchteam/expert`): a bare
    // `@somename` must stay unclaimed so aliases and ordinary @handles still work.
    if (expertId === undefined) return undefined
    return { qualified: true, unknownTeam: true, team, expertId }
  }
  return {
    qualified: true,
    skillName: definition.skillName,
    team: definition.team,
    ...(expertId === undefined ? {} : { expertId }),
    ...(expertId !== undefined && definition.expertIds !== undefined && !definition.expertIds.includes(expertId) ? { unknownExpert: expertId } : {}),
  }
}

/** Persona card title line: `# 专家：director（数字银行管理部总经理）`. */
const CARD_TITLE = /^#\s*专家：\s*(\S+?)(?:（(.+?)）)?\s*$/m

/** Reduce one loaded team definition (`loadTeam` result) to lexicon input. */
export function extractTeamDefinition(definition) {
  const experts = (definition.metadata?.expertRoster ?? []).map((expert) => {
    const title = CARD_TITLE.exec(expert.card ?? '')
    return {
      id: expert.id,
      cardTitle: title?.[2] !== undefined && title[2].trim() !== '' ? title[2].trim() : undefined,
    }
  })
  return {
    skillName: definition.name,
    team: definition.metadata?.team ?? definition.name,
    ...(typeof definition.metadata?.displayName === 'string' && definition.metadata.displayName !== ''
      ? { displayName: definition.metadata.displayName }
      : {}),
    experts,
    ...(definition.rank === undefined ? {} : { rank: definition.rank }),
    expertIds: experts.map((expert) => expert.id),
  }
}

/**
 * Find mention hits in one text. Longest alias wins at each `@` position.
 *
 * matchMode:
 * - `prefix` (default): the alias must start right after `@`; trailing
 *   characters are the user's business ("@数字银行管理部专家帮我看" hits).
 * - `exact`: additionally the character after the alias must NOT be a word
 *   character (letters/digits/CJK/-_.), so "@director-general" does not hit
 *   "@director".
 *
 * requireMentionLineStart: the `@` must be the first character of the message
 * or of a line.
 *
 * teamByName (M5-3): when supplied, the qualified form `@team[/expert]` is
 * matched first at word-boundary positions and is never ambiguous. A team-shaped
 * token with no known team is reported as unknownTeam so the engine can tell the
 * user instead of guessing.
 *
 * @returns array of `{ text, skillName, team, expertId?, ambiguous }`, deduped
 *   by skillName+text; `ambiguous` entries carry all candidate matches and no
 *   single skillName.
 */
export function detectMentions(text, lexicon, { matchMode = 'prefix', requireMentionLineStart = false, teamByName, knownTeams = [] } = {}) {
  if (typeof text !== 'string' || text === '') return []
  const results = []
  const seen = new Set()
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== '@') continue
    if (requireMentionLineStart && i !== 0 && text[i - 1] !== '\n') continue
    const rest = text.slice(i + 1)
    if (teamByName !== undefined && (i === 0 || /\s/.test(text[i - 1]))) {
      const qualified = matchQualified(rest, teamByName)
      if (qualified !== undefined) {
        const key = 'qualified:' + qualified.team + '/' + (qualified.expertId ?? '')
        if (seen.has(key)) continue
        seen.add(key)
        const matched = (QUALIFIED.exec(rest) ?? [''])[0]
        results.push({
          text: matched.slice(0, (qualified.expertId === undefined ? qualified.team : qualified.team + '/' + qualified.expertId).length),
          ambiguous: false,
          ...(qualified.unknownTeam ? { knownTeams } : {}),
          ...qualified,
        })
        continue
      }
    }
    const entry = lexicon.find((candidate) => rest.startsWith(candidate.text))
    if (entry === undefined) continue
    const after = rest[entry.text.length]
    if (matchMode === 'exact' && isWordChar(after)) continue
    const key = entry.text
    if (seen.has(key)) continue
    seen.add(key)
    if (entry.matches.length > 1) {
      results.push({ text: entry.text, ambiguous: true, candidates: entry.matches })
    } else {
      const match = entry.matches[0]
      results.push({ text: entry.text, ambiguous: false, ...match })
    }
  }
  return results
}

/**
 * Render the injected instruction content for a set of hits. Ambiguous aliases
 * (same name in several teams) receive a disambiguation prompt instead of an
 * automatic skill call — the engine never guesses a team.
 */
export function renderMentionInstruction(hits) {
  const lines = []
  for (const hit of hits) {
    if (hit.unknownTeam) {
      const options = hit.knownTeams.length === 0 ? '（当前没有可用专家团）' : hit.knownTeams.join('、')
      lines.push(
        `用户写了 @${hit.text}，该限定格式指向的专家团 ${hit.team} 不存在。可用团队：${options}。请向用户说明并不要自行选择团队。`,
      )
      continue
    }
    if (hit.qualified) {
      const target = hit.expertId === undefined
        ? `专家团 ${hit.skillName}（团队 ${hit.team}）`
        : `专家团 ${hit.skillName}（团队 ${hit.team}）中的专家 ${hit.expertId}`
      lines.push(
        `用户通过 @${hit.text} 以限定格式显式请求 ${target}，不存在歧义。请立即加载并按该技能的工作流处理本轮请求（等价于用户直接调用 /${hit.skillName}），不要把这条注入当作普通用户发言转述。`,
      )
      if (hit.unknownExpert !== undefined) {
        lines.push(`注意：该团队的花名册中没有 ${hit.unknownExpert}，请向用户确认专家 id，不要臆造成员。`)
      }
      continue
    }
    if (hit.ambiguous) {
      const options = hit.candidates.map((c) => `/${c.skillName}`).join('、')
      // M5-3: offer copyable qualified forms instead of a placeholder. The
      // `@<team>/<expert>` syntax only accepts kebab-case team names, and the
      // trailing expert id comes from the candidate that actually declares one;
      // teams outside that charset stay on the /experts-<team> command route.
      const forms = hit.candidates
        .filter((c) => TEAM_NAME.test(String(c.team ?? '')))
        .map((c) => '@' + c.team + (c.expertId === undefined ? '' : '/' + c.expertId))
      const hint = forms.length === 0 ? '' : `，或改用限定写法 ${forms.join(' 或 ')}`
      lines.push(
        `用户消息中的 @${hit.text} 同时命中多个专家团，无法自动选择。请向用户说明歧义并请用户使用以下明确方式之一：命令 ${options}${hint}。`,
      )
      continue
    }
    const target = hit.expertId === undefined
      ? `专家团 ${hit.skillName}（团队 ${hit.team}）`
      : `专家团 ${hit.skillName}（团队 ${hit.team}）中的专家 ${hit.expertId}`
    lines.push(
      `用户通过 @${hit.text} 显式请求 ${target}。请立即加载并按该技能的工作流处理本轮请求（这等价于用户直接调用 /${hit.skillName}），不要把这条注入当作普通用户发言转述。`,
    )
  }
  return `<system-reminder>\n${lines.join('\n')}\n</system-reminder>`
}

/**
 * Build the injected UserMessage-shaped object. Mirrors the shape the runtime
 * already accepts (verified by the seam spike): a fresh uuid `id`, `role:
 * 'user'`, and a synthetic source kind so transcript consumers can tell it
 * apart from human text.
 */
export function makeInjectionMessage(instruction, randomId) {
  return {
    id: randomId(),
    role: 'user',
    content: [{ type: 'text', text: instruction }],
    source: { kind: 'agent-inject' },
  }
}

/**
 * Render one injected skill body, mirroring the harness user-explicit
 * invocation shape (`skill/src/index.ts` renderSkillContent) so the model sees
 * the same <skill_content> wrapper on the gesture path and the @-mention path.
 * Self-contained string building: the plugin never imports harness internals.
 */
export function renderMentionedSkill(definition) {
  const name = String(definition.name ?? '').replace(/"/g, '&quot;')
  return [
    `<skill_content name="${name}">`,
    '<skill_instructions>',
    definition.content,
    '</instructions>',
    '</skill_content>',
  ].join('\n')
}

/** One turn's mention decision for a pre-step listener (pure; testable). */
export function planMentionInjection({ text, dictionary, seenThisTurn = new Set(), config }) {
  const hits = detectMentions(text, dictionary, {
    matchMode: config.mentionMatchMode,
    requireLineStart: config.mentionRequireLineStart,
  })
  const fresh = hits.filter((hit) => !seenThisTurn.has(hit.term))
  if (fresh.length === 0) return { kind: 'none' }
  const messages = []
  for (const hit of fresh) {
    if (hit.ambiguous) {
      messages.push({
        ambiguity: true,
        text: `用户写了 @${hit.term}，但多个专家团都匹配该词条：${hit.skillNames.join('、')}。请向用户确认要调用哪个团队，本轮不要自行选择。`,
      })
      continue
    }
    messages.push({
      ambiguity: false,
      skillName: hit.skillName,
      text: `用户通过 @${hit.term} 显式调用技能 "${hit.skillName}"（文本 @ 检测注入，等同 user-explicit invocation）。立即按以下技能内容执行本轮任务。\n${renderMentionedSkill(hit.definition ?? { name: hit.skillName, content: `（技能正文加载失败，请用 skill 工具加载 "${hit.skillName}"）` })}`,
    })
  }
  return { kind: 'inject', freshTerms: fresh.map((hit) => hit.term), messages }
}

/* ------------------------------------------------------------------ *
 * Runtime wiring (index.js): team discovery cache + agent/pre-step.
 * ------------------------------------------------------------------ */

const LEXICON_TTL_MS = 2000
const SEEN_LIMIT = 256

/**
 * Map config extras into buildLexicon's alias format. `mentionExtraTerms` are
 * team-agnostic: with exactly one discovered team they resolve to it; with
 * several teams they are skipped (the engine never guesses a team — users
 * should use `mentionAliases` for explicit mapping instead).
 */
export function toLexiconAliases({ extraTerms, aliasMap, definitions }) {
  const aliases = { ...aliasMap }
  for (const term of extraTerms) {
    if (aliases[term] !== undefined) continue
    if (definitions.length === 1) aliases[term] = definitions[0].team
  }
  return aliases
}

/**
 * Build the per-turn mention injector used as the `agent/pre-step` listener.
 *
 * @param services - `{ resolved, discover, load, now?, randomId?, logger? }`
 *   discover: async ({cwd, signal}) => candidates (teams.discoverTeams bound to
 *   resolved config); load: async (candidate) => team definition (loadTeam
 *   bound); both injected so this module stays free of ctx.
 * @returns async (payload, next) => PreStepDecision-shaped object
 */
export function createMentionInjector(services) {
  const { resolved, discover, load } = services
  const now = services.now ?? (() => Date.now())
  const randomId = services.randomId ?? (() => String(Math.random()))
  const logger = services.logger
  let cache = null // { expiry, definitions, skillByName }

  async function snapshot(cwd) {
    if (cache !== null && cache.expiry > now()) return cache
    const candidates = await discover({ cwd })
    const list = Array.isArray(candidates) ? candidates : (candidates.candidates ?? [])
    const definitions = []
    const skillByName = new Map()
    const teamByName = new Map()
    for (const candidate of list) {
      try {
        const definition = await load(candidate)
        if (definition === undefined) continue
        definitions.push(definition)
        skillByName.set(definition.name, definition)
        const reduced = extractTeamDefinition(definition)
        teamByName.set(reduced.team, reduced)
      } catch (error) {
        logger?.warn?.(`dsh-experts: mention lexicon skipped a team: ${String(error)}`)
      }
    }
    const aliases = toLexiconAliases({
      extraTerms: resolved.mentionExtraTerms,
      aliasMap: resolved.mentionAliases,
      definitions: definitions.map(extractTeamDefinition),
    })
    const lexicon = buildLexicon(definitions.map(extractTeamDefinition), aliases, resolved.mentionArbitration)
    cache = { expiry: now() + LEXICON_TTL_MS, lexicon, skillByName, teamByName }
    return cache
  }

  const seen = new Map() // `${agentId}:${turn}` -> Set<hitKey>; per-turn dedupe
  function seenSet(key) {
    let set = seen.get(key)
    if (set === undefined) {
      if (seen.size >= SEEN_LIMIT) seen.delete(seen.keys().next().value)
      set = new Set()
      seen.set(key, set)
    }
    return set
  }

  async function mentionInjector(payload, next) {
    const { messages, turn, agent } = payload
    if (messages.length === 0) return next() // continuation steps carry no claimed input
    const userText = messages
      .filter((message) => message.source?.kind === 'user')
      .flatMap((message) => message.content)
      .filter((block) => block.type === 'text')
      .map((block) => block.text)
      .join('\n')
    if (!userText.includes('@')) return next()

    let hits
    let snap
    try {
      snap = await snapshot(services.cwd?.())
      hits = detectMentions(userText, snap.lexicon, {
        matchMode: resolved.mentionMatchMode,
        requireMentionLineStart: false,
        teamByName: snap.teamByName,
        knownTeams: [...snap.teamByName.keys()],
      })
    } catch (error) {
      logger?.warn?.(`dsh-experts: mention detection failed, passing turn through: ${String(error)}`)
      return next()
    }
    const dedupeKey = `${agent?.id ?? 'agent'}:${turn ?? 0}`
    const fresh = hits.filter((hit) => !seenSet(dedupeKey).has(hit.text))
    if (fresh.length === 0) return next()
    for (const hit of fresh) seenSet(dedupeKey).add(hit.text)

    const blocks = [{ type: 'text', text: renderMentionInstruction(fresh) }]
    for (const hit of fresh) {
      if (hit.ambiguous || hit.unknownTeam) continue // no target to inline
      const definition = snap.skillByName.get(hit.skillName)
      if (definition !== undefined) blocks.push({ type: 'text', text: renderMentionedSkill(definition) })
    }
    const injection = {
      id: randomId(),
      role: 'user',
      content: blocks,
      source: { kind: 'agent-inject' },
    }
    const downstream = await next()
    if (downstream.kind !== 'enter') return downstream // respects an earlier reject
    return { ...downstream, messages: [...downstream.messages, injection] }
  }

  return Object.assign(mentionInjector, {
    /** M5-1: drop the team-definition cache so the next turn re-discovers. */
    invalidate: () => {
      cache = null
      seen.clear()
    },
  })
}
