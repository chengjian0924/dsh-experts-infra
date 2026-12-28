import assert from 'node:assert/strict'
import { describe, it, before, after } from 'node:test'
import { join } from 'node:path'
import { discoverTeams, loadTeam, dedupeBundledTeams } from '../src/teams.js'
import { bundledTeamsDir } from '../src/paths.js'
import { CARD_TEXT, cleanup, tempDir, testConfig, writeTeam } from './helpers.js'

describe('discoverTeams', () => {
  let root

  before(async () => {
    root = await tempDir()
  })
  after(async () => {
    await cleanup(root)
  })

  it('discovers only the bundled teams at rank 600 with source bundled', async () => {
    const candidates = await discoverTeams(testConfig(), {})
    const bundled = candidates.find((c) => c.name === 'experts-njcb-digital-banking')
    assert.notEqual(bundled, undefined, 'the shipped njcb team is discovered')
    assert.equal(bundled.rank, 600)
    assert.equal(bundled.source, 'bundled')
    assert.equal(bundled.locator.teamDir, join(bundledTeamsDir(), 'njcb-digital-banking'))
    for (const candidate of candidates) {
      assert.equal(candidate.source, 'bundled', 'no non-bundled layer exists anymore')
      assert.equal(candidate.rank, 600)
    }
  })

  it('returns candidates with the registry contract shape', async () => {
    const candidates = await discoverTeams(testConfig(), {})
    const candidate = candidates.find((c) => c.name === 'experts-njcb-digital-banking')
    assert.equal(typeof candidate.description, 'string')
    // 规则 1：团队只能由用户显式调用（斜杠 / @ 注入），模型不能自己选中专家团。
    assert.deepEqual(candidate.invocation, { modelInvocable: false, userInvocable: true })
    assert.equal(candidate.provider, 'dsh-experts')
    assert.equal(typeof candidate.locator.teamDir, 'string')
    assert.ok(Array.isArray(candidate.metadata.experts))
    assert.equal(typeof candidate.metadata.coordinator, 'string')
    assert.equal(typeof candidate.metadata.workflow, 'string')
    assert.equal(candidate.resourceBase.kind, 'directory')
  })

  it('registers one on-demand body per role, never advertised as a team', async () => {
    const candidates = await discoverTeams(testConfig(), {})
    const team = candidates.find((c) => c.name === 'experts-njcb-digital-banking')
    assert.equal(team.metadata.internal, undefined, 'the team itself is not an internal part')
    const internals = candidates.filter((c) => c.metadata.internal === true)
    assert.ok(internals.length >= 3, `expected coordinator + persona + collector bodies, got ${internals.length}`)
    const ids = internals.map((c) => c.metadata.expertId).filter(Boolean)
    assert.ok(ids.includes('director'), 'the coordinator has its own body')
    for (const part of internals) {
      // src/wiki.js slices `experts-` to resolve a load marker's team: a part named
      // `experts-…` would be archived under a team id like "njcb…-ai-innovation".
      assert.ok(!part.name.startsWith('experts-'), `internal body must not impersonate a team: ${part.name}`)
      assert.deepEqual(part.invocation, { modelInvocable: true, userInvocable: false },
        'parts are loadable by name from a dispatched child, not user-invocable')
      assert.equal(part.metadata.team, 'njcb-digital-banking')
      assert.equal(part.locator.teamDir, team.locator.teamDir)
      assert.ok(['coordinator', 'persona', 'collector'].includes(part.locator.variant), part.locator.variant)
    }
    const persona = internals.find((c) => c.locator.variant === 'persona')
    assert.equal(persona.name, `specialist-njcb-digital-banking-${persona.metadata.expertId}`)
  })

  it('internal bodies stay out of the user-facing team enumeration', async () => {
    const candidates = await discoverTeams(testConfig(), {})
    assert.deepEqual(
      candidates.filter((c) => !c.metadata.internal).map((c) => c.name),
      ['experts-njcb-digital-banking'],
    )
  })

  it('teamRoots enumerates exactly one fixed bundled root (cwd param ignored)', async () => {
    const { teamRoots } = await import('../src/teams.js')
    const roots = teamRoots()
    assert.deepEqual(roots.map((r) => ({ source: r.source, rank: r.rank })), [{ source: 'bundled', rank: 600 }])
    assert.equal(roots[0].path, bundledTeamsDir())
    const withCwd = teamRoots()
    assert.deepEqual(withCwd, roots)
  })

  it('dedupeBundledTeams: same name in one layer fails loud with both paths', () => {
    assert.throws(
      () =>
        dedupeBundledTeams([
          { name: 'demo-team', team: { teamDir: '/pkg/teams/a' } },
          { name: 'demo-team', team: { teamDir: '/pkg/teams/b' } },
        ]),
      (error) =>
        error.code === 'INVALID_TEAM' &&
        error.message.includes('/pkg/teams/a') &&
        error.message.includes('/pkg/teams/b'),
    )
  })

  it('dedupeBundledTeams: distinct names map through unchanged', () => {
    const byName = dedupeBundledTeams([
      { name: 'a', team: { teamDir: '/pkg/teams/a' } },
      { name: 'b', team: { teamDir: '/pkg/teams/b' } },
    ])
    assert.deepEqual([...byName.keys()].sort(), ['a', 'b'])
  })

  it('an aborted signal yields an incomplete observation', async () => {
    const controller = new AbortController()
    controller.abort()
    const result = await discoverTeams(testConfig(), { signal: controller.signal })
    assert.equal(result.complete, false)
    assert.deepEqual(result.candidates, [])
  })
})

