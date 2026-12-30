/**
 * M3 — expert-turn summaries appended to the personal LLM Wiki.
 *
 * Detection is event-driven (docs/seams.md §3): a main-session turn that
 * settled at least one `subagent` tool call whose description matches the
 * team lead/expert label protocol (`<team> lead` / `<team> expert:<id>`,
 * the stable tag defined by the workflow templates) counts as an expert
 * interaction. On `turn/end` (reason completed) the tracker issues ONE
 * independent small request through the injected llm (never entering any
 * session log, auto-review precedent) and appends a redacted markdown
 * section to the wiki file.
 *
 * Hard rules:
 * - idempotency: `(sessionId, turn)` settles at most one section ever;
 * - redaction: prompt-level prohibition plus pre-write pattern validation;
 *   a violation REJECTS the write (never a partial leak);
 * - isolation: every failure path is swallowed into a log line + a
 *   a log line + a wiki audit record through the shared plugin-record channel
 *   (src/record.js, S17); the main turn is never blocked;
 * - serialization: appends run through one in-process queue (no interleave).
 * - sink: `wikiSink: 'mnemon'` (config) routes the redacted section into a
 *   dsh-mnemon memory space through the external `mnemon` CLI instead of the
 *   wiki file (src/memory.js; contract in the CLAUDE.md 接点台账); failures
 *   stay loud via logs + session records, never a silent file fallback.
 */

