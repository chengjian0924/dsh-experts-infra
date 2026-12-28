#!/usr/bin/env node
/**
 * repair-session-tail.mjs — one-off data repair for corrupt V4 session tails.
 *
 * A provider glitch can make the harness append a tool call whose id is empty
 * (`{"type":"assistant/message",...,"content":[{...},{"type":"tool-call","id":"",
 * "name":"","arguments":"{}"}]}` followed by `{"type":"tool/call",...,"callId":""}`).
 * The strict reader validates the WHOLE artifact before use, and
 * `assertV4LifecycleRelationships` refuses an empty id
 * ("tool call id requires a nonempty string", @deepseek-ai/dsh-session-format-v3-to-v4
 * src/relationships.ts — `text(block['id'], 'tool call id')`), so the stored session
 * stops loading entirely: 历史加载失败 / "stored log is corrupt".
 *
 * Tail recovery in the physical scanner cannot help: it only discards rows that fail
 * ADMISSION (unparseable / retired syntax), while the empty id is admitted and only
 * rejected by the later relationship pass.
 *
 * This script drops the trailing events of the aborted step — the last rows, which
 * belong to an unfinished turn — so the log loads again with every earlier event
 * byte-identical. The aborted tail is printed, and the original file is kept next to
 * the repair as `<file>.bak-<utc>`.
 *
 * Refuses (fail loud, never truncates blindly) when the drop window would contain
 * human `user/message` input, an already-settled tool result, or events from a
 * different turn/step than the corrupt one — that needs a human decision.
 *
 * Safety: files modified in the last 120s are treated as LIVE session logs and skipped
 * (the running app owns them — close the app or pass --force).
 *
 * Output framing is NOT optional: the harness lists a stored session only when the log's
 * first zstd frame decodes to exactly one header line, so the repair is written
 * header-first + line-aligned frames via `session-frames.mjs` (single-frame rewrites make
 * the session vanish from the UI — that is what happened to three sessions on this host).
 *
 * Usage:
 *   node scripts/repair-session-tail.mjs --session <id|path> [--apply] [--force] [--home <dshHome>]
 *   node scripts/repair-session-tail.mjs --all [--home <dshHome>]     # scan only
 */
