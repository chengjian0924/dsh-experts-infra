/**
 * M8 live-state overlay tests: disabledTeams / disabledExperts / teamEdits
 * flow from resolved config (or live settings view) through discovery,
 * candidate metadata, and skill loading.
 */

import assert from 'node:assert/strict'
import { describe, it, before, after } from 'node:test'
import { join } from 'node:path'
import { applyTeamOverlay } from '../src/overlay.js'
import { readTeamState, EMPTY_TEAM_STATE, unwrapLive } from '../src/config.js'
import { discoverTeams, loadTeam } from '../src/teams.js'
import { validateTeam } from '../src/manifest.js'
import { cleanup, tempDir, testConfig, writeTeam } from './helpers.js'

const BUNDLED_NAME = 'njcb-digital-banking'

function pluginErrorPattern(code) {
  return (error) => {
    assert.ok(error instanceof Error, 'expected an Error')
    assert.equal(error.code, code, `expected code ${code}, got ${error.code}: ${error.message}`)
    return true
  }
}

describe('readTeamState (live settings view → engine state)', () => {
  it('defaults to the empty state', () => {
    assert.deepEqual(readTeamState({}), EMPTY_TEAM_STATE)
    assert.deepEqual(EMPTY_TEAM_STATE, { disabledTeams: [], disabledExperts: [], teamEdits: [] })
  })

  it('accepts the three live keys and freezes the result', () => {
    const state = readTeamState({
      disabledTeams: ['demo-team'],
      disabledExperts: ['demo-team/coder'],
      teamEdits: [{ team: 'demo-team', description: '覆盖后' }],
    })
    assert.deepEqual(state, {
      disabledTeams: ['demo-team'],
      disabledExperts: ['demo-team/coder'],
      teamEdits: [{ team: 'demo-team', description: '覆盖后' }],
    })
    assert.throws(() => state.disabledTeams.push('another'), TypeError)
  })

  it('unwraps volatile live refs ({get}) from the settings service', () => {
    const live = { get: () => ['demo-team'] }
    const state = readTeamState({ disabledTeams: live })
    assert.deepEqual(state.disabledTeams, ['demo-team'])
  })

  it('rejects malformed live-key values loudly', () => {
    assert.throws(() => readTeamState({ disabledTeams: 'demo-team' }), pluginErrorPattern('INVALID_CONFIG'))
    assert.throws(() => readTeamState({ disabledExperts: ['no-slash'] }), pluginErrorPattern('INVALID_CONFIG'))
    assert.throws(() => readTeamState({ teamEdits: [{ team: 'x', experts: 'not-array' }] }), pluginErrorPattern('INVALID_CONFIG'))
  })
})

