#!/usr/bin/env node
/**
 * Compact the M3 expert wiki: fold the oldest `## …` sections into one eye-catch
 * section, keep the most recent sections verbatim, archive everything folded.
 *
 * Why: the wiki is append-only, so the file grows without bound and a full
 * `@wiki.md` reference eventually swamps the context window. This tool is the
 * v1 answer to growth (see README "Wiki 体量控制"): it never deletes — the
 * archive keeps every folded section byte-for-byte.
 *
 * Usage:
 *   node scripts/wiki-compact.mjs [--file <wiki.md>] [--keep <n>]
 *   --file  wiki path (default: $DSH_HOME or ~/.dsh experts wiki.md)
 *   --keep  number of newest sections to preserve verbatim (default: 30)
 */

import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { formatLocalTimestamp, WIKI_EYE_CATCH_SECTION, buildWikiIndex, parseWikiSections } from '../src/wiki.js'

const PACKAGE_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')

function defaultWikiPath() {
  const home = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  return join(home, 'experts', 'wiki.md')
}

function parseArgs(argv) {
  const out = { file: defaultWikiPath(), keep: 30 }
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--help' || arg === '-h') {
      process.stdout.write('Usage: node scripts/wiki-compact.mjs [--file <wiki.md>] [--keep <n>]\n')
      process.exit(0)
    } else if (arg === '--file') out.file = argv[++i] ?? usage()
    else if (arg === '--keep') out.keep = Number(argv[++i])
    else process.stderr.write(`wiki-compact: unknown argument ${arg}\n`), process.exit(2)
  }
  if (!Number.isInteger(out.keep) || out.keep < 1) {
    process.stderr.write('wiki-compact: --keep must be a positive integer\n')
    process.exit(2)
  }
  return out
}

function usage() {
  process.stderr.write('wiki-compact: missing value for flag\n')
  process.exit(2)
}

export async function compactWiki({ file, keep = 30, stamp = () => new Date(), archivePath } = {}) {
  let text
  try {
    text = await readFile(file, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { changed: false, reason: 'no-wiki-file', file }
    throw error
  }
  const { preamble, sections } = parseWikiSections(text)
  if (sections.length <= keep) return { changed: false, reason: 'under-keep', sections: sections.length, file }
  const folded = sections.slice(0, sections.length - keep)
  const kept = sections.slice(sections.length - keep)

  const archive = archivePath ?? join(dirname(file), 'wiki-archive.md')
  const archiveHeader = [
    '# 专家 Wiki 归档',
    '',
    `> 由 scripts/wiki-compact.mjs 于 ${formatLocalTimestamp(stamp())} 生成：以下条目已被主文件的眼力catch章节折叠（主文件保留最近 ${keep} 节原文）。`,
    '',
  ].join('\n')
  await mkdir(dirname(archive), { recursive: true })
  let existingArchive = ''
  try {
    existingArchive = await readFile(archive, 'utf8')
  } catch {
    existingArchive = ''
  }
  const archiveBody = existingArchive.trim() === '' ? `${archiveHeader}\n${folded.map((s) => s.raw).join('\n\n')}\n` : `${existingArchive.trimEnd()}\n\n${folded.map((s) => s.raw).join('\n\n')}\n`
  await writeFile(archive, archiveBody, 'utf8')

  const eyeCatch = buildWikiIndex(folded.map((s) => ({ title: s.title, summary: s.summaryLine })))
  const header = preamble.trim() === '' ? '# 专家 Wiki' : preamble
  const next = [
    header,
    '',
    WIKI_EYE_CATCH_SECTION,
    eyeCatch,
    `> 完整历史：${archive}`,
    '',
    kept.map((s) => s.raw).join('\n\n'),
    '',
  ].join('\n')
  await writeFile(file, next, 'utf8')
  return { changed: true, folded: folded.length, kept: kept.length, archive, file }
}

const isMain = process.argv[1] !== undefined && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))
if (isMain) {
  const { file, keep } = parseArgs(process.argv.slice(2))
  const result = await compactWiki({ file, keep })
  if (result.changed) {
    process.stdout.write(`wiki-compact: folded ${result.folded} sections into the eye-catch section, kept ${result.keep ?? keep} verbatim, archive: ${result.archive}\n`)
  } else {
    process.stdout.write(`wiki-compact: nothing to do (${result.reason}, ${result.sections ?? 0} sections) file: ${result.file}\n`)
  }
  process.exit(0)
}
void PACKAGE_ROOT
