/**
 * M5-2 unit tests - the modelHint drift auditor with injected discovery.
 *
 * Protocol pairs mirror what a real child session appends: a
 * `subagent/descriptor` (identity; with or without model fields depending on
 * host build) followed by `request/context` events (actual model).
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

function requestContext({ model, provider }) {
  return { type: 'request/context', data: { contextWindow: 131072, model, provider } }
}

const roster = [
  { metadata: { team: 'alpha', expertRoster: [{ id: 'director', modelHint: 'deepseek-official/deepseek-v4-pro' }, { id: 'plain' }] } },
]

function harness(candidates = roster) {
  const warnings = []
  const records = []
  let discoveries = 0
  const auditor = createModelHintAuditor({
    resolved: {},
    discoverCandidates: async () => {
      discoveries += 1
      return candidates
    },
    logger: { warn: (text) => warnings.push(text) },
    recordSink: (session, type, data) => records.push({ id: session.header.id, type, data }),
  })
  return { auditor, warnings, records, discoveries: () => discoveries }
}

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve()
}

describe('createModelHintAuditor', () => {
  it('warns once when the dispatched model (request/context) deviates from the hint', async () => {
    const h = harness()
    h.auditor.onEvent(session('c1'), descriptor({ label: 'alpha expert:director' }))
    h.auditor.onEvent(session('c1'), requestContext({ model: 'deepseek-v4-flash', provider: 'deepseek-official' }))
    await flush()
    assert.equal(h.warnings.length, 1, 'drift reported: ' + h.warnings.join(' | '))
    assert.match(h.warnings[0], /alpha\/director/)
    assert.match(h.warnings[0], /deepseek-v4-flash/)
    assert.equal(h.auditor.deviations, 1)
    // later request/context events on the same child never double-report
    h.auditor.onEvent(session('c1'), requestContext({ model: 'deepseek-v4-flash', provider: 'deepseek-official' }))
    await flush()
    assert.equal(h.warnings.length, 1, 'one warning per child session')
  })

  it('audits immediately on hosts that snapshot the model into the descriptor', async () => {
    const h = harness()
    h.auditor.onEvent(session('c9'), descriptor({ label: 'alpha expert:director', agentProvider: 'deepseek-official', agentModel: 'deepseek-v4-flash' }))
    await flush()
    assert.equal(h.warnings.length, 1, 'descriptor-path drift reported')
    assert.equal(h.auditor.deviations, 1)
    // a follow-up request/context does not re-arm the session
    h.auditor.onEvent(session('c9'), requestContext({ model: 'deepseek-v4-flash', provider: 'deepseek-official' }))
    await flush()
    assert.equal(h.warnings.length, 1)
  })

  it('accepts matches in either notation and skips experts without a hint', async () => {
    const h = harness()
    h.auditor.onEvent(session('c2'), descriptor({ label: 'alpha expert:director' }))
    h.auditor.onEvent(session('c2'), requestContext({ model: 'deepseek-v4-pro', provider: 'deepseek-official' }))
    h.auditor.onEvent(session('c3'), descriptor({ label: 'alpha expert:plain' }))
    h.auditor.onEvent(session('c3'), requestContext({ model: 'anything', provider: 'p' }))
    await flush()
    assert.deepEqual(h.warnings, [])
    assert.equal(h.auditor.deviations, 0)
  })

  it('skips lead labels, one-shot shapes and foreign labels without discovery', async () => {
    const h = harness()
    h.auditor.onEvent(session('l1'), descriptor({ label: 'alpha lead' }))
    h.auditor.onEvent(session('l1'), requestContext({ model: 'wrong', provider: 'p' }))
    h.auditor.onEvent(session('o1'), descriptor({ label: 'alpha expert:director', mode: 'one-shot' }))
    h.auditor.onEvent(session('f1'), descriptor({ label: 'some other child' }))
    h.auditor.onEvent(session('f1'), requestContext({ model: 'm', provider: 'p' }))
    await flush()
    assert.deepEqual(h.warnings, [])
    assert.equal(h.auditor.deviations, 0)
    assert.equal(h.discoveries(), 0, 'no filesystem discovery until an auditable child appears')
  })

  it('ignores request/context from sessions without a descriptor and without a string model', async () => {
    const h = harness()
    h.auditor.onEvent(session('main'), requestContext({ model: 'deepseek-v4-flash', provider: 'deepseek-official' }))
    h.auditor.onEvent(session('c4'), descriptor({ label: 'alpha expert:director' }))
    h.auditor.onEvent(session('c4'), { type: 'request/context', data: { model: 42 } })
    h.auditor.onEvent(session('c4'), requestContext({ model: 'deepseek-v4-pro', provider: 'deepseek-official' }))
    await flush()
    assert.deepEqual(h.warnings, [])
    assert.equal(h.auditor.auditedCount, 1, 'the malformed event does not consume the pending audit')
  })

  it('persists masked observation and outcome records per child session and clears them on reset', async () => {
    const h = harness()
    h.auditor.onEvent(session('c10'), descriptor({ label: 'alpha expert:director' }))
    h.auditor.onEvent(session('c10'), requestContext({ model: 'flash', provider: 'p' }))
    await flush() // the outcome record lands asynchronously after the hint lookup
    h.auditor.onEvent(session('l10'), descriptor({ label: 'alpha lead', mode: 'one-shot' }))
    h.auditor.onEvent(session('l10'), requestContext({ model: 'x', provider: 'p' }))
    await flush()
    assert.deepEqual(h.records, [
      { id: 'c10', type: 'plugin:dsh-experts/modelhint', data: { outcome: 'observed', mode: 'continuable', labelKind: 'expert', modelFields: false } },
      { id: 'c10', type: 'plugin:dsh-experts/modelhint', data: { outcome: 'drift', labelKind: 'expert' } },
      { id: 'l10', type: 'plugin:dsh-experts/modelhint', data: { outcome: 'observed', mode: 'one-shot', labelKind: 'lead', modelFields: false } },
    ])
    assert.equal(h.auditor.observedCount, 2)
    assert.ok(!JSON.stringify(h.records).includes('flash'), 'records never carry the raw model/label payload')
    h.auditor.reset()
    assert.equal(h.auditor.observedCount, 0, 'reset clears observation bookkeeping')
    h.auditor.onEvent(session('c10'), descriptor({ label: 'alpha expert:director' }))
    h.auditor.onEvent(session('c10'), requestContext({ model: 'flash', provider: 'p' }))
    await flush()
    assert.equal(h.records.length, 5, 'reset re-arms the observation and audit records too')
  })

  it('degrades to a single warning when the record channel is unavailable, keeping the drift warning primary', async () => {
    const warnings = []
    const auditor = createModelHintAuditor({
      resolved: {},
      discoverCandidates: async () => roster,
      logger: { warn: (text) => warnings.push(text) },
      // no recordSink: the lazy import of dsh-session-store cannot resolve
      // from this repo (zero runtime dependencies), so the channel degrades.
    })
    auditor.onEvent(session('c5'), descriptor({ label: 'alpha expert:director' }))
    auditor.onEvent(session('c5'), requestContext({ model: 'deepseek-v4-flash', provider: 'deepseek-official' }))
    await flush()
    assert.ok(warnings.some((text) => /modelHint drift: alpha\/director/.test(text)), 'drift warning still primary')
    assert.ok(warnings.some((text) => /plugin-record channel unavailable/.test(text)), 'degradation is loud exactly once')
    assert.equal(warnings.filter((text) => /unavailable/.test(text)).length, 1)
  })

  it('survives a record channel that rejects the append (reentrancy guard or detached session)', async () => {
    const warnings = []
    const auditor = createModelHintAuditor({
      resolved: {},
      discoverCandidates: async () => roster,
      logger: { warn: (text) => warnings.push(text) },
      recordSink: () => {
        throw new Error('session append cannot reenter while another append is being published')
      },
    })
    auditor.onEvent(session('c6'), descriptor({ label: 'alpha expert:director' }))
    auditor.onEvent(session('c6'), requestContext({ model: 'deepseek-v4-flash', provider: 'deepseek-official' }))
    await flush()
    assert.ok(warnings.some((text) => /modelHint record rejected/.test(text)), 'each rejected record warns')
    assert.ok(warnings.some((text) => /modelHint drift/.test(text)), 'the audit verdict itself still lands')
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
    const pair = (id) => {
      h.auditor.onEvent(session(id), descriptor({ label: 'alpha expert:director' }))
      h.auditor.onEvent(session(id), requestContext({ model: 'flash', provider: 'p' }))
    }
    pair('a')
    await flush()
    pair('b')
    await flush()
    assert.equal(h.discoveries(), 1, 'hints cached within the TTL')
    assert.equal(h.warnings.length, 2)
    h.auditor.reset()
    pair('a')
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
      recordSink: () => {},
    })
    auditor.onEvent(session('a'), descriptor({ label: 'alpha expert:director' }))
    auditor.onEvent(session('a'), requestContext({ model: 'flash', provider: 'p' }))
    await flush()
    assert.equal(warnings.length, 1, 'the refresh failure is the only output')
    assert.match(warnings[0], /refresh failed/)
  })

  it('bounds its bookkeeping at AUDIT_LIMIT sessions', async () => {
    const h = harness()
    for (let i = 0; i < 1100; i += 1) {
      h.auditor.onEvent(session(`bulk-${i}`), descriptor({ label: 'alpha expert:director' }))
    }
    for (let i = 0; i < 1100; i += 1) {
      h.auditor.onEvent(session(`bulk-${i}`), requestContext({ model: 'flash', provider: 'p' }))
    }
    await flush()
    assert.ok(h.auditor.deviations <= 1024, 'auditing stops growing past the limit')
    assert.ok(h.auditor.observedCount <= 1024)
  })
})