describe('applyTeamOverlay (validated manifest + state → effective manifest)', () => {
  let root
  let manifest
  before(async () => {
    root = await tempDir()
    await writeTeam(root)
    manifest = await validateTeam(join(root, 'demo-team'), { availableWorkflows: ['advice', 'review', 'develop'] })
  })
  after(async () => {
    await cleanup(root)
  })

  it('passes the manifest through untouched with no state', () => {
    const result = applyTeamOverlay(manifest, EMPTY_TEAM_STATE, null)
    assert.equal(result.manifest, manifest)
    assert.deepEqual(result.disabledRoster, [])
    assert.equal(result.edited, false)
  })

  it('overrides description/whenToUse via the team overlay, flags edited', () => {
    const result = applyTeamOverlay(manifest, EMPTY_TEAM_STATE, { team: 'demo-team', description: '新描述', whenToUse: '新时机' })
    assert.equal(result.manifest.description, '新描述')
    assert.equal(result.manifest.whenToUse, '新时机')
    assert.equal(result.edited, true)
  })

  it('filters disabled experts from the roster and trims their escalation rows', () => {
    const state = { ...EMPTY_TEAM_STATE, disabledExperts: ['demo-team/coder'] }
    const result = applyTeamOverlay(manifest, state, null)
    assert.equal(result.manifest.experts.length, 1)
    assert.equal(result.manifest.experts[0].id, 'lead')
    assert.deepEqual(result.manifest.escalations, [])
    assert.deepEqual(result.disabledRoster.map((e) => e.id), ['coder'])
    // 2026-12-18 user ruling: disabled entries carry their persona card so
    // display surfaces keep showing the Chinese title, never the raw id.
    assert.ok(result.disabledRoster[0].card.includes('测试专家卡片'),
      'disabled roster entry must carry the persona card text')
  })

  it('keeps escalation rows between surviving experts', () => {
    const manifest3 = {
      ...manifest,
      experts: [...manifest.experts, { id: 'extra', card: 'experts/extra.md' }],
      escalations: [...manifest.escalations, { from: 'extra', to: 'lead', when: 'x', priority: 'P2' }],
    }
    const state = { ...EMPTY_TEAM_STATE, disabledExperts: ['demo-team/coder'] }
    const result = applyTeamOverlay(manifest3, state, null)
    assert.deepEqual(result.manifest.escalations, [{ from: 'extra', to: 'lead', when: 'x', priority: 'P2' }])
  })

  it('overrides expert card text via the overlay experts list', () => {
    const overlay = { team: 'demo-team', experts: [{ id: 'coder', card: '# 新卡片\n\n新人设。\n' }] }
    const result = applyTeamOverlay(manifest, EMPTY_TEAM_STATE, overlay)
    assert.equal(result.manifest.cards.get('coder'), '# 新卡片\n\n新人设。\n')
    assert.equal(result.edited, true)
    // 2026-12-22 user ruling: overrides must be visible and reversible — the
    // effective manifest carries the overridden ids so roster/payload can flag them.
    assert.deepEqual(result.manifest.overriddenExperts, ['coder'])
    assert.ok(!('overriddenExperts' in applyTeamOverlay(manifest, EMPTY_TEAM_STATE, null).manifest),
      'a stock manifest carries no override marker')
    assert.ok(!('overriddenExperts' in applyTeamOverlay(manifest, EMPTY_TEAM_STATE, { team: 'demo-team', description: 'd' }).manifest),
      'a team-field-only overlay marks no expert')
  })

  it('marks disabled roster entries whose card is overridden', () => {
    const state = { ...EMPTY_TEAM_STATE, disabledExperts: ['demo-team/coder'] }
    const overlay = { team: 'demo-team', experts: [{ id: 'coder', card: '# 覆盖卡' }] }
    const result = applyTeamOverlay(manifest, state, overlay)
    assert.equal(result.disabledRoster.length, 1)
    assert.equal(result.disabledRoster[0].overridden, true)
    assert.equal(result.disabledRoster[0].card, '# 覆盖卡')
  })

  it('rejects disabling the coordinator', () => {
    assert.throws(
      () => applyTeamOverlay(manifest, { ...EMPTY_TEAM_STATE, disabledExperts: ['demo-team/lead'] }, null),
      pluginErrorPattern('INVALID_CONFIG'),
    )
  })

  it('rejects overlays naming unknown experts', () => {
    assert.throws(
      () => applyTeamOverlay(manifest, EMPTY_TEAM_STATE, { team: 'demo-team', experts: [{ id: 'ghost', card: 'x' }] }),
      pluginErrorPattern('INVALID_CONFIG'),
    )
  })

  it('rejects disabledExperts naming unknown experts', () => {
    assert.throws(
      () => applyTeamOverlay(manifest, { ...EMPTY_TEAM_STATE, disabledExperts: ['demo-team/ghost'] }, null),
      pluginErrorPattern('INVALID_CONFIG'),
    )
  })

  it('ignores disabledExpert keys scoped to other teams', () => {
    const result = applyTeamOverlay(manifest, { ...EMPTY_TEAM_STATE, disabledExperts: ['other-team/coder'] }, null)
    assert.equal(result.manifest.experts.length, 2)
  })
})

