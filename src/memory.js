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
 * - the "max 8000" is UTF-8 BYTES, not characters (2026-12-21 本机实测：
 *   7983B 通过 / 8103B 被拒；8100 个汉字报成 `content too long (24300 chars,
 *   max 8000)`) → 中文真实容量 ≈2600 字，超限内容先 chunkContent 分片再逐片写；
 * - a `skipped` receipt's `id` is a PHANTOM (that insight does not exist in the
 *   store); the resolvable one is `replaced_id`. Callers must go through
 *   receiptInsightId() instead of reading `.id` raw.
 *
 * Hard rules (mirror createWikiAppender):
 * - serialization: writes run through one in-process queue (no interleave);
 * - no chunk is ever handed to the CLI above the byte cap;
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

// CLI 单条硬上限（实测单位 = UTF-8 字节）。导出给测试与文档引用。
export const MNEMON_MAX_CONTENT_BYTES = 8000
// 分片安全阀：8 片 × 8000B = 64KB。再多说明 wikiMaxTokens 被调到失控，
// 与其往空间里灌十几条碎片，不如 fail loud 让人回去调配置。
const MNEMON_MAX_CHUNKS = 8
// 续片标记 `[续 i/n]\n` 的字节预留，保证加完标记仍在上限内。
const MARKER_RESERVE_BYTES = 32

/** UTF-8 字节数——CLI 的计数口径，不是 String.length。 */
export function utf8ByteLength(text) {
  return Buffer.byteLength(text, 'utf8')
}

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
  if (utf8ByteLength(content) > MNEMON_MAX_CONTENT_BYTES) {
    throw pluginError(
      `dsh-experts: mnemon remember content exceeds the CLI byte limit (${utf8ByteLength(content)} > ${MNEMON_MAX_CONTENT_BYTES} bytes); chunkContent must run before buildRememberArgs`,
      'MNEMON_CONTENT_OVERFLOW',
    )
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
 * The insight id that actually exists in the store for one receipt.
 * `added` → `id`; `skipped` → `replaced_id` (the raw `id` is a phantom);
 * a chunked write → the first resolvable chunk id.
 */
export function receiptInsightId(receipt) {
  if (receipt === null || typeof receipt !== 'object' || Array.isArray(receipt)) return undefined
  if (Array.isArray(receipt.ids) && receipt.ids.length > 0) return receipt.ids[0]
  if (receipt.action === 'skipped') {
    return typeof receipt.replaced_id === 'string' && receipt.replaced_id !== '' ? receipt.replaced_id : undefined
  }
  return typeof receipt.id === 'string' && receipt.id !== '' ? receipt.id : undefined
}

/**
 * Split content into CLI-safe pieces, each ≤ maxBytes UTF-8. Pure and lossless:
 * `chunks.join('') === content`. Whole lines are packed greedily; a single line
 * longer than the cap is hard-split at code-point boundaries (never inside a
 * surrogate pair). (pure; test-visible)
 */
export function chunkContent(content, maxBytes = MNEMON_MAX_CONTENT_BYTES) {
  if (utf8ByteLength(content) <= maxBytes) return [content]
  const chunks = []
  let current = ''
  let currentBytes = 0
  const flush = () => {
    if (current !== '') {
      chunks.push(current)
      current = ''
      currentBytes = 0
    }
  }
  for (const line of content.split(/(?<=\n)/)) {
    let piece = line
    while (utf8ByteLength(piece) > maxBytes) {
      flush()
      let head = ''
      let headBytes = 0
      for (const char of piece) {
        const charBytes = utf8ByteLength(char)
        if (headBytes + charBytes > maxBytes) break
        head += char
        headBytes += charBytes
      }
      if (head === '') head = [...piece][0] // 单码点即超限：硬切一格，防死循环
      chunks.push(head)
      piece = piece.slice(head.length)
    }
    const pieceBytes = utf8ByteLength(piece)
    if (currentBytes + pieceBytes > maxBytes) flush()
    current += piece
    currentBytes += pieceBytes
  }
  flush()
  return chunks
}

/** Tag continuation pieces so a reader of the space knows they are one summary. */
function markChunks(chunks) {
  if (chunks.length < 2) return chunks
  return chunks.map((chunk, index) => (index === 0 ? chunk : `[续 ${index + 1}/${chunks.length}]\n${chunk}`))
}

/** Fold per-chunk receipts into one report for the caller's session record. */
function combineReceipts(receipts) {
  const ids = receipts.map(receiptInsightId).filter((id) => typeof id === 'string' && id !== '')
  const actions = new Set(receipts.map((receipt) => receipt.action))
  return {
    action: actions.size === 1 ? receipts[0].action : 'partial',
    ids,
    id: ids[0],
    chunks: receipts.length,
  }
}

/**
 * Create the serialized writer for one mnemon memory space. Same queue
 * discipline as createWikiAppender; `spawnImpl` is injectable for tests.
 * `append(content)` resolves with the CLI receipt — or, for content above the
 * byte cap, with `{action, ids, id, chunks}` from the chunked writes (file
 * appender resolves undefined — the tracker records memoryAction/memoryId only
 * for mnemon).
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
    async append(content) {
      return task(async () => {
        const overLimit = utf8ByteLength(content) > MNEMON_MAX_CONTENT_BYTES
        const pieces = chunkContent(content, overLimit ? MNEMON_MAX_CONTENT_BYTES - MARKER_RESERVE_BYTES : MNEMON_MAX_CONTENT_BYTES)
        if (pieces.length > MNEMON_MAX_CHUNKS) {
          throw pluginError(
            `dsh-experts: mnemon content needs ${pieces.length} chunks (${utf8ByteLength(content)} bytes), above the ${MNEMON_MAX_CHUNKS}-chunk safety valve — lower wikiMaxTokens (bin=${bin}, store=${store})`,
            'MNEMON_CONTENT_OVERFLOW',
          )
        }
        const chunks = markChunks(pieces)
        if (chunks.length === 1) return runRemember(chunks[0])
        const receipts = []
        for (const chunk of chunks) receipts.push(await runRemember(chunk))
        return combineReceipts(receipts)
      })
    },
  }
}
