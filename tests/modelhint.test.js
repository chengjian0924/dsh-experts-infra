/**
 * M5-2 unit tests - the modelHint drift auditor with injected discovery.
 */

import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { createModelHintAuditor } from '../src/modelhint.js'

function session(id) {
  return { header: { id } }
}

function descriptor({ label, agentProvider, agentModel, mode = 'continuable' }) {
  return { type: 'subagent/descriptor', data: { version: 3, mode, provider: 'spawn', label, ...(agentModel === undefined ? {} : { agentProvider, agentModel }) } }
}

const roster = [
  { metadata: { team: 'alpha', expertRoster: [{ id: 'director', modelHint: 'deepseek-official/deepseek-v4-pro' }, { id: 'plain' }] } },
]

function harness(candidates = roster) {
  const warnings = []
  let discoveries = 0
  const auditor = createModelHintAuditor({
    resolved: {},
    discoverCandidates: async () => {
      discoveries += 1
      return candidates
    },
    logger: { warn: (text) => warnings.push(text) },
  })
  return { auditor, warnings, discoveries: () => discoveries }
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

describe('createModelHintAuditor', () => {
  it('warns once when a dispatched expert model deviates from its hint', async () => {
    const h = harness()
    h.auditor.onEvent(session('c1'), descriptor({ label: 'alpha expert:director', agentProvider: 'deepseek-official', agentModel: 'deepseek-v4-flash' }))
    await flush()
    assert.equal(h.warnings.length, 1, 'drift reported: ' + h.warnings.join(' | '))
    assert.match(h.warnings[0], /alpha\/director/)
    assert.match(h.warnings[0], /deepseek-v4-flash/)
    assert.equal(h.auditor.deviations, 1)
    // a repeat event on the same child never double-reports
    h.auditor.onEvent(session('c1'), descriptor({ label: 'alpha expert:director', agentProvider: 'deepseek-official', agentModel: 'deepseek-v4-flash' }))
    await flush()
    assert.equal(h.warnings.length, 1, 'one warning per child session')
  })

  it('accepts matches in either notation and skips experts without a hint', async () => {
    const h = harness()
    h.auditor.onEvent(session('c2'), descriptor({ label: 'alpha expert:director', agentProvider: 'deepseek-official', agentModel: 'deepseek-v4-pro' }))
    h.auditor.onEvent(session('c3'), descriptor({ label: 'alpha expert:plain', agentProvider: 'deepseek-official', agentModel: 'anything' }))
    await flush()
    assert.deepEqual(h.warnings, [])
    assert.equal(h.auditor.deviations, 0)
  })

  it('skips lead labels, one-shot shapes and foreign labels without discovery', async () => {
    const h = harness()
    h.auditor.onEvent(session('l1'), descriptor({ label: 'alpha lead', agentProvider: 'p', agentModel: 'wrong' }))
    h.auditor.onEvent(session('o1'), descriptor({ label: 'alpha expert:director' })) // one-shot: no model fields
    h.auditor.onEvent(session('f1'), descriptor({ label: 'some other child', agentProvider: 'p', agentModel: 'm' }))
    await flush()
    assert.deepEqual(h.warnings, [])
    assert.equal(h.auditor.deviations, 0)
  })

  it('stays silent when the event feed never delivers descriptors', async () => {
    const h = harness()
    h.auditor.onEvent(session('x'), { type: 'session/update', data: {} })
    await flush()
    assert.deepEqual(h.warnings, [])
    assert.equal(h.discoveries(), 0, 'no filesystem discovery until a descriptor appears')
  })

  it('caches hints across events and refreshes after reset', async () => {
    const h = harness()
    h.auditor.onEvent(session('a'), descriptor({ label: 'alpha expert:director', agentProvider: 'p', agentModel: 'flash' }))
    await flush()
    h.auditor.onEvent(session('b'), descriptor({ label: 'alpha expert:director', agentProvider: 'p', agentModel: 'flash' }))
    await flush()
    assert.equal(h.discoveries(), 1, 'hints cached within the TTL')
    assert.equal(h.warnings.length, 2)
    h.auditor.reset()
    h.auditor.onEvent(session('a'), descriptor({ label: 'alpha expert:director', agentProvider: 'p', agentModel: 'flash' }))
    await flush()
    assert.equal(h.warnings.length, 3, 'reset re-arms sessions and refreshes hints')
    assert.equal(h.discoveries(), 2)
  })

  it('swallows discovery failures without throwing into the event loop', async () => {
    const warnings = []
    const auditor = createModelHintAuditor({
      resolved: {},
      discoverCandidates: async () => {
        throw new Error('disk on fire')
      },
      logger: { warn: (text) => warnings.push(text) },
    })
    auditor.onEvent(session('a'), descriptor({ label: 'alpha expert:director', agentProvider: 'p', agentModel: 'flash' }))
    await flush()
    assert.equal(warnings.length, 1, 'the refresh failure is the only output')
    assert.match(warnings[0], /refresh failed/)
  })

  it('bounds its bookkeeping at AUDIT_LIMIT sessions', async () => {
    const h = harness()
    for (let i = 0; i < 1100; i += 1) {
      h.auditor.onEvent(session(`bulk-${i}`), descriptor({ label: 'alpha expert:director', agentProvider: 'p', agentModel: 'flash' }))
    }
    await flush()
    assert.ok(h.auditor.deviations <= 1024, 'auditing stops growing past the limit')
  })
})
