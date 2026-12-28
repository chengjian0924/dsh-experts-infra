#!/usr/bin/env node
/**
 * repair-plugin-records.mjs — one-off data repair for the S17 incident.
 *
 * Before the shared record channel existed, the wiki tracker wrote
 * `plugin:dsh-experts/wiki` entries with a raw session.append. The stored-event
 * vocabulary is CLOSED: strict readers refuse any unknown type without the
 * envelope's `ignorable: true` marker ("contains event type ... unknown to this
 * harness and not marked ignorable; refusing to interpret the log"), so every
 * affected session fails to load its history.
 *
 * This script rewrites those lines in place (temp file + rename, no other
 * bytes touched) adding `"ignorable":true` — repairing loads without deleting
 * evidence. Dry-run by default; pass --apply to write.
 *
 * Framing note (2026-12-28): until this revision the rewrite emitted ONE zstd frame
 * holding the whole log, which breaks the listing contract (the first frame must be the
 * header line alone) and made the repaired sessions vanish from the workspace UI.
 * Output now goes through `session-frames.mjs`; `reframe-session-log.mjs` heals logs
 * already damaged that way.
 *
 * Safety: files modified in the last 120s are treated as LIVE session logs and
 * skipped (the running app owns them — close the app or pass --force).
 *
 * Usage:
 *   node scripts/repair-plugin-records.mjs [--apply] [--force] [--home <dshHome>]
 */
import { readFileSync, writeFileSync, renameSync, statSync, readdirSync, mkdtempSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { requireZstdCli, decompressLog, compressLogFrames } from './session-frames.mjs'

const args = process.argv.slice(2)
const apply = args.includes('--apply')
const force = args.includes('--force')
const homeFlag = args.indexOf('--home')
const dshHome = homeFlag >= 0 && args[homeFlag + 1] ? args[homeFlag + 1] : process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
const sessionsRoot = join(dshHome, 'sessions')

try {
  requireZstdCli()
} catch (error) {
  console.error(error.message)
  process.exit(2)
}

const files = []
for (const ws of readdirSync(sessionsRoot, { withFileTypes: true })) {
  if (!ws.isDirectory() || !ws.name.startsWith('--')) continue
  for (const sess of readdirSync(join(sessionsRoot, ws.name), { withFileTypes: true })) {
    const f = join(sessionsRoot, ws.name, sess.name, 'session.v4.jsonl.zstd')
    try {
      if (statSync(f).isFile()) files.push(f)
    } catch {}
  }
}

let badFiles = 0
let badLines = 0
for (const file of files) {
  const ageMs = Date.now() - statSync(file).mtimeMs
  let text
  try {
    text = decompressLog(readFileSync(file)).toString('utf8')
  } catch (error) {
    console.log(`SKIP  ${file}\n      unreadable: ${error.message}`)
    continue
  }
  const lines = text.split('\n')
  let touched = 0
  const out = lines.map((line) => {
    if (!line.includes('"plugin:dsh-experts/') || line.includes('"ignorable":true')) return line
    let obj
    try {
      obj = JSON.parse(line)
    } catch {
      return line
    }
    if (typeof obj.type !== 'string' || !obj.type.startsWith('plugin:dsh-experts/') || obj.ignorable === true) return line
    touched += 1
    obj.ignorable = true
    return JSON.stringify(obj)
  })
  if (touched === 0) continue
  badFiles += 1
  badLines += touched
  const label = `${dirname(file).split('/').slice(-2).join('/')}`
  if (ageMs < 120_000 && !force) {
    console.log(`LIVE  ${label} — ${touched} unmarked record(s) but the file was written ${Math.round(ageMs / 1000)}s ago; close the app first (or --force)`)
    continue
  }
  if (!apply) {
    console.log(`DRY   ${label} — would mark ${touched} record(s) ignorable`)
    continue
  }
  const tmp = join(mkdtempSync(join(tmpdir(), 'dsh-repair-')), 'session.v4.jsonl.zstd')
  writeFileSync(tmp, compressLogFrames(out.join('\n')))
  renameSync(tmp, file)
  console.log(`FIXED ${label} — marked ${touched} record(s) ignorable`)
}

console.log(`\nscanned ${files.length} session log(s); ${badLines} unmarked record(s) in ${badFiles} file(s).`)
console.log(apply ? 'apply mode: repairs written (restart the app afterwards).' : 'dry-run: pass --apply to write.')
