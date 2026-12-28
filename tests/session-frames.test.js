/**
 * session-frames.test.js — regression guard for the 2026-12-28 "session vanished from the
 * UI" incident. The one-off repair scripts used to rewrite a whole session log as ONE zstd
 * frame; the harness lists a stored session only when its first frame decodes to exactly
 * one header line, so those sessions silently disappeared.
 * These tests pin that physical contract against scripts/session-frames.mjs.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import * as zlib from 'node:zlib'
import { compressLogFrames, decompressLog, firstFrameViolation, scanZstdFrames, nodeZstdAvailable } from '../scripts/session-frames.mjs'

// The assertions below decode frames with node zlib directly, so gate on that, not on the CLI fallback.
const available = nodeZstdAvailable

const header = JSON.stringify({ type: 'session', version: 4, id: 'session-abc', cwd: '/tmp/x' })
const big = 'x'.repeat(40000)
const lines = [header, ...Array.from({ length: 12 }, (_, i) => JSON.stringify({ seq: i, type: 'turn/start', data: { blob: big } }))]
const text = lines.join('\n') + '\n'

describe('session log framing contract', () => {
  it('emits the header as its own first frame', { skip: !available && 'needs node zlib zstd or the zstd CLI' }, () => {
    const out = compressLogFrames(text)
    const scan = scanZstdFrames(out)
    assert.ok(scan.frames.length > 1, 'multi-line logs must span more than one frame')
    assert.equal(scan.tornStart, undefined, 'no torn frame allowed')
    assert.equal(zlib.zstdDecompressSync(out.subarray(scan.frames[0].start, scan.frames[0].end)).toString('utf8'), `${header}\n`)
    assert.equal(firstFrameViolation(out), null)
  })

  it('never tears a JSONL record across a frame', { skip: !available && 'needs node zlib zstd or the zstd CLI' }, () => {
    const out = compressLogFrames(text)
    const frames = scanZstdFrames(out).frames
    frames.forEach((f, i) => {
      const body = zlib.zstdDecompressSync(out.subarray(f.start, f.end)).toString('utf8')
      if (i < frames.length - 1) assert.ok(body.endsWith('\n'), `frame ${i} must end on a record boundary`)
    })
    const decoded = decompressLog(out).toString('utf8').trimEnd().split('\n')
    assert.deepEqual(decoded, lines, 'every frame boundary must fall between rows')
  })

  it('round-trips byte-identically, trailing newline included or excluded', { skip: !available && 'needs node zlib zstd or the zstd CLI' }, () => {
    assert.equal(decompressLog(compressLogFrames(text)).toString('utf8'), text)
    const noFinalNewline = lines.join('\n')
    assert.equal(decompressLog(compressLogFrames(noFinalNewline)).toString('utf8'), noFinalNewline)
  })

  it('flags the single-frame blob that hid the sessions', { skip: !available && 'needs node zlib zstd or the zstd CLI' }, () => {
    const blob = zlib.zstdCompressSync(Buffer.from(text, 'utf8'), { params: { [zlib.constants.ZSTD_c_checksumFlag]: 1 } })
    assert.equal(scanZstdFrames(blob).frames.length, 1)
    assert.match(String(firstFrameViolation(blob)), /first frame holds 13 line\(s\), not exactly 1 header line/)
  })

  it('refuses to emit a log whose first line is not a session header', { skip: !available && 'needs node zlib zstd or the zstd CLI' }, () => {
    const weird = [JSON.stringify({ type: 'turn/start', seq: 0 }), lines[1]].join('\n') + '\n'
    assert.throws(() => compressLogFrames(weird, { maxFrameBytes: 8 }), /SESSION_FRAME_HEADER_INVALID[\s\S]*not a session header/)
  })

  it('refuses to write output it cannot re-read intact', { skip: !available && 'needs node zlib zstd or the zstd CLI' }, () => {
    const empty = ''
    assert.throws(() => compressLogFrames(empty), /SESSION_LOG_EMPTY/)
  })
})
