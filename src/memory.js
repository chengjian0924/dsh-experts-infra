/**
 * M3 wiki sink `mnemon` — write expert-turn summaries into a dsh-mnemon
 * memory space through the external `mnemon` CLI instead of the wiki file.
 *
 * 接点契约（CLAUDE.md 接点台账「mnemon CLI 写入」行，v0.2.15 实机验证）：
 *   mnemon remember <content> --store <id> [--data-dir <base>]
 *     --cat context --imp 3 --source agent
 * - stdout is ONE JSON receipt; `action` is "added" (with `id`) or "skipped"
 *   (semantic duplicate) — anything else fails loud;
 * - `--data-dir` takes the BASE directory (the CLI appends `data/` itself);
 * - a store id that has no database yet is auto-created by the CLI;
 * - non-zero exit, timeout, spawn error, or malformed receipt all throw
 *   MNEMON_WRITE_FAILED carrying bin/store/stderr; the caller's isolation
 *   layer (runSummary) turns that into a warn + session record.
 *
 * Hard rules (mirror createWikiAppender):
 * - serialization: writes run through one in-process queue (no interleave);
 * - no local file is ever written by this sink.
 */

import { spawn } from 'node:child_process'
import { pluginError } from './errors.js'

// Defaults for buildRememberArgs (2026-12-21 dead-code audit: zero importers
// outside this file, so these stay module-private).
const MNEMON_CATEGORY = 'context' // 会话纪要：历史事实类
const MNEMON_IMPORTANCE = 3
const MNEMON_SOURCE = 'agent'

const OUTPUT_CAP = 1024 * 1024
const CLIP = 400

function clip(text) {
  return text.length <= CLIP ? text : `${text.slice(0, CLIP)}…`
}

/** Build the argv for one `mnemon remember` call (pure; test-visible). */
export function buildRememberArgs({ content, store, dataDir, category = MNEMON_CATEGORY, importance = MNEMON_IMPORTANCE, source = MNEMON_SOURCE }) {
  if (typeof store !== 'string' || store.trim() === '') {
    throw pluginError('dsh-experts: the mnemon sink requires a non-empty wikiMemoryStore', 'INVALID_CONFIG')
  }
  if (typeof content !== 'string' || content.trim() === '') {
    throw pluginError('dsh-experts: mnemon remember content must be a non-empty string', 'INVALID_CONFIG')
  }
  const args = ['remember', content, '--store', store, '--cat', category, '--imp', String(importance), '--source', source]
  if (dataDir !== undefined) args.push('--data-dir', dataDir)
  return args
}

/**
 * Validate the JSON receipt printed by `mnemon remember`.
 * @returns the parsed receipt (`{action, id?, ...}`).
 * @throws MNEMON_WRITE_FAILED on non-JSON output or an unexpected action.
 */
export function parseRememberReceipt(stdout, context) {
  let receipt
  try {
    receipt = JSON.parse(stdout)
  } catch (cause) {
    throw pluginError(`dsh-experts: mnemon remember printed non-JSON output (${context}): ${clip(String(stdout))}`, 'MNEMON_WRITE_FAILED', { cause })
  }
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) {
    throw pluginError(`dsh-experts: mnemon remember receipt is not an object (${context}): ${clip(String(stdout))}`, 'MNEMON_WRITE_FAILED')
  }
  if (receipt.action !== 'added' && receipt.action !== 'skipped') {
    throw pluginError(`dsh-experts: mnemon remember receipt has unexpected action ${JSON.stringify(receipt.action)} (${context})`, 'MNEMON_WRITE_FAILED')
  }
  if (receipt.action === 'added' && (typeof receipt.id !== 'string' || receipt.id === '')) {
    throw pluginError(`dsh-experts: mnemon remember receipt action "added" carries no insight id (${context})`, 'MNEMON_WRITE_FAILED')
  }
  return receipt
}

/**
 * Create the serialized writer for one mnemon memory space. Same queue
 * discipline as createWikiAppender; `spawnImpl` is injectable for tests.
 * `append(content)` resolves with the CLI receipt (file appender resolves
 * undefined — the tracker records memoryAction/memoryId only for mnemon).
 */
export function createMnemonAppender(options = {}) {
  const { bin = 'mnemon', store, dataDir, timeoutMs = 30000, spawnImpl = spawn } = options
  let queue = Promise.resolve()
  function task(fn) {
    const run = queue.then(fn, fn)
    queue = run.catch(() => undefined)
    return run
  }
  function runRemember(content) {
    const args = buildRememberArgs({ content, store, dataDir })
    const context = `bin=${bin}, store=${store}`
    return new Promise((resolve, reject) => {
      let child
      try {
        child = spawnImpl(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      } catch (cause) {
        reject(pluginError(`dsh-experts: failed to spawn the mnemon CLI (${context}): ${String(cause)}`, 'MNEMON_WRITE_FAILED', { cause }))
        return
      }
      let stdout = ''
      let stderr = ''
      let timedOut = false
      let settled = false
      const timer = timeoutMs > 0
        ? setTimeout(() => {
            timedOut = true
            child.kill('SIGKILL')
          }, timeoutMs)
        : undefined
      const fail = (error) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        reject(error)
      }
      const succeed = (receipt) => {
        if (settled) return
        settled = true
        if (timer !== undefined) clearTimeout(timer)
        resolve(receipt)
      }
      child.stdout?.setEncoding?.('utf8')
      child.stderr?.setEncoding?.('utf8')
      child.stdout?.on('data', (chunk) => {
        stdout += chunk
        if (stdout.length > OUTPUT_CAP) child.kill('SIGKILL')
      })
      child.stderr?.on('data', (chunk) => {
        stderr += chunk
      })
      child.on('error', (cause) => {
        fail(pluginError(`dsh-experts: mnemon CLI unavailable (${context}): ${cause?.message ?? String(cause)}`, 'MNEMON_WRITE_FAILED', { cause }))
      })
      child.on('close', (code) => {
        if (timedOut) {
          fail(pluginError(`dsh-experts: mnemon remember timed out after ${timeoutMs}ms (${context})`, 'MNEMON_WRITE_FAILED'))
          return
        }
        if (stdout.length > OUTPUT_CAP) {
          fail(pluginError(`dsh-experts: mnemon remember output exceeded ${OUTPUT_CAP} bytes (${context})`, 'MNEMON_WRITE_FAILED'))
          return
        }
        if (code !== 0) {
          fail(pluginError(`dsh-experts: mnemon remember failed with exit ${code} (${context}): ${clip(stderr)}`, 'MNEMON_WRITE_FAILED'))
          return
        }
        try {
          succeed(parseRememberReceipt(stdout, context))
        } catch (error) {
          fail(error)
        }
      })
    })
  }
  return {
    get queue() {
      return queue
    },
    append(content) {
      return task(() => runRemember(content))
    },
  }
}
