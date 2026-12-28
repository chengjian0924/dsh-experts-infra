/**
 * session-frames.mjs — Zstandard framing contract for stored DSH session logs.
 *
 * A stored session log is NOT one big compressed blob: it is a CONCATENATION of
 * independently decodable zstd frames (one per write batch). Two hard physical rules
 * decide whether the harness even acknowledges the file:
 *
 *   1. The FIRST frame must decode to exactly one line — the header row.
 *      assertZstdHeaderFrame(): `plaintext.indexOf(0x0A) !== plaintext.length - 1`
 *      throws "first frame is not exactly one header line"
 *      (装机版 @deepseek-ai/dsh-session-persistence-jsonl src/index.ts:91-95, 0.3.0-rc.5).
 *      list() → readFirstZstdLine() → scanZstdFrames(content, 1).frames[0] decompresses
 *      ONLY that frame, and any throw is swallowed into "an unsupported or corrupt log is
 *      not a listed Session" (same file, :1293-1306). Consequence: rewriting a log as a
 *      SINGLE frame makes the session vanish from the workspace UI — no error, no toast.
 *      (Observed on this host: 3 sessions in the dsh-experts workspace, 2026-12-28.)
 *
 *   2. Every complete frame must end on a record boundary.
 *      assertCompleteFramesEndOnRecord() refuses
 *      "complete frame contains a torn JSONL record" (src/generation.ts:342).
 *
 * Encoding here mirrors the app's own `compressZstdFrame` (node zlib + checksumFlag=1).
 * Decoding walks frame ranges — node zlib's whole-buffer zstd decode is unreliable across
 * concatenated frames, so per-frame slices are used, exactly like the harness. The `zstd`
 * CLI is only a fallback for node builds without zlib zstd (< 23.8).
 */
import { spawnSync } from 'node:child_process'
import * as zlib from 'node:zlib'

const ZSTD_MAGIC = 0xFD2FB528
const MAX_CHILD_BUF = 512 * 1024 * 1024
const HAS_NODE_ZSTD = typeof zlib.zstdCompressSync === 'function' && typeof zlib.zstdDecompressSync === 'function'

export const nodeZstdAvailable = HAS_NODE_ZSTD

export function requireZstdCli() {
  if (HAS_NODE_ZSTD) return
  if (spawnSync('zstd', ['--version'], { timeout: 10_000 }).status !== 0) {
    throw new Error('ZSTD_CLI_MISSING: need node >= 23.8 (zlib zstd) or the `zstd` CLI on PATH (brew install zstd)')
  }
}

/**
 * Locate complete frames without decompressing blocks — ported verbatim in behaviour from
 * dsh-session-persistence-jsonl src/zstd.ts `scanZstdFrames`.
 * @returns {{frames:{start:number,end:number}[], tornStart?:number}}
 */
export function scanZstdFrames(buffer, maxFrames = Number.POSITIVE_INFINITY) {
  const frames = []
  let offset = 0
  while (offset < buffer.length) {
    const start = offset
    if (buffer.length - offset < 4) return { frames, tornStart: start }
    if (buffer.readUInt32LE(offset) !== ZSTD_MAGIC) {
      throw new Error(`corrupt Zstandard session log: invalid frame magic at byte ${offset}`)
    }
    offset += 4
    if (offset === buffer.length) return { frames, tornStart: start }
    const descriptor = buffer.readUInt8(offset)
    offset += 1
    if ((descriptor & 0x18) !== 0) {
      throw new Error(`corrupt Zstandard session log: reserved frame-header bit at byte ${offset - 1}`)
    }
    const contentSizeFlag = descriptor >>> 6
    const singleSegment = (descriptor & 0x20) !== 0
    const checksum = (descriptor & 0x04) !== 0
    const dictionaryFlag = descriptor & 0x03
    const dictionaryBytes = dictionaryFlag === 3 ? 4 : dictionaryFlag
    const contentSizeBytes = contentSizeFlag === 0
      ? (singleSegment ? 1 : 0)
      : 1 << contentSizeFlag
    const remainingHeaderBytes = (singleSegment ? 0 : 1) + dictionaryBytes + contentSizeBytes
    if (buffer.length - offset < remainingHeaderBytes) return { frames, tornStart: start }
    offset += remainingHeaderBytes
    for (;;) {
      if (buffer.length - offset < 3) return { frames, tornStart: start }
      const blockHeader = buffer.readUIntLE(offset, 3)
      offset += 3
      const lastBlock = (blockHeader & 1) !== 0
      const blockType = (blockHeader >>> 1) & 0x03
      const blockSize = blockHeader >>> 3
      if (blockType === 0x03) {
        throw new Error(`corrupt Zstandard session log: reserved block type at byte ${offset - 3}`)
      }
      const payloadBytes = blockType === 0x01 ? 1 : blockSize
      if (buffer.length - offset < payloadBytes) return { frames, tornStart: start }
      offset += payloadBytes
      if (lastBlock) break
    }
    if (checksum) {
      if (buffer.length - offset < 4) return { frames, tornStart: start }
      offset += 4
    }
    frames.push({ start, end: offset })
    if (frames.length === maxFrames) return { frames }
  }
  return { frames }
}

