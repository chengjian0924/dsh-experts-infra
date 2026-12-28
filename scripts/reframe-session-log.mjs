#!/usr/bin/env node
/**
 * reframe-session-log.mjs — make a stored session log LISTABLE again.
 *
 * Symptom this repairs: a session file is on disk, its content loads fine, yet the
 * session is missing from the workspace UI (no error, just gone). That happens when
 * the log was rewritten as a single zstd frame: the harness lists a session only if
 * its FIRST frame decodes to exactly one header line
 * (dsh-session-persistence-jsonl src/index.ts:91-95 + :1293-1306 — "a corrupt log is
 * not a listed Session"). Both one-off repair scripts shipped in this repo had that
 * defect until 2026-12-28; `scripts/session-frames.mjs` documents the contract.
 *
 * This script changes FRAME BOUNDARIES ONLY. The decoded bytes must come back
 * identical or the rewrite is abandoned (verified inside compressLogFrames), and the
 * original file is kept next to the result as `<file>.bak-reframe-<utc>`.
 *
 * Safety: logs modified in the last 120s are treated as LIVE (the running app owns
 * them) and skipped unless --force. Dry-run by default; pass --apply to write.
 *
 * Usage:
 *   node scripts/reframe-session-log.mjs --all                      # scan/report
 *   node scripts/reframe-session-log.mjs --session <id|path> --apply [--force]
 *   node scripts/reframe-session-log.mjs --all --apply --force [--home <dshHome>]
 */
import { readFileSync, writeFileSync, renameSync, statSync, readdirSync, mkdtempSync, copyFileSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname, basename } from 'node:path'
import { requireZstdCli, decompressLog, compressLogFrames, firstFrameViolation } from './session-frames.mjs'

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
  console.error('Need --session <session id or log path> or --all.')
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
    if (!ws.isDirectory() || !ws.name.startsWith('--')) continue
    for (const sess of readdirSync(join(sessionsRoot, ws.name), { withFileTypes: true })) {
      if (!sess.isDirectory()) continue
      const f = join(sessionsRoot, ws.name, sess.name, 'session.v4.jsonl.zstd')
      try { if (statSync(f).isFile()) out.push(f) } catch {}
    }
  }
  return out
}

function resolveTarget() {
  if (selector.endsWith('.zstd') || selector.includes('/')) return selector
  const hit = findLogs().find((f) => dirname(f).includes(selector))
  if (!hit) {
    console.error(`SESSION_NOT_FOUND ${selector}: no session.v4.jsonl.zstd under ${sessionsRoot} matches that id`)
    process.exit(3)
  }
  return hit
}

const files = scanAll ? findLogs() : [resolveTarget()]
let broken = 0
let fixed = 0
for (const file of files) {
  const label = `${basename(dirname(dirname(file)))}/${basename(dirname(file))}`
  let stat
  try { stat = statSync(file) } catch { console.log(`MISS  ${label}`); continue }
  const ageMs = Date.now() - stat.mtimeMs
  let bytes
  try {
    bytes = readFileSync(file)
  } catch (error) {
    console.log(`ERR   ${label} — unreadable: ${error.message}`)
    broken += 1
    continue
  }
  const violation = firstFrameViolation(bytes)
  if (!violation) continue // already listable-shaped; leave healthy logs untouched
  broken += 1
  const head = `BAD   ${label} — ${violation}`
  if (ageMs < 120_000 && !force) {
    console.log(`${head}\n      ! live log (written ${Math.round(ageMs / 1000)}s ago): close the app first, or pass --force`)
    continue
  }
  if (!apply) {
    console.log(`${head}\n      would re-frame (content unchanged)`)
    continue
  }
  let out
  try {
    const text = decompressLog(bytes).toString('utf8')
    out = compressLogFrames(text) // self-verifying: decoded bytes identical + header frame alone
    const check = decompressLog(out).toString('utf8')
    if (check !== text) throw new Error('REFRAME_DRIFT: post-write decode differs from pre-write decode')
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+$/, '')
    const bak = `${file}.bak-reframe-${stamp}`
    copyFileSync(file, bak)
    const tmp = join(mkdtempSync(join(tmpdir(), 'dsh-reframe-')), basename(file))
    writeFileSync(tmp, out)
    renameSync(tmp, file)
    console.log(`FIXED ${label} — ${bytes.length}B -> ${out.length}B, header frame split out; backup: ${bak}`)
    fixed += 1
  } catch (error) {
    console.log(`ERR   ${label} — ${error.message}`)
  }
}

console.log(`\nscanned ${files.length} log(s); ${broken} violate the header-frame contract, ${fixed} re-framed.`)
console.log(apply ? 'apply mode: restart the app afterwards (the workspace catalog is rebuilt at start).' : 'dry-run: pass --apply to write.')