import { appendFile, mkdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'
import { pluginError } from './errors.js'
import { createMnemonAppender, receiptInsightId } from './memory.js'
import { createRecordChannel, RECORD_NAMESPACE } from './record.js'

/* ---------------------------- redaction ------------------------------ */

/**
 * Built-in sensitive patterns for the banking scenario. Matching is on the
 * SUMMARY text about to be written; violations are reported by NAME only —
 * matched原文 never reaches logs or session events.
 */
export const DEFAULT_REDACTIONS = Object.freeze([
  { name: 'id-card', source: '(?<![0-9Xx])\\d{17}[0-9Xx](?![0-9Xx])' },
  { name: 'phone-cn', source: '(?<!\\d)1[3-9]\\d{9}(?!\\d)' },
  { name: 'bank-card', source: '(?<!\\d)\\d{16,19}(?!\\d)' },
  { name: 'bank-card-spaced', source: '\\d{4}(?:[ -]\\d{4}){3,4}' },
  { name: 'credential-assignment', source: '(?:密码|口令|api[_ -]?key|token|密钥|账号|卡号)\\s*[:：=]\\s*\\S{4,}', 'flags': 'i' },
])

function compilePatterns(extra = []) {
  const compiled = DEFAULT_REDACTIONS.map((p) => ({ name: p.name, re: new RegExp(p.source, p.flags ?? '') }))
  for (const [index, source] of extra.entries()) {
    let re
    try {
      re = new RegExp(source, 'i')
    } catch (cause) {
      throw pluginError(`dsh-experts: wikiRedactPatterns[${index}] is not a valid regex: ${source}`, 'INVALID_CONFIG', { cause })
    }
    compiled.push({ name: `custom-${index + 1}`, re })
  }
  return compiled
}

/**
 * Validate summary text against the redaction set.
 * @returns `{ allowed, violations: string[] }` — violation NAMES only, never matches.
 */
export function redactCheck(text, patterns) {
  const violations = []
  for (const { name, re } of patterns) {
    if (re.test(text)) violations.push(name)
  }
  return { allowed: violations.length === 0, violations }
}

/* ----------------------------- rendering ----------------------------- */

const WIKI_HEADER = [
  '# 个人 LLM Wiki · 专家交互记录',
  '',
  '> 由 dsh-experts（M3）自动生成：每次专家派遣回合结束后追加。材料只记引用，不含敏感原文。',
  '',
].join('\n')

/**
 * Archive labels for one settled turn, used twice: as `mnemon --tags` values (so the reuse
 * side can filter by 档别 instead of eyeballing the signature line) and as the 「归档」 line
 * inside the entry body (tags are invisible in a `search` excerpt, and the file sink has no
 * tags at all).
 * - `origin` = which 档 produced it: the single-expert body (`single-expert`) or the team
 *   card / dispatched team (`team`). 2026-12-29 拍板：团队纪要与单专家纪要必须在库里可筛，
 *   否则复用侧会把单专家的个人判断当成部门口径。
 * - `trigger` = who caused the round: a user load signal (`user`) or the entry session
 *   dispatching experts on its own (`model`) — a self-run round has no user question and no
 *   @ materials, so it must never read like a business asset.
 */
export function archiveLabels(facts = {}) {
  const origin = facts.soloSigned === true ? 'single-expert' : 'team'
  const trigger = facts.userLoad === true ? 'user' : 'model'
  const tags = ['dsh-experts:wiki', `origin:${origin}`, `trigger:${trigger}`]
  // Team ids are kebab slugs (manifest.name, src/compose.js:683). Anything else (an
  // `any-subagent` label in Chinese, an empty value) gets no team tag — a fake slug is
  // worse than a missing one.
  // A model-triggered round carries no load marker, so `teamFromLoad` is empty there;
  // the dispatch label (`<team> lead` / `<team> expert:<id>`, expertCallIn) still names
  // the team, and the section header already prints it — the tag must not be the only
  // place that loses it. Only the strict `<kebab> 团队` shape counts, so an
  // `any-subagent` label (arbitrary description text) never becomes a fake slug.
  const fromLoad = String(facts.teamFromLoad ?? '').trim()
  const labelled = TEAM_LABEL_SLUG.exec(String(facts.teamLabel ?? '').trim())
  const team = TEAM_ID.test(fromLoad) ? fromLoad : (labelled === null ? '' : labelled[1])
  if (TEAM_ID.test(team)) tags.push(`team:${team}`)
  return { origin, trigger, tags }
}

/**
 * Render one wiki section. `facts` are already-materialized strings/arrays;
 * the summary text (LLM output) arrives via `summary`.
 *
 * Shape (2026-12-30 拍板): the summary's own four sections (`### 结论 / 依据 / 风险 /
 * 待办`— or `建议` for the single-expert 档) are the digest body, appended straight
 * after `### 材料`. There is deliberately **no** `### 结论/建议` wrapper: it was always
 * empty (the model titles its own sections), and sitting at the same level as those
 * four headings it read as a false sibling in the knowledge base. Which 档 an entry
 * belongs to is already on the `- 归档：…（触发：…）` line above, so nothing is lost.
 * `todos` used to render an extra `### 待办` block, but nothing in src/ ever wrote
 * `rec.todos` — dead branch, removed along with the appender field.
 */
export function renderWikiSection(entry) {
  const lines = [
    `## ${entry.time} · ${entry.teamLabel || '专家团队'} · turn ${entry.turn}`,
    '',
    `- 会话：\`${entry.sessionId}\``,
    `- 归档：${entry.origin === 'single-expert' ? '单专家直出' : '专家团'}（触发：${entry.trigger === 'model' ? '入口自派，非用户装载' : '用户装载'}）`,
  ]
  if (entry.trigger === 'model') {
    lines.push('- 注：本轮为**入口自派专家轮**，没有用户提问与 @ 材料，条目只作过程留痕，**不当业务资产复用**。')
  }
  lines.push('', '### 问题', '', entry.question || '_未捕获_', '', '### 材料', '')
  if (entry.materials.length === 0) {
    lines.push(entry.trigger === 'model' ? '_本轮无材料引用（自派轮只有对话内容）。_' : '_本轮无材料引用（对话内容）。_')
  } else for (const m of entry.materials) lines.push(`- ${m}`)
  lines.push('', entry.summary.trim(), '')
  return lines.join('\n')
}

/**
 * Extract the material file references (paths only) from a turn's user
 * messages: harness mention/file blocks plus any `@/abs-or-rel/path.ext` style
 * references in the prompt text. Content is never copied.
 */
export function extractMaterials(messages) {
  const found = new Set()
  for (const message of messages) {
    for (const block of message.content ?? []) {
      if (block.type === 'file' || block.type === 'image') {
        const ref = block.path ?? block.url ?? block.name
        if (typeof ref === 'string' && ref !== '') found.add(`附件引用：${ref}`)
      }
      if (block.type !== 'text') continue
      for (const match of block.text.matchAll(/(?:^|[\s(（])@([/~][^\s)），,，;；]{3,}|[^\s@()（）]{1,60}?\.(?:md|txt|docx?|xlsx?|pptx?|pdf|json|csv|png|jpe?g))/gi)) {
        found.add(`材料引用：${match[1]}`)
      }
    }
  }
  return [...found].slice(0, 20)
}

/* ---------------------------- wiki writer ---------------------------- */

/** Resolve `wikiPath`: absolute or ~-prefixed; empty => <dshHome>/experts/wiki.md. */
export function resolveWikiPath(wikiPath, dshHome) {
  const raw = wikiPath.trim()
  if (raw === '') return join(dshHome, 'experts', 'wiki.md')
  if (raw === '~') return join(homedir(), 'wiki.md')
  if (raw.startsWith('~/')) return join(homedir(), raw.slice(2))
  if (raw === '.' || raw === '..' || raw.startsWith('./') || raw.startsWith('../')) return join(dshHome, 'experts', raw)
  if (/^([A-Za-z]:[\\/]|\/)/.test(raw)) return raw // absolute (posix or windows drive)
  return join(dshHome, 'experts', raw) // bare relative: anchor under the dsh home
}

/**
 * Create the serialized appender for one wiki file. Node fs has no lock primitive;
 * a single process serializes through a promise chain. Cross-process contention
 * (two dsh sessions writing) can still interleave appends — documented v1 limitation
 * (wiki path is per-user by default, one interactive session per user profile).
 */
export function createWikiAppender(path) {
  let queue = Promise.resolve()
  let headerEnsured = false
  function task(fn) {
    const run = queue.then(fn, fn)
    queue = run.catch(() => undefined)
    return run
  }
  return {
    get queue() {
      return queue
    },
    append(section) {
      return task(async () => {
        await mkdir(dirname(path), { recursive: true })
        if (!headerEnsured) {
          const { readFile, stat } = await import('node:fs/promises')
          let exists = true
          try {
            const info = await stat(path)
            exists = info.size > 0
          } catch {
            exists = false
          }
          if (!exists) await writeFile(path, WIKI_HEADER, 'utf8')
          headerEnsured = true
        }
        await appendFile(path, '\n' + section, 'utf8')
      })
    },
  }
}

/* --------------------------- llm small call -------------------------- */

/**
 * Minimal stream-to-text reader: collects the final text block, errors on abort/failure.
 * `block-end` 的 `block.text` 只在非空时作准：若收尾帧带空 block，按原样赋值会把已经
 * 收到的 text-delta 抹成空文本（真机 2026-12-29 的剥参重发轮即拿到「completed 但无正文」）。
 */
/**
 * Same read, but also reports the terminal `finish` reason kind. A blank summary needs
 * a cause, not just a complaint: `max-tokens` (dsh-agent-loop/lib/index.js:988 returns
 * `{ kind: "max-tokens" }` when the step hit the token cap) means raise `wikiMaxTokens`
 * or shrink the material, while `completed` means the model genuinely returned nothing.
 * Reason kinds are read, never guessed: error text and records carry whatever the host sent.
 */
export async function readStreamDetail(stream) {
  let text = ''
  let finished = false
  let reasonKind = ''
  for await (const chunk of stream) {
    if (chunk.type === 'text-delta') text += chunk.text
    else if (chunk.type === 'block-end' && chunk.block?.type === 'text'
      && typeof chunk.block.text === 'string' && chunk.block.text.trim() !== '') text = chunk.block.text
    else if (chunk.type === 'finish') {
      finished = true
      const kind = reasonKind = String(chunk.reason?.kind ?? '')
      if (kind === 'error' || kind === 'aborted') {
        const failure = chunk.reason.failure ?? {}
        throw pluginError(`wiki: summary stream ended with ${kind}: ${failure.message ?? failure.code ?? 'unknown'}`, 'WIKI_FAILED')
      }
    }
  }
  if (!finished) throw pluginError('wiki: summary stream produced no terminal finish', 'WIKI_FAILED')
  return { text: text.trim(), reasonKind }
}

/** Minimal stream-to-text reader kept as the public shape for callers that ignore the reason. */
export async function readStreamText(stream) {
  return (await readStreamDetail(stream)).text
}

/**
 * Some gateways reject sampling parameters by name (2026-12-29 内网实测：`njcb/auto` 回
 * `400: {"message":"auto does not support parameter(s): temperature; please remove them
 * from your request"}`). M3 has exactly one call site, so one unsupported parameter used
 * to mean zero wiki writes for the whole deployment — and the failed record could not say
 * why. Parse conservatively: only the `does not support parameter(s): <list>` shape, and
 * only keys this plugin actually sent. Anything else returns [] — we never re-issue a
 * request on an unrelated error, and we never guess at upstream wording.
 */
const UNSUPPORTED_RE = /(?:does not support parameter\(s\)|does not support parameters?|不支持参数)\s*[:：]\s*([^;；。\n)）]+)/i
/** Wire names map to the option keys this plugin sends; nothing else is ever dropped. */
const UNSUPPORTED_ALIASES = {
  temperature: 'temperature',
  top_p: 'topP',
  max_tokens: 'maxTokens',
  seed: 'seed',
}