describe('discovery and loading under live state', () => {
  it('marks a disabled team in candidate metadata', async () => {
    const state = { ...EMPTY_TEAM_STATE, disabledTeams: [BUNDLED_NAME] }
    const candidates = await discoverTeams(testConfig({}), { teamState: () => state })
    const disabled = candidates.find((c) => c.name === 'experts-' + BUNDLED_NAME)
    assert.notEqual(disabled, undefined)
    assert.equal(disabled.metadata.disabled, true)
  })

  it('loadTeam returns undefined for a disabled bundled team', async () => {
    const resolved = testConfig({})
    const state = { ...EMPTY_TEAM_STATE, disabledTeams: [BUNDLED_NAME] }
    const candidates = await discoverTeams(resolved, { teamState: () => state })
    const njcb = candidates.find((c) => c.name === 'experts-' + BUNDLED_NAME)
    assert.notEqual(njcb, undefined)
    const loaded = await loadTeam(resolved, njcb, { teamState: () => state })
    assert.equal(loaded, undefined)
  })

  it('carries disabled-expert flags into candidate metadata', async () => {
    const state = {
      ...EMPTY_TEAM_STATE,
      disabledExperts: [BUNDLED_NAME + '/data-model'],
    }
    const candidates = await discoverTeams(testConfig({}), { teamState: () => state })
    const team = candidates.find((c) => c.name === 'experts-' + BUNDLED_NAME)
    assert.notEqual(team, undefined)
    assert.equal(team.metadata.disabled, undefined)
    assert.deepEqual(
      team.metadata.disabledExperts.map((e) => ({ id: e.id, role: e.role })),
      [{ id: 'data-model', role: 'specialist' }],
    )
    // The card travels along (payload contract, web.js): the panel renders
    // Chinese persona titles for disabled experts instead of falling back to id.
    assert.equal(typeof team.metadata.disabledExperts[0].card, 'string')
    assert.ok(team.metadata.disabledExperts[0].card.length > 0,
      'disabled expert metadata must carry the persona card')
  })

  it('a disabled expert disappears from the loaded skill body', async () => {
    const resolved = testConfig({})
    const state = { ...EMPTY_TEAM_STATE, disabledExperts: [BUNDLED_NAME + '/data-model'] }
    const candidates = await discoverTeams(resolved, { teamState: () => state })
    const njcb = candidates.find((c) => c.name === 'experts-' + BUNDLED_NAME)
    const loaded = await loadTeam(resolved, njcb, { teamState: () => state })
    assert.notEqual(loaded, undefined)
    // roster-table and escalation-matrix rows disappear; prose elsewhere
    // (e.g. the team's own description) may still name the expert.
    assert.ok(!/\|\s*data-model/.test(loaded.content), 'roster/escalation rows for the disabled expert must be gone')
    assert.ok(loaded.content.includes('general-admin'), 'surviving experts stay in the roster')
  })

  it('disabledExperts keys referencing unknown teams fail loud, not silent', async () => {
    const state = { ...EMPTY_TEAM_STATE, disabledExperts: ['ghost-team/coder'] }
    await assert.rejects(
      () => discoverTeams(testConfig({}), { teamState: () => state }),
      pluginErrorPattern('INVALID_CONFIG'),
    )
  })

  it('a stale disabledTeams entry is inert (renamed/removed team, no ambiguity)', async () => {
    const state = { ...EMPTY_TEAM_STATE, disabledTeams: ['ghost-team'] }
    const candidates = await discoverTeams(testConfig({}), { teamState: () => state })
    assert.ok(candidates.some((c) => c.name === 'experts-' + BUNDLED_NAME))
    assert.ok(candidates.every((c) => c.metadata?.disabled !== true))
  })
})

describe('unwrapLive (volatile ref helper)', () => {
  it('passes plain arrays and objects through', () => {
    assert.deepEqual(unwrapLive(['a']), ['a'])
    assert.equal(unwrapLive(undefined), undefined)
  })
  it('calls {get} refs', () => {
    assert.deepEqual(unwrapLive({ get: () => [1, 2] }), [1, 2])
  })
})
