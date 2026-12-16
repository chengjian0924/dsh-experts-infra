#!/usr/bin/env node
/**
 * wiki 归档瘦身：把 N 天前的旧条目移出活动文件，追加到同目录的归档文件，
 * 并在活动文件顶部生成一节"历史归档索引"（旧条目 → 一句话摘要）。
 *
 * 活动 wiki.md 由此保持有界：最近条目全文 + 一条历史索引；
 * 更早的完整细节保留在 wiki-archive.md，按需 @ 引用或 grep。
 *
 * Usage:
 *   node scripts/wiki-archive.mjs [--wiki <path>] [--days 180 | --before YYYY-MM-DD]
 *                                 [--archive <path>] [--no-llm] [--dry-run]
 * 默认 --wiki <dshHome>/experts/wiki.md、--days 180。
 * --no-llm 跳过摘要生成（索引只记统计行，零外部调用）。
 * 摘要索引需要 DSH_LLM_MODULE 指向 harness LLM 包入口（@deepseek-ai/dsh-llm 的
 * 构建产物，例如 <harness>/packages/llm/llm/lib/index.js）；未设置时自动退化为统计行。
 * 摘要用 createLLM（默认首个 provider 的默认模型），可 --provider/--model 覆盖。
 */

import { readFile, writeFile, copyFile, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { parseWikiSections, renderWikiSections, resolveWikiPath, redactCheck, readStreamText, formatLocalTimestamp } from '../src/wiki.js'

const DEFAULT_REDACTIONS = (await import('../src/wiki.js')).DEFAULT_REDACTIONS.map((p) => ({ name: p.name, re: new RegExp(p.source, p.flags ?? '') }))
const ARCHIVE_HEADER = '# LLM Wiki 归档 · 历史条目原文\n\n> 由 scripts/wiki-archive.mjs 移入；同一话题以活动 wiki.md 中较新条目为准。\n'

function usage(code = 1) {
  process.stdout.write(
    'Usage: node scripts/wiki-archive.mjs [--wiki <path>] [--days N | --before YYYY-MM-DD]\n' +
      '                                   [--archive <path>] [--provider p] [--model m]\n' +
      '                                   [--no-llm] [--dry-run]\n  摘要索引需 DSH_LLM_MODULE=<harness llm 包入口>，未设置则退化为统计行\n',
  )
  process.exit(code)
}

function parseArgs(argv) {
  const out = { days: 180 }
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (a === '--help' || a === '-h') usage(0)
    const take = (flag) => {
      const v = argv[i + 1]
      if (v === undefined || v.startsWith('--')) {
        process.stderr.write(`ERROR: ${flag} requires a value\n`)
        process.exit(1)
      }
      i += 1
      return v
    }
    if (a === '--wiki') out.wiki = take(a)
    else if (a === '--archive') out.archive = take(a)
    else if (a === '--days') out.days = Number.parseInt(take(a), 10)
    else if (a === '--before') out.before = take(a)
    else if (a === '--provider') out.provider = take(a)
    else if (a === '--model') out.model = take(a)
    else if (a === '--no-llm') out.noLlm = true
    else if (a === '--dry-run') out.dryRun = true
    else {
      process.stderr.write(`ERROR: unknown argument ${a}\n`)
      usage(1)
    }
  }
  if (out.before !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(out.before)) {
    process.stderr.write('ERROR: --before must be YYYY-MM-DD\n')
    process.exit(1)
  }
  if (!Number.isFinite(out.days) || out.days <= 0) {
    process.stderr.write('ERROR: --days must be a positive integer\n')
    process.exit(1)
  }
  return out
}

function dshHome() {
  const env = process.env.DSH_HOME
  return env && env.trim() !== '' ? env.trim() : join(homedir(), '.dsh')
}