/** @returns {string[]} option keys the upstream says it cannot accept (empty = no retry) */
export function unsupportedParamKeys(message, options) {
  const hit = UNSUPPORTED_RE.exec(String(message ?? ''))
  if (hit === null || options === null || typeof options !== 'object') return []
  const keys = []
  for (const raw of hit[1].split(/[,，/、\s]+/)) {
    const key = UNSUPPORTED_ALIASES[raw.trim().toLowerCase()]
    if (key !== undefined && options[key] !== undefined && !keys.includes(key)) keys.push(key)
  }
  return keys
}

/**
 * Build the summary request options. `provider`/`model` come from the caller's
 * selection; the prompt hard-prohibits sensitive原文 (layer 1 of redaction).
 */
/**
 * One-shot output-budget escalation (2026-12-30 真机 seq7044).
 *
 * A thinking model bills reasoning on the output side, so a small `wikiMaxTokens` can be
 * consumed entirely by reasoning and end the stream with `max-tokens` and **zero text**.
 * Deployment profiles pin that number (this box: `cordis.patch.yml:208` → 600) and the key
 * is not volatile, so a code-default change cannot fix a running host. Rather than fail
 * such a round forever, retry once with a larger budget — but only in the one terminal
 * shape that proves truncation (no text AND a max-tokens reason). A `completed`/`stop`
 * round with no text means the model chose not to write: raising the cap there only burns
 * tokens, so it stays a loud failure.
 * @returns {number} 0 = do not escalate, otherwise the maxTokens to retry with
 */
export const SUMMARY_TOKEN_ESCALATION_TARGET = 2000
export const SUMMARY_TOKEN_ESCALATION_CAP = 4000
export function maxTokenEscalation(maxTokens, reasonKind, text) {
  if (text !== '') return 0
  const truncated = reasonKind === 'max-tokens' || reasonKind === 'length'
  if (!truncated) return 0
  if (typeof maxTokens !== 'number' || maxTokens >= SUMMARY_TOKEN_ESCALATION_CAP) return 0
  return Math.min(SUMMARY_TOKEN_ESCALATION_CAP, Math.max(SUMMARY_TOKEN_ESCALATION_TARGET, maxTokens * 3))
}

/** How to print the budget in an error: `600`, `600→2000`, or `unset`. */
export function describeTokenCap(escalatedFrom, maxTokens) {
  if (maxTokens === undefined) return 'unset'
  return escalatedFrom === 0 ? String(maxTokens) : `${escalatedFrom}→${maxTokens}`
}

export function buildSummaryOptions({ provider, model, maxTokens, sessionId, signal, facts }) {
  const solo = facts.soloSigned === true
  const closing = solo ? '建议' : '待办'
  const system = [
    solo
      ? `你是记录员。本轮是单专家直出（${facts.soloTitle}，无派遣、无团内汇总），基于给定材料输出一节 Markdown 总结，供个人知识库复用。`
      : '你是会议记录员。基于给定的一轮专家交互材料，输出一节 Markdown 总结，供个人知识库复用。',
    '严格遵守：',
    '1. 禁止出现任何客户姓名、账号、证件号、卡号、手机号、密钥等敏感信息原文；需要提及时写脱敏统计（如"客户A"、"证件号已脱敏"）。',
    '2. 材料只写引用与要点，不拷贝长段原文。',
    `3. 输出恰好四个小节，标题固定为：### 结论 / ### 依据 / ### 风险 / ### ${closing}；每节 1-4 条要点，总字数不超过 300 字。`,
    '4. 没有内容的节写"无"。只输出这四节，不要寒暄。',
  ].join('\n')
  const user = [
    '【用户问题】', facts.question || '（未捕获）',
    '', '【材料引用】', facts.materials.length > 0 ? facts.materials.join('\n') : '（无）',
    '', '【专家最终回复】', facts.finalText || '（未捕获）',
  ].join('\n')
  return {
    provider,
    model,
    system,
    messages: [{ role: 'user', content: [{ type: 'text', text: user }] }],
    maxTokens,
    temperature: 0.2,
    sessionId,
    purpose: 'dsh-experts-wiki',
    signal,
  }
}

