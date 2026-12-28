/**
 * M1 — deterministic `@专家` text detection.
 *
 * The harness client is untouched, so `@数字银行管理部专家` arrives as plain
 * text inside the user's message. This module scans claimed user messages at
 * `agent/pre-step` and, on a roster hit, appends one injected message carrying
 * the prompt body itself: `@团` inlines the 团长协议, `@团/专家` inlines only that
 * expert's 单专家正文 (2026-12-26 rules — no other persona text enters the session).
 * Inlining (rather than telling the model to load the skill) is now mandatory:
 * `experts-<team>` is modelInvocable=false, so only an explicit user gesture
 * (this path, or the slash menu) can bring a team in.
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
// Persona card title line lives in src/manifest.js (shared with src/compose.js,
// which renders the same Chinese title into the roster table).
import { cardTitle } from './manifest.js'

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


/** Reduce one loaded team definition (`loadTeam` result) to lexicon input. */
export function extractTeamDefinition(definition) {
  const experts = (definition.metadata?.expertRoster ?? []).map((expert) => {
    return {
      id: expert.id,
      cardTitle: cardTitle(expert.card ?? ''),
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
 * - `exact` (default, 与出厂配置 `mentionMatchMode` 同源): the character right after
 *   the alias must NOT be a word character (letters/digits/CJK/-_.), so
 *   "@director-general" does not hit "@director" and "@数字银行管理部总经理助手" does
 *   not hit "@数字银行管理部总经理". 汉字连写（"@数字银行管理部专家帮我看"）在 exact 下
 *   同样**不**自动命中：边界拒绝意味着「看着像但不是同一个词」，引擎不替用户猜团队——
 *   猜错会把整段人设静默装进上下文（fail quiet），漏触发却是可见、可重试的。
 *   代价由 `rejectedOut` 兜住：被边界规则单独拒掉的候选交给注入侧提示用户确认。
 * - `prefix`: the alias must start right after `@`; trailing characters are the
 *   user's business for every alias（"@数字银行管理部专家帮我看" 与 "@director-general"
 *   都命中）。想让用户省掉空格就显式配这个值。
 *
 * 默认值与 `resolveConfig` 的 `mentionMatchMode` 出厂默认对齐（2026-12-27 修正：本函数
 * 曾默认 'prefix' 而配置默认 'exact'，直接调用本函数的路径会拿到与运行时不同的语义）。
 *
 * requireMentionLineStart: the `@` must be the first character of the message
 * or of a line.
 *
 * teamByName (M5-3): when supplied, the qualified form `@team[/expert]` is
 * matched first at word-boundary positions and is never ambiguous. A team-shaped
 * token with no known team is reported as unknownTeam so the engine can tell the
 * user instead of guessing.
 *
 * rejectedOut: 可选数组，由调用方传入；凡是别名文本匹配上了、**仅**被 exact 边界规则
 *   拒掉的候选，以 `{ text, tail, matches }` 收进来。只用于「差一点就命中」的确认提示，
 *   不进入正常 hit 语义。
 *
 * @returns array of `{ text, skillName, team, expertId?, ambiguous }`, deduped
 *   by skillName+text; `ambiguous` entries carry all candidate matches and no
 *   single skillName.
 */
export function detectMentions(
  text,
  lexicon,
  { matchMode = 'exact', requireMentionLineStart = false, teamByName, knownTeams = [], rejectedOut } = {},
) {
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
    if (matchMode === 'exact' && isWordChar(after)) {
      // 边界拒绝＝「看着像但不是一个词」，引擎**不替用户猜**（宪法：fail loud 优先于顺手命中）。
      // 中文连写因此默认不触发——用 rejectedOut 收下这次拒绝，让注入侧提示用户确认，
      // 而不是静默什么都不发生（2026-12-27 m00405 体检第 14 项）。
      if (rejectedOut !== undefined) {
        rejectedOut.push({ text: entry.text, tail: rest.slice(entry.text.length, entry.text.length + 16), matches: entry.matches })
      }
      continue
    }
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
      lines.push(renderExplicitLine(hit, true))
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
    lines.push(renderExplicitLine(hit, false))
  }
  return `<system-reminder>\n${lines.join('\n')}\n</system-reminder>`
}

/**
 * 「差一点就命中」的提示文本：exact 边界规则把看着像的别名拒掉时，引擎不猜团队，但也不能
 * 静默——用户看到的就是「@ 了个团队名，什么都没发生」。这里只提示确认，不装载任何正文。
 * 与 unknownTeam / ambiguous 同一套处置口径（宪法 2：fail loud，不替用户臆测）。
 */
export function renderNearMissInstruction(rejected) {
  const lines = []
  const seen = new Set()
  for (const item of rejected ?? []) {
    if (item?.text === undefined || seen.has(item.text)) continue
    seen.add(item.text)
    if (lines.length >= 3) break
    const targets = [...new Set((item.matches ?? []).map((m) => `/experts-${m.team}`))].slice(0, 3)
    const where = targets.length === 0 ? '' : `（候选命令：${targets.join('、')}）`
    lines.push(
      `用户写了 @${item.text}${item.tail ? String(item.tail) : ''}，词典里没有完全对应的专家/团队名，最接近的是 @${item.text}${where}。` +
        '请向用户确认是否要调用它；确认之前不要装载任何专家团或专家正文，也不要自行选择团队或臆造成员。' +
        '若用户本就要连写触发，提示把 `mentionMatchMode` 配成 "prefix"。',
    )
  }
  if (lines.length === 0) return null
  return `<system-reminder>\n${lines.join('\n')}\n</system-reminder>`
}

/**
 * The explicit-invocation line (2026-12-26 three-rule rework). It used to say
 * "请立即加载该技能" — with `experts-<team>` now modelInvocable=false the model
 * cannot do that, and it does not need to: the matching body is inlined right
 * below this line. The wording therefore states what was injected and which
 * boundary applies (团 = 团长协议; 单专家 = 该专家正文 only, 完不成再提示用户改用团).
 */
function renderExplicitLine(hit, qualified) {
  const via = qualified ? '以限定格式显式请求' : '显式请求'
  if (hit.expertId === undefined) {
    return [
      `用户通过 @${hit.text} ${via}专家团 ${hit.skillName}（团队 ${hit.team}），等价于用户直接调用 /${hit.skillName}。`,
      `团长协议正文已随本条注入（下方 skill_content），**不要再调用 \`skill\` 工具装载 \`${hit.skillName}\`**（该件仅显式调用可用）。`,
      `按其中第 0 步与第 1 步处理本轮：先做记忆空间自检与采集派遣，再请总经理研判并回派遣清单；被派遣专家的人设件（\`specialist-${hit.team}-…\`）由第 2 步按需装载，不要提前把全部人设读进本会话。`,
      '不要把这条注入当作普通用户发言转述。',
    ].join('')
  }
  return [
    `用户通过 @${hit.text} ${via}专家团 ${hit.skillName}（团队 ${hit.team}）中的专家 ${hit.expertId}，${qualified ? '限定格式已指明团队与专家，不存在歧义' : '该名称在本部署只匹配这一位专家，不存在歧义'}。`,
    `该专家的人设卡与单专家协议已随本条注入（下方 skill_content），**不要装载团长协议，也不要装载其他专家的人设件**。`,
    '本轮只启用这一位专家：按单专家协议作答（需要独立视角时用 subagent 派遣该专家本人，不派遣其他成员）；若任务明显超出其分管范围，把这一点告诉用户并建议改用 `/' + hit.skillName + '` 或 `@' + hit.team + '` 走专家团，不要擅自扩权。',
    '不要把这条注入当作普通用户发言转述。',
  ].join('')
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
        // Internal parts (coordinator-/specialist-/collector-) are loadable prompt
        // bodies, not mentionable teams: they would add 13+ lexicon rows per team
        // and their reduced definitions carry no team name of their own.
        if (candidate.metadata?.internal === true) continue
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

  /** 把 blocks 作为 agent-inject 用户消息追加到 next() 的进入结果上（早退则原样放行）。 */
  async function emitInjection(blocks, next) {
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
    const rejected = []
    try {
      snap = await snapshot(services.cwd?.())
      hits = detectMentions(userText, snap.lexicon, {
        matchMode: resolved.mentionMatchMode,
        requireMentionLineStart: false,
        teamByName: snap.teamByName,
        knownTeams: [...snap.teamByName.keys()],
        rejectedOut: rejected,
      })
    } catch (error) {
      logger?.warn?.(`dsh-experts: mention detection failed, passing turn through: ${String(error)}`)
      return next()
    }
    const dedupeKey = `${agent?.id ?? 'agent'}:${turn ?? 0}`
    const fresh = hits.filter((hit) => !seenSet(dedupeKey).has(hit.text))
    if (fresh.length === 0) {
      // exact 边界拒绝过的别名：本轮一个真命中也没有时，提示用户确认，别让它静默消失。
      const near = rejected.filter((item) => !seenSet(dedupeKey).has('nearmiss:' + item.text))
      if (near.length === 0) return next()
      for (const item of near) seenSet(dedupeKey).add('nearmiss:' + item.text)
      const text = renderNearMissInstruction(near)
      if (text === null) return next()
      return emitInjection([{ type: 'text', text }], next)
    }
    for (const hit of fresh) seenSet(dedupeKey).add(hit.text)

    const blocks = [{ type: 'text', text: renderMentionInstruction(fresh) }]
    for (const hit of fresh) {
      if (hit.ambiguous || hit.unknownTeam) continue // no target to inline
      const definition = snap.skillByName.get(hit.skillName)
      if (definition === undefined) continue
      let body = definition
      if (hit.expertId !== undefined && typeof services.loadDirectBody === 'function') {
        // 单专家（规则 2）：注入「这一位」的人设卡 + 单专家协议。团队名保持
        // `experts-<team>`，src/wiki.js 的团队归属解析才能命中（它按前缀切片）。
        try {
          const direct = await services.loadDirectBody(hit.team, hit.expertId)
          if (direct !== null) body = { name: definition.name, content: direct }
        } catch (error) {
          logger?.warn?.(`dsh-experts: single-expert body unavailable for ${hit.team}/${hit.expertId}: ${String(error)}`)
          blocks.push({ type: 'text', text: `（注：专家 ${hit.expertId} 的正文未能注入——${String(error).split('\n')[0]}。请如实告知用户，不要冒充该专家人设作答。）` })
          continue
        }
      }
      blocks.push({ type: 'text', text: renderMentionedSkill(body) })
    }
    return emitInjection(blocks, next)
  }


  return Object.assign(mentionInjector, {
    /** M5-1: drop the team-definition cache so the next turn re-discovers. */
    invalidate: () => {
      cache = null
      seen.clear()
    },
  })
}
