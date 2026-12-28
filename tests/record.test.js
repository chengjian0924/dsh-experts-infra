/**
 * S17 record-channel resolution (src/record.js).
 *
 * The bare `@deepseek-ai/dsh-session-store` specifier is unresolvable for a plugin that
 * lives outside the host's node_modules tree — that is exactly how M3 went silent for a
 * week (2026-12-22..28 on this install). Under plain node `process.resourcesPath` is
 * undefined, so these tests drive the candidate list explicitly through the
 * `hostSessionStoreUrls` seam and keep the packaged-host path as pure code review.
 */
import { after, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { createRecordChannel, hostSessionStoreUrls, RECORD_NAMESPACE, SESSION_STORE_PACKAGE } from '../src/record.js'

const dir = await mkdtemp(join(tmpdir(), 'record-channel-'))
const pending = []
after(async () => { await Promise.all(pending) })

function stubModule(name, body) {
  const file = join(dir, `${name}.mjs`)
  const task = writeFile(file, body, 'utf8').then(() => pathToFileURL(file).href)
  pending.push(task)
  return task
}

async function settle(times = 8) {
  for (let i = 0; i < times; i += 1) await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('hostSessionStoreUrls', () => {
  it('is empty outside Electron (plain node runs must not try host paths)', () => {
    assert.deepEqual(hostSessionStoreUrls(undefined), [])
    assert.deepEqual(hostSessionStoreUrls(''), [])
    assert.deepEqual(hostSessionStoreUrls(42), [])
  })

  it('points at the packaged host tree', () => {
    const urls = hostSessionStoreUrls('/apps/DHS.app/Contents/Resources')
    assert.equal(urls.length, 2)
    // 绝对性是硬要求：少了 resourcesPath 前缀，join 出来是相对路径，
    // pathToFileURL 会按 cwd 拼出一个永远不存在的 URL（2026-12-28 首版就是这么漏的）。
    assert.equal(
      urls[0],
      'file:///apps/DHS.app/Contents/Resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-session-store/lib/index.js',
    )
    assert.ok(urls[1].startsWith('file:///apps/DHS.app/Contents/Resources/app.asar/node_modules/'), urls[1])
    assert.ok(urls.every((u) => !u.includes('file:///apps/DHS.app/Contents/Resources/app.asar/../')), 'no relative leakage')
  })
})

describe('createRecordChannel fallback', () => {
  it('uses a host candidate when the bare specifier cannot resolve', async () => {
    const url = await stubModule('sink-a', 'export const calls = []\nexport function appendPluginRecord(session, type, data) { calls.push({ id: session.header.id, type, data }) }\n')
    const warnings = []
    const record = createRecordChannel({ hostSessionStoreUrls: [url] }, { warn: (m) => warnings.push(m) }, 'wiki')
    const session = { header: { id: 'sess-1' } }
    record(session, `${RECORD_NAMESPACE}wiki`, { outcome: 'written' })
    await settle()
    const { calls } = await import(url)
    assert.equal(calls.length, 1)
    assert.equal(calls[0].type, 'plugin:dsh-experts/wiki')
    assert.deepEqual(calls[0].data, { outcome: 'written' })
    assert.equal(warnings.length, 0, 'a working fallback must stay quiet')
  })

  it('warns exactly once when every route fails, and never throws into the main turn', async () => {
    const warnings = []
    const record = createRecordChannel({ hostSessionStoreUrls: [] }, { warn: (m) => warnings.push(m) }, 'wiki')
    const session = { header: { id: 'sess-2' } }
    record(session, `${RECORD_NAMESPACE}wiki`, { outcome: 'written' })
    record(session, `${RECORD_NAMESPACE}collector`, { outcome: 'ok' })
    await settle()
    assert.equal(warnings.filter((m) => /plugin-record channel unavailable/.test(m)).length, 1)
  })

  it('skips silently for a detached session instead of faking a record', async () => {
    const warnings = []
    const record = createRecordChannel({ hostSessionStoreUrls: [] }, { warn: (m) => warnings.push(m) }, 'egress')
    record(undefined, `${RECORD_NAMESPACE}egress`, { tool: 'bash' })
    record(null, `${RECORD_NAMESPACE}egress`, { tool: 'bash' })
    await settle()
    assert.equal(warnings.length, 0)
  })

  it('prefers an injected recordSink over any import (host runs and tests alike)', async () => {
    const seen = []
    const record = createRecordChannel({ recordSink: (session, type, data) => seen.push({ session, type, data }) }, { warn() {} }, 'wiki')
    record({ header: { id: 's' } }, `${RECORD_NAMESPACE}wiki`, { outcome: 'failed' })
    await settle()
    assert.equal(seen.length, 1)
  })

  it('reports a candidate module that exports no appendPluginRecord as unavailable', async () => {
    const url = await stubModule('sink-empty', 'export const unrelated = true\n')
    const warnings = []
    const record = createRecordChannel({ hostSessionStoreUrls: [url] }, { warn: (m) => warnings.push(m) }, 'wiki')
    record({ header: { id: 'sess-3' } }, `${RECORD_NAMESPACE}wiki`, { outcome: 'written' })
    await settle()
    assert.equal(warnings.filter((m) => /plugin-record channel unavailable/.test(m)).length, 1)
  })
})