/* ---------------------------- turn tracker --------------------------- */

const SETTLED_LIMIT = 256
export const LEAD_LABEL = /^([a-z0-9]+(?:-[a-z0-9]+)*)\s+(?:lead|expert:\S+)$/
/** Composed team skills carry this name prefix (src/compose.js: `experts-<team>`). */
export const TEAM_SKILL_PREFIX = 'experts-'
/** A kebab team id — the only shape allowed to become a `team:<id>` tag. */
export const TEAM_ID = /^[a-z0-9][a-z0-9-]{1,62}$/
/**
 * The label `expertCallIn` builds for a dispatch: `<team> 团队` (LEAD_LABEL match[1]
 * plus the fixed suffix). Used by archiveLabels as the team fallback for model-triggered
 * rounds, which carry no load marker. The strict shape keeps an `any-subagent` label
 * (arbitrary description text) from becoming a fake slug.
 */
export const TEAM_LABEL_SLUG = /^([a-z0-9][a-z0-9-]{1,62})\s*团队$/
/**
 * Lenient fallback for the dispatch-tag protocol (2026-12-23): the display layer names
 * teams in Chinese (2026-12-18 拍板), so a model sometimes tags `description` with the
 * Chinese team label instead of the kebab id the template prints. The protocol suffix
 * stays ASCII, the prefix must be whitespace-free (so generic wording like "the team
 * lead" cannot match), and an optional bracketed tail is tolerated. `collector` is
 * deliberately NOT in this set: tests/guard.test.js pins that a collector dispatch must
 * not give M3 a summary of a collection run (seams §18).
 */
export const LEAD_LABEL_LENIENT = /^(\S{2,60})\s+(?:lead|expert:\S+)(?:\s*[（(][^\n）)]{0,60}[）)])?$/
/**
 * Team-skill load markers that reach the model prompt as text. Both are formats this
 * plugin owns, so matching them needs no new harness seam: `renderMentionedSkill`
 * (src/mention.js) wraps an injected body in `<skill_content name="experts-…">`, and a
 * composed body opens with the `# 专家团：<team>` header (src/compose.js). A slash load
 * additionally arrives as a `user/message` whose `source.kind` is `skill-invocation`
 * (dsh-tool-skill/src/index.ts:235, seam ledger).
 */
const TEAM_LOAD_MARKERS = [
  /<skill_content\s+name="([^"]+)">/,
  // m flag: the composed body starts with `# 专家团：<team>`, but a mention injection can
  // arrive glued after the user's own text block, so the header is not always at index 0.
  /^#[^\S\n]*专家团[^\S\n]*：[^\S\n]*([^\s#]+)/m,
]

/**
 * Team id when a text blob inlines one of our bodies, else undefined.
 *
 * 2026-12-26 (三档边界): the flow now loads internal parts by name
 * (`coordinator-…`, `specialist-…`, `collector-…`). Those names do NOT encode a team
 * the way `experts-<team>` does, so slicing them would archive an entry under a
 * nonexistent team like "njcb-digital-banking-director". An internal body that wants
 * attribution carries the `# 专家团：<team>` header instead (the 总经理件 and the
 * 单专家件 do; a 人设件 deliberately does not, so a specialist's own sub-session is
 * not archived as a separate team entry).
 */
/**
 * The single-expert body's tail segment: `# 专家团：<team> · 单专家：<title>`
 * (src/compose.js:846 — that exact sequence is emitted in exactly one place, so it is a
 * safe 档 discriminator). Only checked on a line that already matched the team header,
 * so a stray middle dot in ordinary prose cannot fake a solo entry.
 */
const SOLO_LOAD_MARKER = /·[^\S\n]*单专家[^\S\n]*：[^\S\n]*([^\n]+)$/

/**
 * Classify a load signal: which team it belongs to, and whether it was the
 * single-expert body rather than the team card.
 * @returns {{ team: string, solo: string } | undefined} undefined = no load signal
 */
export function loadMarkerDetails(text) {
  if (typeof text !== 'string' || text === '') return undefined
  const skillHit = TEAM_LOAD_MARKERS[0].exec(text)
  const skillTeam = skillHit !== null && skillHit[1].startsWith(TEAM_SKILL_PREFIX)
    ? skillHit[1].slice(TEAM_SKILL_PREFIX.length)
    : undefined
  const headerHit = TEAM_LOAD_MARKERS[1].exec(text)
  if (headerHit === null) {
    return skillTeam === undefined ? undefined : { team: skillTeam, solo: '' }
  }
  const lineEnd = text.indexOf('\n', headerHit.index)
  const line = lineEnd === -1 ? text.slice(headerHit.index) : text.slice(headerHit.index, lineEnd)
  const solo = SOLO_LOAD_MARKER.exec(line)
  // The skill-name marker wins for the team (it is the load's own identity), but it must
  // NOT short-circuit the 档 discrimination: a real `@单专家` mention inlines the body under
  // the TEAM's skill name (src/index.js:122 — the single-expert body is served as
  // `experts-<team>`), so BOTH markers are present and only the header line tells them
  // apart. Production payloads session-23b55184 / b364f333 / e49f02cf (seq 13) proved it.
  return { team: skillTeam ?? headerHit[1], solo: solo === null ? '' : solo[1].trim() }
}