describe('loadTeam', () => {
  it('composes a full definition for a synthetic candidate locator', async () => {
    const userRoot = await tempDir()
    try {
      await writeTeam(userRoot)
      const candidate = { locator: { teamDir: join(userRoot, 'demo-team'), source: 'bundled', rank: 600 } }
      const definition = await loadTeam(testConfig(), candidate, {})
      assert.equal(definition.name, 'experts-demo-team')
      assert.equal(typeof definition.content, 'string')
      assert.ok(definition.content.length > 200)
      assert.ok(definition.content.includes('# 专家团：demo-team'))
    } finally {
      await cleanup(userRoot)
    }
  })

  it('carries modelHint into expertRoster for the M5-2 auditor (additive field)', async () => {
    const userRoot = await tempDir()
    try {
      await writeTeam(userRoot, {
        experts: [
          { id: 'lead', role: 'coordinator', card: 'experts/lead.md', modelHint: 'deepseek-chat' },
          { id: 'coder', card: 'experts/coder.md' },
        ],
      })
      const candidate = { locator: { teamDir: join(userRoot, 'demo-team'), source: 'bundled', rank: 600 } }
      const definition = await loadTeam(testConfig(), candidate, {})
      const roster = definition.metadata.expertRoster
      assert.equal(roster.length, 2)
      assert.deepEqual(roster.map((expert) => expert.id), ['lead', 'coder'], 'roster keeps declaration order')
      assert.equal(roster[0].modelHint, 'deepseek-chat')
      assert.ok(!('modelHint' in roster[1]), 'modelHint is present only when the roster declares it')
      assert.equal(roster[0].role, 'coordinator')
      assert.equal(roster[1].role, 'specialist', 'an omitted role normalizes to specialist')
      assert.equal(roster[0].card, CARD_TEXT, 'card text preserved verbatim')
    } finally {
      await cleanup(userRoot)
    }
  })

  it('rejects a candidate without a provider locator', async () => {
    await assert.rejects(
      () => loadTeam(testConfig(), { name: 'experts-x' }, {}),
      (error) => error.code === 'INVALID_CONFIG',
    )
  })

  // 2026-12-22: teamEdits card overrides mask the file cards — list and get
  // must both mark the roster entry so the panel can show chip + restore.
  it('flags teamEdits-overridden experts in expertRoster (list + loadTeam)', async () => {
    const teamState = () => ({
      disabledTeams: [],
      disabledExperts: [],
      teamEdits: [{ team: 'njcb-digital-banking', experts: [{ id: 'data-model', card: '# 覆盖卡' }] }],
    })
    const resolved = testConfig()
    const candidates = await discoverTeams(resolved, { teamState })
    const team = candidates.find((c) => c.name === 'experts-njcb-digital-banking')
    const roster = team.metadata.expertRoster
    assert.equal(roster.find((e) => e.id === 'data-model').overridden, true)
    assert.ok(!('overridden' in roster.find((e) => e.id === 'general-admin')), 'file-sourced card has no marker')
    const definition = await loadTeam(resolved, team, { teamState })
    assert.equal(definition.metadata.expertRoster.find((e) => e.id === 'data-model').overridden, true)
    assert.ok(!('overridden' in definition.metadata.expertRoster.find((e) => e.id === 'general-admin')))
  })



  it('returns undefined when the caller already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const definition = await loadTeam(testConfig(), { locator: { teamDir: 'whatever' } }, { signal: controller.signal })
    assert.equal(definition, undefined)
  })
})