/** Decode one structurally complete frame (checksum validated by the decoder). */
function decodeFrame(slice) {
  if (HAS_NODE_ZSTD) return zlib.zstdDecompressSync(slice)
  const r = spawnSync('zstd', ['-dc', '-q', '--frame-per-file'], { input: slice, maxBuffer: MAX_CHILD_BUF, timeout: 120_000 })
  if (r.status !== 0) throw new Error(`zstd CLI frame decode failed: ${String(r.stderr).slice(0, 200)}`)
  return r.stdout
}

function encodeFrame(buf) {
  if (HAS_NODE_ZSTD) {
    return zlib.zstdCompressSync(buf, { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } })
  }
  const r = spawnSync('zstd', ['-q', '-f', '-c'], { input: buf, maxBuffer: MAX_CHILD_BUF, timeout: 120_000 })
  if (r.status !== 0) throw new Error(`zstd CLI encode failed: ${String(r.stderr).slice(0, 200)}`)
  return r.stdout
}

/**
 * Decode every complete frame of a session log, in order. A torn final frame is refused
 * rather than silently dropped — a repair tool must not lose evidence.
 */
export function decompressLog(buf) {
  const scan = scanZstdFrames(buf)
  if (scan.tornStart !== undefined) {
    throw new Error(`SESSION_LOG_TORN_FRAME: incomplete frame starts at byte ${scan.tornStart} (${scan.frames.length} complete frame(s) before it)`)
  }
  if (scan.frames.length === 0) throw new Error('SESSION_LOG_NO_FRAMES: no complete zstd frame found')
  const parts = scan.frames.map((f) => decodeFrame(buf.subarray(f.start, f.end)))
  return Buffer.concat(parts)
}

/**
 * Re-emit `text` as header-first, line-aligned frames. The decoded payload stays
 * byte-identical; only frame boundaries change. Fails loud if the result would not be
 * listable (rule 1) or would tear a record across a complete frame (rule 2).
 */
export function compressLogFrames(text, { maxFrameBytes = 64 * 1024 } = {}) {
  const lines = text.split('\n')
  const terminalNewline = lines.length > 0 && lines[lines.length - 1] === ''
  if (terminalNewline) lines.pop()
  if (lines.length === 0) throw new Error('SESSION_LOG_EMPTY: nothing to frame')

  const groups = [[lines[0]]] // frame 1 == the header line, SEALED — rule 1
  let current = []
  let currentBytes = 0
  for (const line of lines.slice(1)) {
    const size = Buffer.byteLength(line, 'utf8') + 1
    if (currentBytes > 0 && currentBytes + size > maxFrameBytes) {
      groups.push(current)
      current = []
      currentBytes = 0
    }
    current.push(line)
    currentBytes += size
  }
  if (current.length > 0) groups.push(current)

  const frames = groups.map((group, i) => {
    const isLast = i === groups.length - 1
    const body = isLast && !terminalNewline ? group.join('\n') : group.join('\n') + '\n'
    return encodeFrame(Buffer.from(body, 'utf8'))
  })
  const out = Buffer.concat(frames)

  // Post-conditions, checked with the harness's own primitives.
  const back = decompressLog(out)
  if (back.toString('utf8') !== text) {
    throw new Error('SESSION_FRAME_REWRITE_MISMATCH: re-framed payload does not decode back to the intended bytes')
  }
  const violation = firstFrameViolation(out)
  if (violation) throw new Error(`SESSION_FRAME_HEADER_INVALID: ${violation}`)
  return out
}

/**
 * Does this log satisfy rule 1 (the listing contract)? Returns null when the first frame
 * is exactly one session-header line, otherwise the reason it is not a listed Session.
 */
export function firstFrameViolation(buf) {
  let scan
  try {
    scan = scanZstdFrames(buf, 1)
  } catch (error) {
    return error.message
  }
  const frame = scan.frames[0]
  if (!frame) return scan.tornStart !== undefined
    ? `no complete first frame (torn at byte ${scan.tornStart})`
    : 'empty zstd stream'
  if (scan.tornStart !== undefined) return `first frame is torn at byte ${scan.tornStart}`
  let text
  try {
    text = decodeFrame(buf.subarray(frame.start, frame.end)).toString('utf8')
  } catch (error) {
    return `first frame cannot be decompressed (${error.message})`
  }
  if (text.length === 0) return 'first frame is empty'
  if (!text.endsWith('\n')) return 'first frame does not end with a newline'
  const lineCount = text.split('\n').length - 1
  if (lineCount !== 1) return `first frame holds ${lineCount} line(s), not exactly 1 header line`
  try {
    const header = JSON.parse(text.slice(0, -1))
    if (header.type !== 'session') return `first line is not a session header (type=${JSON.stringify(header.type)})`
  } catch {
    return 'first line is not valid JSON'
  }
  return null
}

export function countFrames(buf) {
  try {
    return scanZstdFrames(buf).frames.length
  } catch {
    return null
  }
}