/** Team id carried by a load marker (undefined when the text has none). */
export function teamFromLoadMarkers(text) {
  const details = loadMarkerDetails(text)
  return details === undefined ? undefined : details.team
}

function turnKey(sessionId, turn) {
  return `${sessionId}:${turn}`
}

/**
 * Create the `session/event` listener state machine.
 *
 * @param services - `{ resolved, dshHome, llm: {stream}, logger, model,
 *   now?, signalFactory?, spawn?, resolveBin? }`; `model()` must return `{provider, model}`
 *   or undefined; `spawn` overrides the mnemon CLI spawner and `resolveBin` the CLI
 *   lookup (both for tests); returns `{ onEvent, settledCount }`.
 */
export function createWikiTracker(services) {
  const { resolved, llm, logger } = services
  const record = createRecordChannel(services, logger, 'wiki')
  const dshHome = services.dshHome ?? join(process.env.DSH_HOME?.trim() || join(homedir(), '.dsh'), '')
  const now = services.now ?? (() => new Date())
  const patterns = compilePatterns(resolved.wikiRedactPatterns)
  const path = resolveWikiPath(resolved.wikiPath, dshHome)
  const appender = resolved.wikiSink === 'mnemon'
    ? createMnemonAppender({
        bin: resolved.wikiMemoryBin,
        store: resolved.wikiMemoryStore,
        dataDir: resolved.wikiMemoryDataDir,
        timeoutMs: resolved.wikiTimeoutMs,
        spawnImpl: services.spawn,
        resolveBinImpl: services.resolveBin,
      })
    : createWikiAppender(path)
  const settled = new Set() // (sessionId, turn) idempotency keys
  let warnedNoModel = false
  const touched = new Set() // sessions whose turns loaded a team skill or tagged an expert
  const counts = {} // wiki-record outcome -> count (panel ops hint)
  let lastOutcome = ''
  let lastOutcomeAt = 0
  // 最近一次 written 的总结正文字符数（-1 = 尚无成功写入）。面板据此把「已写入」
  // 显示成「已写入（N 字）」——2026-12-29 真机那条 163 字节空壳纪要在面板上
  // 显示为「成功」，正文字数是把这类失败暴露出来的最短路径。
  let lastChars = -1

  const state = new Map() // sessionId -> current turn record
  // sessionId -> {provider, model, source}. `source` is 'selection' (the durable
  // `model/selection` the host appends only when the choice *changes*,
  // dsh-agent/lib/index.js:200) or 'context' (the model actually serving this
  // session's requests, `request/context`, dsh-agent-loop/lib/index.js:1099-1106).
  // A root session that never switched models carries no model/selection at all
  // (本机 57 个根会话普查：0 命中，54/57 有 request/context，2026-12-28), so
  // `wikiModel: 'follow'` must latch from request/context or it can never resolve.
  const liveModel = new Map()

  /** Latch a session's live model. A durable selection is never downgraded to context. */
  function latchModel(sessionId, data, source) {
    if (typeof data?.provider !== 'string' || data.provider === '') return false
    if (typeof data?.model !== 'string' || data.model === '') return false
    const previous = liveModel.get(sessionId)
    if (previous !== undefined && previous.source === 'selection' && source !== 'selection') return false
    liveModel.set(sessionId, { provider: data.provider, model: data.model, source })
    return true
  }

  function settleSize() {
    return settled.size
  }
  function rememberSettled(key) {
    if (settled.size >= SETTLED_LIMIT) settled.delete(settled.values().next().value)
    settled.add(key)
  }

  function recordWikiEvent(session, outcome, facts = {}) {
    counts[outcome] = (counts[outcome] ?? 0) + 1
    lastOutcome = outcome
    lastOutcomeAt = facts.time ?? now().getTime?.() ?? Date.now()
    if (typeof facts.chars === 'number') lastChars = facts.chars
    // S17: must go through the ignorable plugin-record channel — a raw
    // session.append of an unknown type permanently breaks history loading.
    record(session, `${RECORD_NAMESPACE}wiki`, { outcome, ...facts, time: now().getTime?.() ?? Date.now() })
  }

  function markTouched(sessionId) {
    if (touched.has(sessionId)) return
    if (touched.size >= SETTLED_LIMIT) touched.delete(touched.values().next().value)
    touched.add(sessionId)
  }

  function expertCallIn(data) {
    for (const block of data.message?.content ?? []) {
      if (block.type !== 'tool-call') continue
      let args
      try {
        args = JSON.parse(block.arguments ?? '{}')
      } catch {
        continue
      }
      // The model-side skill loader (dsh-tool-skill, name `skill`): loading a team
      // skill IS the expert interaction the user asked about, independent of whether
      // the model then walked the whole workflow.
      if (block.name === 'skill') {
        const skillName = String(args?.name ?? '')
        if (skillName.startsWith(TEAM_SKILL_PREFIX)) {
          return { skill: skillName, team: skillName.slice(TEAM_SKILL_PREFIX.length) }
        }
        continue
      }
      if (block.name !== 'subagent') continue
      const description = String(args?.description ?? '')
      if (resolved.wikiTriggerScope === 'any-subagent') return { label: description || 'subagent' }
      const match = LEAD_LABEL.exec(description) ?? LEAD_LABEL_LENIENT.exec(description)
      if (match !== null) return { label: `${match[1]} 团队`, description }
    }
    return undefined
  }

  async function runSummary(session, rec) {
    const sessionIdKey = String(session?.header?.id ?? '')
    const selection = resolved.wikiModel !== '' && resolved.wikiModel !== 'follow'
      ? splitModel(resolved.wikiModel, liveModel.get(sessionIdKey)?.provider)
      : liveModel.get(sessionIdKey) ?? services.model?.()
    const provider = selection?.provider
    const model = selection?.model
    if (provider === undefined || model === undefined) {
      if (!warnedNoModel) {
        warnedNoModel = true
        logger?.warn?.('dsh-experts: wiki summary skipped (no model selection available yet; configure wikiModel as "provider/model" to pin one)')
      }
      recordWikiEvent(session, 'skipped-no-model', { turn: rec.turn })
      return
    }
    const key = turnKey(session.header.id, rec.turn)
    // 阶段标记：failed 记录要能一眼看出挂在哪一段（宪法红线 2：报错一次定位到字段）。
    let stage = 'summary'
    let droppedParams = []
    // 预算有没有抬过、最后一次请求用的哪个预算——catch 里也要读得到，所以声明在 try 外。
    let escalatedFrom = 0
    let capInUse
    try {
      const signal = services.signalFactory?.(resolved.wikiTimeoutMs) ?? AbortSignal.timeout(resolved.wikiTimeoutMs)
      const options = buildSummaryOptions({
        provider,
        model,
        maxTokens: resolved.wikiMaxTokens,
        sessionId: session.header.id,
        signal,
        facts: rec,
      })
      let summary
      let reasonKind = ''
      let effective = options
      capInUse = options.maxTokens
      try {
        const detail = await readStreamDetail(llm.stream(options))
        summary = detail.text
        reasonKind = detail.reasonKind
      } catch (callError) {
        // 一次「参数不被接受」的重试，用新信号（首个 signal 可能已接近超时）。
        const drop = unsupportedParamKeys(callError?.message, options)
        if (drop.length === 0) throw callError
        droppedParams = drop
        logger?.warn?.(`dsh-experts: wiki retrying turn ${key} without unsupported parameter(s): ${drop.join(', ')}`)
        const retry = { ...options, signal: services.signalFactory?.(resolved.wikiTimeoutMs) ?? AbortSignal.timeout(resolved.wikiTimeoutMs) }
        for (const param of drop) delete retry[param]
        const detail = await readStreamDetail(llm.stream(retry))
        summary = detail.text
        reasonKind = detail.reasonKind
        effective = retry
        capInUse = retry.maxTokens
      }
      // 截停且零正文：预算抬一次再试（见 maxTokenEscalation 的判据），抬过什么都要留在记录里。
      const bump = maxTokenEscalation(effective.maxTokens, reasonKind, String(summary ?? '').trim())
      if (bump !== 0) {
        escalatedFrom = effective.maxTokens
        logger?.warn?.(`dsh-experts: wiki turn ${key} truncated at maxTokens=${escalatedFrom} with no text, retrying once at ${bump}`)
        const retry = {
          ...effective,
          maxTokens: bump,
          signal: services.signalFactory?.(resolved.wikiTimeoutMs) ?? AbortSignal.timeout(resolved.wikiTimeoutMs),
        }
        const detail = await readStreamDetail(llm.stream(retry))
        summary = detail.text
        reasonKind = detail.reasonKind
        effective = retry
        capInUse = retry.maxTokens
      }
      if (String(summary).trim() === '') {
        // 空正文不是「写成」：落一条空壳纪要会把失败伪装成成功（红线 2），所以按 failed 记账、不写入。
        // 带上收尾 reason 与预算：max-tokens＝预算截停（这里已经抬过一次），completed＝模型真的没吐正文。
        throw pluginError(
          `wiki: summary stream ended with no text (provider=${provider}, model=${model}, finish=${reasonKind || 'unknown'}, maxTokens=${describeTokenCap(escalatedFrom, effective.maxTokens)}, dropped=${droppedParams.length === 0 ? 'none' : droppedParams.join(',')})`,
          'WIKI_EMPTY_SUMMARY',
          { provider, model },
        )
      }
      const check = redactCheck(summary, patterns)
      if (!check.allowed) {
        logger?.warn?.(`dsh-experts: wiki write REJECTED for turn ${key} by redaction rules: ${check.violations.join(', ')}`)
        recordWikiEvent(session, 'rejected-redaction', { turn: rec.turn, violations: check.violations })
        rememberSettled(key) // a rejected summary is still a settled attempt; retried only next turn
        return
      }
      const time = formatLocalTimestamp(now())
      const labels = archiveLabels(rec)
      const section = renderWikiSection({
        time,
        sessionId: String(session.header.id),
        turn: rec.turn,
        teamLabel: rec.teamLabel,
        origin: labels.origin,
        trigger: labels.trigger,
        question: clip(rec.question, 400),
        materials: rec.materials,
        summary,
      })
      stage = 'write'
      const receipt = await appender.append(section, { tags: labels.tags })
      rememberSettled(key)
      if (receipt !== undefined) {
        // mnemon sink: the CLI receipt is the durable record. memoryId must name an
        // insight that exists (a `skipped` receipt's raw id is a phantom), and a
        // chunked write also reports how many entries one turn produced.
        recordWikiEvent(session, 'written', {
          turn: rec.turn,
          origin: labels.origin,
          trigger: labels.trigger,
          memoryAction: receipt.action,
          memoryId: receiptInsightId(receipt),
          ...(receipt.chunks === undefined ? {} : { memoryChunks: receipt.chunks }),
          chars: summary.length,
          ...(droppedParams.length === 0 ? {} : { droppedParams }),
          ...(escalatedFrom === 0 ? {} : { maxTokensEscalated: `${escalatedFrom}→${effective.maxTokens}` }),
        })
      } else {
        recordWikiEvent(session, 'written', {
          turn: rec.turn,
          origin: labels.origin,
          trigger: labels.trigger,
          bytes: section.length,
          chars: summary.length,
          ...(droppedParams.length === 0 ? {} : { droppedParams }),
          ...(escalatedFrom === 0 ? {} : { maxTokensEscalated: `${escalatedFrom}→${effective.maxTokens}` }),
        })
      }
    } catch (error) {
      logger?.warn?.(`dsh-experts: wiki summary failed for turn ${key} (main turn unaffected): ${String(error)}`)
      // 上游错误文本可能回显请求内容，故与纪要同样过脱敏：命中即只留码，不留文。
      const message = String(error?.message ?? error)
      const safe = redactCheck(message, patterns).allowed ? clip(message, 240) : '（错误文本含敏感原文，已省略）'
      recordWikiEvent(session, 'failed', {
        turn: rec.turn,
        stage,
        code: typeof error?.code === 'string' ? error.code : 'UNKNOWN',
        error: safe,
        provider,
        model,
        ...(droppedParams.length === 0 ? {} : { droppedParams }),
        ...(escalatedFrom === 0 ? {} : { maxTokensEscalated: `${escalatedFrom}→${capInUse}` }),
      })
    }
  }

  function onEvent(session, event) {
    try {
      const header = session?.header
      if (header === undefined) return
      if (header.origin === 'subagent' || header.parentSession !== undefined) return // main sessions only
      const sessionId = header.id
      const data = event?.data ?? {}
      if (event.type === 'model/selection') {
        if (latchModel(sessionId, data, 'selection')) {
          services.lastModel = liveModel.get(sessionId)
        }
        return
      }
      if (event.type === 'request/context') {
        // Same field names as model/selection; only main sessions reach this line
        // (the subagent gate above), so the child's request context never masquerades
        // as the entry session's model. Latched, never a gate: a missing value simply
        // falls through to services.model() and then to the skipped-no-model record.
        latchModel(sessionId, data, 'context')
        return
      }
      if (event.type === 'turn/start') {
        state.set(sessionId, { turn: data.turn, question: '', materials: [], teamLabel: '', teamFromLoad: '', soloTitle: '', soloSigned: false, userLoad: false, lastText: '', skillLoaded: false })
        return
      }
      // 中途重载会把本轮的 turn/start 吃掉：改配置、装/卸 bundle 都会重解析组合并重建本
      // tracker（2026-12-30 实机：10:12 升 dsh-mnemon，10:13 派遣 `njcb-digital-banking lead`，
      // turn 30 于 10:15 reason=completed 收工，日志里却零记录——旧行为在此处 `rec === undefined`
      // 时一路 return，整轮纪要静默消失，运维分不清「没写」和「没试」，违红线 2）。
      // 补救：带 turn 的信号事件里只有 assistant/message 一定晚于本 turn/start（真机日志实测
      // turn/start 恒为首帧；user/message 根本不带 data.turn），拿它 best-effort 重建记录。
      // 重建前那半轮的问题与材料取不回来（正文如实写「未捕获」），但闸门与写入语义不变——
      // 没有派遣/装载信号的轮次照样静默，不会多出一条记录。
      const seen = state.get(sessionId)
      if (seen === undefined && typeof data.turn === 'number' && event.type === 'assistant/message') {
        state.set(sessionId, {
          turn: data.turn, question: '', materials: [], teamLabel: '', teamFromLoad: '', soloTitle: '',
          soloSigned: false, userLoad: false, lastText: '', skillLoaded: false, rebuilt: true,
        })
      }
      const rec = state.get(sessionId)
      if (rec === undefined || rec.turn !== data.turn && event.type !== 'turn/end' && event.type !== 'user/message') {
        // stale or missing record: only surface events below may still belong to an open turn
      }
      if (event.type === 'user/message') {
        const current = state.get(sessionId) ?? (rec ?? undefined)
        if (current === undefined) return
        const sourceKind = data.source?.kind
        const blocks = (data.content ?? []).filter((b) => b.type === 'text').map((b) => b.text)
        if (sourceKind === 'user') {
          const text = blocks.join('\n').trim()
          if (text !== '') current.question = current.question === '' ? text : `${current.question}\n${text}`
          current.materials = extractMaterials([data])
        }
        // Skill loads arrive as user-role messages, never as `user` source: a slash load
        // as `skill-invocation` (dsh-tool-skill/src/index.ts:235-236), a `@team` mention
        // as our own `agent-inject` injection carrying the inlined body.
        const invoked = sourceKind === 'skill-invocation' ? String(data.source?.name ?? '') : ''
        const details = invoked.startsWith(TEAM_SKILL_PREFIX)
          ? { team: invoked.slice(TEAM_SKILL_PREFIX.length), solo: '' }
          : loadMarkerDetails(blocks.join('\n'))
        if (details !== undefined) {
          current.skillLoaded = true
          // 用户侧装载（斜杠 / @ mention）才算 `trigger:user`；模型侧的 `skill` 工具装载只置
          // skillLoaded，不置 userLoad——那一轮是入口自派，条目得明标「不当业务资产复用」。
          current.userLoad = true
          // 装载信号只记 teamFromLoad/skillLoaded/soloTitle，不占 teamLabel——teamLabel 非空即代表
          // 「有带标签的派遣」，是 expert-label 严格档的判据，不能被装载信号污染。
          if (current.teamFromLoad === '') current.teamFromLoad = details.team
          if (current.soloTitle === '' && details.solo !== '') current.soloTitle = details.solo
          markTouched(sessionId)
        }
        return
      }
      if (event.type === 'assistant/message') {
        if (data.turn !== rec?.turn) return
        const hit = expertCallIn(data)
        if (hit !== undefined) {
          if (hit.skill !== undefined) {
            rec.skillLoaded = true
            if (rec.teamFromLoad === '') rec.teamFromLoad = hit.team
          } else if (rec.teamLabel === '') {
            rec.teamLabel = hit.label
          }
          markTouched(sessionId)
        }
        const text = (data.message?.content ?? []).filter((b) => b.type === 'text').map((b) => b.text).join('\n').trim()
        if (text !== '') rec.lastText = text
        return
      }
      if (event.type === 'turn/end') {
        if (rec === undefined) return
        state.delete(sessionId)
        const key = turnKey(sessionId, rec.turn)
        if (settled.has(key)) return // idempotency: never double-write one turn
        const scope = resolved.wikiTriggerScope
        // 装载触发的两档语义（2026-12-28 拍板）：skill-load 只认团卡（「这一轮查过团卡」），
        // expert-load 连单专家件装载也认——@单专家因此留痕，不必为它另造派遣标签协议。
        const loadTriggered = rec.skillLoaded === true
          && (scope === 'expert-load' || (scope === 'skill-load' && rec.soloTitle === ''))
        const expertTurn = rec.teamLabel !== '' || loadTriggered
        if (expertTurn && rec.teamLabel === '' && rec.teamFromLoad !== '') {
          // 触发即需署名：团卡条目指向团队，单专家条目落到该专家（标题取自装配正文头，src/compose.js:846）
          rec.teamLabel = rec.soloTitle === ''
            ? `${rec.teamFromLoad} 团队`
            : `${rec.teamFromLoad} · 单专家：${rec.soloTitle}`
          rec.soloSigned = rec.soloTitle !== ''
        }
        if (expertTurn) markTouched(sessionId)
        if (data.reason?.kind !== 'completed') {
          // Fail loud, never silent: an expert turn that aborted still gets an outcome
          // record so the operator can tell "no write" from "no attempt".
          if (expertTurn) {
            recordWikiEvent(session, 'skipped-turn-not-completed', {
              turn: rec.turn,
              reason: String(data.reason?.kind ?? 'unknown'),
            })
          }
          return
        }
        if (!expertTurn) {
          // 只记本轮真的见过团队技能的轮次：touched 是会话级的，一旦某轮装载过技能，
          // 之后每个普通轮次都会跟着记一条 skip，运维看到的是一串噪音而不是原因。
          if (rec.skillLoaded === true) {
            recordWikiEvent(session, 'skipped-no-trigger', { turn: rec.turn, skillLoaded: rec.skillLoaded === true })
            logger?.info?.(`dsh-experts: wiki skipped turn ${key} (team skill seen, no expert-dispatch trigger)`)
          }
          return
        }
        rec.finalText = rec.lastText
        void runSummary(session, rec) // fire-and-forget: never blocks or rejects the turn
      }
    } catch (error) {
      logger?.warn?.(`dsh-experts: wiki tracker ignored an event: ${String(error)}`)
    }
  }

  /** Ops-facing summary of what M3 has been doing (panel hint; never a gate). */
  function stats() {
    return {
      scope: resolved.wikiTriggerScope,
      sink: resolved.wikiSink,
      target: resolved.wikiSink === 'mnemon' ? resolved.wikiMemoryStore : path,
      lastOutcome,
      lastOutcomeAt,
      lastChars: lastChars < 0 ? null : lastChars,
      counts: { ...counts },
      sessionsTouched: touched.size,
    }
  }

  return { onEvent, settleSize, stats, appender, path, redactionPatterns: patterns }
}