function cutoffDate(args) {
  if (args.before !== undefined) return args.before
  const d = new Date(Date.now() - args.days * 24 * 60 * 60 * 1000)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

function gistPrompt(sections) {
  const blocks = sections.map((s, n) => `【第${n + 1}节】\n${s.raw.slice(0, 700)}`).join('\n\n')
  return {
    system: '你是知识库管理员。为给定的每节 wiki 历史条目输出恰好一行索引，格式严格为：\n- YYYY-MM-DD · 团队名：一句话要点（≤40字）\n日期取该条目标题里的日期；禁止出现客户姓名、账号、证件号、卡号等敏感原文；只输出这些行，不要编号、不要寒暄。行数必须等于条目数。',
    user: blocks,
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  const home = dshHome()
  const wikiPath = args.wiki ? resolve(args.wiki) : resolveWikiPath('wiki.md', home)
  const archivePath = args.archive ? resolve(args.archive) : join(dirname(wikiPath), 'wiki-archive.md')

  let text
  try {
    text = await readFile(wikiPath, 'utf8')
  } catch {
    process.stderr.write(`ERROR: wiki 文件不存在：${wikiPath}\n`)
    process.exit(1)
  }
  const { preamble, sections } = parseWikiSections(text)
  const cutoff = cutoffDate(args)
  const movable = []
  const keep = []
  for (const s of sections) {
    if (s.time !== undefined && s.time < cutoff) movable.push(s)
    else keep.push(s)
  }
  process.stdout.write(`wiki=${wikiPath}\n共 ${sections.length} 节；早于 ${cutoff} 的 ${movable.length} 节将归档，保留 ${keep.length} 节。\n`)
  if (movable.length === 0) {
    process.stdout.write('无需归档。\n')
    return
  }

  // 索引摘要（可选 LLM；失败或 --no-llm 时退化为统计行）
  let indexLines = []
  if (!args.noLlm) {
    try {
      // 摘要模型来自 harness 的 LLM 包：需显式指向其入口（本仓库零依赖，不内置路径）。
      // 未设置时直接退化为统计行；用法见 --help。
      const llmModule = process.env.DSH_LLM_MODULE?.trim()
      if (llmModule === '' || llmModule === undefined) throw new Error('未设置 DSH_LLM_MODULE（harness LLM 包入口），无法生成摘要索引')
      const { createLLM } = await import(pathToFileURL(llmModule).href)
      const llm = createLLM({ homeDir: home, env: process.env })
      const providers = llm.getProviders()
      const provider = args.provider ?? providers[0]?.id
      const model = args.model ?? providers.find((p) => p.id === provider)?.model
      if (provider === undefined || model === undefined) throw new Error('无法确定默认 provider/model，请用 --provider/--model 指定或加 --no-llm')
      process.stdout.write(`摘要模型：${provider}/${model}\n`)
      for (let i = 0; i < movable.length; i += 15) {
        const chunk = movable.slice(i, i + 15)
        const { system, user } = gistPrompt(chunk)
        const stream = llm.stream({ provider, model, system, messages: [{ role: 'user', content: [{ type: 'text', text: user }] }], maxTokens: 1200, temperature: 0.1, purpose: 'dsh-experts-wiki-archive' })
        const out = await readStreamText(stream)
        indexLines.push(...out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('- ')))
      }
      const check = redactCheck(indexLines.join('\n'), DEFAULT_REDACTIONS)
      if (!check.allowed) throw new Error(`索引命中脱敏规则（${check.violations.join(', ')}），改用统计行`)
      if (indexLines.length !== movable.length) process.stdout.write(`警告：索引 ${indexLines.length} 行 ≠ 归档 ${movable.length} 节，不齐全的部分将缺失。\n`)
    } catch (error) {
      process.stdout.write(`摘要生成失败（${String(error).slice(0, 160)}），索引退化为统计行。\n`)
      indexLines = []
    }
  }

  const nowStamp = formatLocalTimestamp(new Date())
  const range = `${movable[0].time ?? '?'} ~ ${movable[movable.length - 1].time ?? '?'}`
  const indexSection = [
    `## 历史归档索引（${nowStamp} 由脚本生成）`,
    '',
    `> ${movable.length} 节（${range}）原文已移至 \`${archivePath.split('/').pop()}\`。同一话题以本文件较新条目为准。`,
    '',
    ...(indexLines.length > 0 ? indexLines : ['_（未生成逐条摘要，可按日期在归档文件中检索。）_']),
    '',
  ].join('\n')

  if (args.dryRun) {
    process.stdout.write('\n--- 索引预览 ---\n' + indexSection + '\n--- dry-run 结束，未写入 ---\n')
    return
  }

  // 归档文件：追加原文
  let archiveText = ARCHIVE_HEADER
  try {
    await stat(archivePath)
    archiveText = (await readFile(archivePath, 'utf8')).replace(/\n+$/, '') + '\n\n'
  } catch {
    /* new archive file */
  }
  await writeFile(archivePath, archiveText + movable.map((s) => s.raw.trimEnd()).join('\n\n') + '\n', 'utf8')

  // 活动文件：备份后重写 = preamble + 索引节 + 保留节
  await copyFile(wikiPath, `${wikiPath}.bak-${nowStamp.replace(/[: ]/g, '-')}`)
  await writeFile(wikiPath, renderWikiSections(preamble, [{ raw: indexSection }, ...keep]), 'utf8')
  process.stdout.write(`已归档 ${movable.length} 节 → ${archivePath}\n活动文件 ${keep.length + 1} 节；备份 ${wikiPath}.bak-*\n`)
}

await main()
