/**
 * M5-2 e2e fixture replay - the real child session log lines captured by the
 * 2026-12-16 headless spike (main → lead → risk, maxDepth=2, roster hint
 * deepseek-v4-pro vs actual njcb/qwen3.6-plus), see
 * tests/fixtures/e2e/m5-2-modelhint-e2e.json.
 *
 * Replaying the recorded events through the auditor with an injected record
 * sink must reproduce exactly the plugin records that the real run left in
 * the child session (same type + data; seq/time are per-session and thus not
 * compared). This pins the auditor to the empirically verified event shapes
 * and to its masked-record contract.
 */

import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { createModelHintAuditor } from '../src/modelhint.js'

const fixturesDir = new URL('./fixtures/e2e/', import.meta.url)

async function readFixture(name) {
  const text = await readFile(new URL(name, fixturesDir), 'utf8')
  return text
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

/** The spike roster as discovery would return it (hint deepseek-v4-pro on risk). */
const spikeRoster = [
  {
    metadata: {
      team: 'mb-spike',
      expertRoster: [
        { id: 'chair' },
        { id: 'risk', modelHint: 'deepseek-v4-pro' },
      ],
    },
  },
]

function replay(events) {
  const warnings = []
  const records = []
  const auditor = createModelHintAuditor({
    resolved: {},
    discoverCandidates: async () => spikeRoster,
    logger: { warn: (text) => warnings.push(text) },
    recordSink: (session, type, data) => records.push({ type, data }),
  })
  for (const event of events) {
    auditor.onEvent({ header: { id: 'fixture-child' } }, event)
  }
  return { auditor, warnings, records }
}

describe('M5-2 e2e fixture replay', () => {
  it('the recorded risk child log carries the verified event shapes', async () => {
    const events = await readFixture('m5-2-risk-child.jsonl')
    const descriptor = events.find((event) => event.type === 'subagent/descriptor')
    assert.deepEqual(Object.keys(descriptor.data).sort(), ['label', 'mode', 'provider', 'version'])
    assert.equal(descriptor.data.label, 'mb-spike expert:risk')
    assert.equal(descriptor.data.mode, 'continuable')
    assert.equal(descriptor.data.provider, 'spawn')
    const context = events.find((event) => event.type === 'request/context')
    assert.equal(context.data.provider, 'njcb')
    assert.equal(context.data.model, 'qwen3.6-plus')
    const recorded = events.filter((event) => event.type === 'plugin:dsh-experts/modelhint')
    assert.equal(recorded.length, 2)
    assert.ok(recorded.every((event) => event.ignorable === true), 'plugin records carry the ignorable marker')
  })

  it('replaying the risk child events reproduces the real drift records', async () => {
    const events = await readFixture('m5-2-risk-child.jsonl')
    const { warnings, records } = replay(events.filter((event) => event.type !== 'plugin:dsh-experts/modelhint'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
    assert.deepEqual(
      records.map((record) => record.data),
      [
        { outcome: 'observed', mode: 'continuable', labelKind: 'expert', modelFields: false },
        { outcome: 'drift', labelKind: 'expert' },
      ],
    )
    assert.equal(records[0].type, 'plugin:dsh-experts/modelhint')
    assert.equal(warnings.length, 1)
    assert.match(warnings[0], /modelHint drift: mb-spike\/risk/)
    assert.match(warnings[0], /qwen3\.6-plus/)
    assert.match(warnings[0], /deepseek-v4-pro/)
    assert.ok(!JSON.stringify(records).includes('qwen3.6-plus'), 'records stay masked')
  })

  it('replaying the lead child events leaves only the observation record (lead labels are not audited)', async () => {
    const events = await readFixture('m5-2-lead-child.jsonl')
    const { warnings, records } = replay(events.filter((event) => event.type !== 'plugin:dsh-experts/modelhint'))
    for (let i = 0; i < 20; i += 1) await Promise.resolve()
    assert.deepEqual(records, [
      {
        type: 'plugin:dsh-experts/modelhint',
        data: { outcome: 'observed', mode: 'continuable', labelKind: 'lead', modelFields: false },
      },
    ])
    assert.deepEqual(warnings, [])
  })
})