/** "YYYY-MM-DD HH:mm" in the machine's local timezone (host writes are local). */
export function formatLocalTimestamp(date) {
  if (date === null || date === undefined || typeof date.getTime !== 'function') return String(date)
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`
}

/** Split "provider/model" or bare "model" (bare falls back to the live provider). */
export function splitModel(value, fallbackProvider) {
  const slash = value.indexOf('/')
  if (slash > 0) return { provider: value.slice(0, slash), model: value.slice(slash + 1) }
  return fallbackProvider === undefined ? undefined : { provider: fallbackProvider, model: value }
}

/* ------------------------- wiki reading (archive) -------------------- */

/**
 * Split a wiki file into its preamble and `## ` sections. Sections keep their
 * raw text (headers included) so manual edits round-trip losslessly; the
 * `{time, team, turn}` fields are best-effort parses of the section header
 * produced by renderWikiSection and are undefined for hand-written sections.
 */
export function parseWikiSections(text) {
  const lines = text.split('\n')
  const preamble = []
  const sections = []
  let current
  for (const line of lines) {
    if (/^##(?!#)\s/.test(line)) {
      if (current !== undefined) sections.push(finishSection(current))
      current = { header: line, body: [] }
    } else if (current === undefined) {
      preamble.push(line)
    } else {
      current.body.push(line)
    }
  }
  if (current !== undefined) sections.push(finishSection(current))
  return { preamble: preamble.join('\n').replace(/\n+$/, ''), sections }
}

function finishSection({ header, body }) {
  const raw = [header, ...body].join('\n').replace(/\n+$/, '') + '\n'
  const match = /^##\s*(\d{4}-\d{2}-\d{2})[^(·]*?(?:·\s*([^·]+?)\s*)?(?:·\s*turn\s+(\d+))?\s*$/.exec(header)
  return {
    raw,
    ...(match?.[1] !== undefined ? { time: match[1] } : {}),
    ...(match?.[2] !== undefined ? { team: match[2] } : {}),
    ...(match?.[3] !== undefined ? { turn: Number(match[3]) } : {}),
  }
}

/** Rebuild a wiki document; byte-identical to the input when untouched. */
export function renderWikiSections(preamble, sections) {
  const head = preamble.length === 0 ? '' : `${preamble}\n`
  return `${head}\n${sections.map((s) => s.raw).join('\n')}`
}

function clip(text, max) {
  return text.length <= max ? text : text.slice(0, max) + '……'
}