import { readFileSync, writeFileSync, renameSync, statSync, readdirSync, mkdtempSync, copyFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { requireZstdCli, decompressLog, compressLogFrames } from './session-frames.mjs'

const args = process.argv.slice(2)
const flag = (name) => args.includes(name)
const opt = (name) => { const i = args.indexOf(name); return i >= 0 && args[i + 1] ? args[i + 1] : undefined }
const apply = flag('--apply')
const force = flag('--force')
const dshHome = opt('--home') || process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
const sessionsRoot = join(dshHome, 'sessions')
const selector = opt('--session')
const scanAll = flag('--all')

if (!selector && !scanAll) {
  console.error('Need --session <session id or log path> or --all (scan mode).')
  process.exit(2)
}

try {
  requireZstdCli()
} catch (error) {
  console.error(error.message)
  process.exit(2)
}

function findLogs() {
  const out = []
  for (const ws of readdirSync(sessionsRoot, { withFileTypes: true })) {
    if (!ws.isDirectory()) continue
    for (const sess of readdirSync(join(sessionsRoot, ws.name), { withFileTypes: true })) {
      if (!sess.isDirectory()) continue
      const f = join(sessionsRoot, ws.name, sess.name, 'session.v4.jsonl.zstd')
      try { if (statSync(f).isFile()) out.push(f) } catch {}
    }
  }
  return out
}

/** Rows a strict V4 relationship pass refuses: tool-call identity must be a nonempty string. */
function emptyIdIssues(row) {
  const issues = []
  const bad = (v) => typeof v !== 'string' || v.length === 0
  const data = row.data
  if (!data || typeof data !== 'object') return issues
  if (row.type === 'assistant/message' || row.type === 'assistant/attempt') {
    const content = data.message && Array.isArray(data.message.content) ? data.message.content : []
    content.forEach((block, i) => {
      if (block && block.type === 'tool-call' && bad(block.id)) {
        issues.push(`assistant/message content[${i}] tool-call id=${JSON.stringify(block.id)} name=${JSON.stringify(block.name)}`)
      }
    })
  }
  if (row.type === 'tool/call' && bad(data.callId)) issues.push(`tool/call callId=${JSON.stringify(data.callId)} name=${JSON.stringify(data.name)}`)
  if (row.type === 'tool/result' && data.message && bad(data.message.toolCallId)) {
    issues.push(`tool/result message.toolCallId=${JSON.stringify(data.message.toolCallId)}`)
  }
  return issues
}

/** Guard rails: only a genuinely aborted tail may be dropped by truncation. */
function assessRetainedAndDropped(rows, cut) {
  const dropped = rows.slice(cut)
  const corrupt = dropped[0]
  const blockers = []
  for (const row of dropped) {
    if (row.type === 'user/message') blockers.push(`seq ${row.seq}: human user/message inside the drop window`)
    if (row.type === 'tool/result') blockers.push(`seq ${row.seq}: settled tool/result inside the drop window`)
    if (row.type === 'turn/end') blockers.push(`seq ${row.seq}: turn/end inside the drop window (turn closed cleanly)`)
    if (row.type === 'compaction/start' || row.type === 'compaction/summary' || row.type === 'compaction/end') {
      blockers.push(`seq ${row.seq}: compaction transaction inside the drop window`)
    }
    const sameStep = String(row.data && row.data.turn) === String(corrupt.data && corrupt.data.turn)
      && String(row.data && row.data.step) === String(corrupt.data && corrupt.data.step)
    const coordinateFree = !row.data || row.data.turn === undefined
    if (!sameStep && !coordinateFree) blockers.push(`seq ${row.seq} ${row.type}: different turn/step than the corrupt row`)
  }
  // A retained prefix must stay dense: seq === index of the event stream. Row 0 is the
  // physical header, so events are rows[1..] with seq starting at 0 (validation.ts: event.seq !== index).
  for (let i = 1; i < cut; i++) {
    if (rows[i].seq !== i - 1) { blockers.push(`seq/index drift in the retained prefix at row ${i}: seq=${rows[i].seq}`); break }
  }
  return { dropped, blockers }
}

function repairOne(file) {
  const label = `${basename(dirname(dirname(file)))}/${basename(dirname(file))}`
  const ageMs = Date.now() - statSync(file).mtimeMs
  const text = decompressLog(readFileSync(file)).toString('utf8')
  const lines = text.split('\n')
  const trailingNewline = lines.length > 1 && lines[lines.length - 1] === ''
  if (trailingNewline) lines.pop()
  const rows = []
  for (const [i, line] of lines.entries()) {
    if (!line.trim()) continue
    let parsed
    try { parsed = JSON.parse(line) } catch { parsed = { __unparseable: true, seq: i } }
    rows.push({ line, i, row: parsed })
  }
  const firstBad = rows.findIndex(({ row }) => emptyIdIssues(row).length > 0)
  if (firstBad < 0) return { label, status: 'clean' }
  const issues = emptyIdIssues(rows[firstBad].row)
  const { dropped, blockers } = assessRetainedAndDropped(rows.map((r) => r.row), firstBad)
  // everything from firstBad to EOF is dropped, so confirm no LATER row is a keep-worthy
  for (const row of dropped) for (const issue of emptyIdIssues(row)) issues.push(issue)
  if (blockers.length > 0) return { label, status: 'refuse', firstBad, issues, blockers, ageMs }
  if (ageMs < 120_000 && !force) return { label, status: 'live', firstBad, issues, dropped, ageMs }
  if (!apply) return { label, status: 'dry', firstBad, issues, dropped, ageMs }

  const kept = rows.slice(0, firstBad).map((r) => r.line)
  const payload = kept.join('\n') + (trailingNewline ? '\n' : '')
  const tmp = join(mkdtempSync(join(tmpdir(), 'dsh-session-repair-')), 'session.v4.jsonl.zstd')
  writeFileSync(tmp, compressLogFrames(payload))
  // verify the repaired bytes before swapping them in
  const check = decompressLog(readFileSync(tmp)).toString('utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
  const leftover = check.flatMap((row) => emptyIdIssues(row))
  if (leftover.length > 0) throw new Error(`REPAIR_UNSTABLE ${label}: repaired payload still carries ${leftover.length} empty id(s)`)
  for (let i = 0; i < check.length; i++) {
    const expected = rows[i].row
    if (JSON.stringify(check[i]) !== JSON.stringify(expected)) throw new Error(`REPAIR_DRIFT ${label}: row ${i} changed besides truncation`)
  }
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '')
  copyFileSync(file, `${file}.bak-${stamp}`)
  renameSync(tmp, file)
  return { label, status: 'fixed', firstBad, issues, dropped, ageMs, backup: `${file}.bak-${stamp}` }
}

const files = scanAll ? findLogs() : [resolveTarget()]
function resolveTarget() {
  if (selector.endsWith('.zstd') || selector.includes('/')) return selector
  const hit = findLogs().find((f) => dirname(f).includes(selector))
  if (!hit) {
    console.error(`SESSION_NOT_FOUND ${selector}: no session.v4.jsonl.zstd under ${sessionsRoot} matches that id`)
    process.exit(3)
  }
  return hit
}

let dirty = 0
for (const file of files) {
  let result
  try {
    result = repairOne(file)
  } catch (error) {
    console.log(`ERROR ${file}\n      ${error.message}`)
    dirty += 1
    continue
  }
  if (result.status === 'clean') continue
  dirty += 1
  const head = `${result.status.toUpperCase().padEnd(5)} ${result.label}`
  if (result.status === 'refuse') {
    console.log(`${head} — corrupt row ${result.firstBad}, but truncation is NOT safe:`)
    for (const b of result.blockers) console.log(`      ! ${b}`)
    continue
  }
  console.log(`${head} — dropping ${result.dropped.length} trailing row(s) from row ${result.firstBad} (file idle ${Math.round(result.ageMs / 1000)}s)`)
  for (const issue of result.issues) console.log(`      bad: ${issue}`)
  for (const row of result.dropped) console.log(`      drop: seq ${row.seq} ${row.type}`)
  if (result.backup) console.log(`      backup: ${result.backup}`)
}
console.log(`\nscanned ${files.length} session log(s); ${dirty} with an empty tool-call id.`)
console.log(apply ? 'apply mode: repairs written (restart the app afterwards).' : 'dry-run: pass --apply to write.')
