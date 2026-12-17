import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.js'
import { bundledTeamsDir } from '../src/paths.js'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

function fakeContext() {
  const registrations = []
  const lifecycle = new AbortController()
  let invalidations = 0
  const ctx = {
    skills: {
      registerProvider(create) {
        const invalidate = () => {
          invalidations += 1
        }
        registrations.push(create({ signal: lifecycle.signal, invalidate }))
      },
    },
    llm: { stream: async function* () {} },
    logger: { warn() {} },
    on: () => () => {},
    // No webServer ever resolves in this harness, so the M7-1 panel bridge
    // stays dormant exactly like a headless profile.
    inject: () => () => {},
  }
  return { ctx, registrations, lifecycle, invalidations: () => invalidations }
}

// Watcher-only harness: every unrelated module stays off so a failure points at
// the M5-1 wiring, not at wiki/egress side effects. The bundled teams/ dir is
// the only watched root since custom channels were removed (2026-12-17).
const BASE = {
  wikiEnabled: false,
  egressEnabled: false,
  teamWatchPollIntervalMs: 40,
  teamWatchDebounceMs: 10,
}

/** Unique throwaway team name so a crashed run can never collide or ship. */
function fixtureName() {
  return `wire-fixture-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
}

async function writeBundledTeam(name) {
  const team = join(bundledTeamsDir(), name)
  await rm(team, { recursive: true, force: true }) // stale debris from a crashed run
  await mkdir(join(team, 'experts'), { recursive: true })
  const manifest = {
    name,
    description: 'watch wiring fixture (throwaway)',
    workflow: 'advice',
    experts: [{ id: 'director', role: 'coordinator', card: 'experts/director.md' }],
  }
  await writeFile(join(team, 'team.json'), JSON.stringify(manifest) + '\n')
  await writeFile(join(team, 'experts', 'director.md'), '# 专家：director（负责人）\n\n内容\n')
  return team
}

describe('apply: M5-1 hot reload wiring (bundled root)', () => {
  it('invalidates the catalog when a new team appears in the bundled root', async (t) => {
    const name = fixtureName()
    const pack = fakeContext()
    // Teardown order is load-bearing: abort FIRST so createTeamWatcher closes its
    // real fs.watch handles and the poll timer, only then unlink the fixture.
    // Windows refuses to remove a directory an open watcher still pins, and Node 22
    // on Windows does not treat `persistent: false` + unref() (src/watch.js:108/119/256)
    // as an exit edge: the win22 CI leg hung 9m42s right after this suite until
    // `timeout-minutes: 10` cancelled the run (runs 49745831647, 49748893218 —
    // identical fingerprint, tests/watch.test.js never printed a single line).
    t.after(async () => {
      pack.lifecycle.abort()
      await rm(join(bundledTeamsDir(), name), { recursive: true, force: true })
    })
    apply(pack.ctx, { ...BASE, mentionEnabled: false })
    await sleep(150) // roots attached + poll baseline established
    assert.equal(pack.invalidations(), 0, 'steady state must not invalidate in a loop')

    await writeBundledTeam(name)
    const deadline = Date.now() + 6000
    while (pack.invalidations() === 0 && Date.now() < deadline) await sleep(30)
    assert.ok(pack.invalidations() > 0, 'a new bundled team must reach SkillProviderControl.invalidate()')

    const listed = await pack.registrations[0].list({})
    const names = (Array.isArray(listed) ? listed : listed.candidates).map((c) => c.name)
    assert.ok(names.includes(`experts-${name}`), 'roster visible without restart: ' + names.join(','))
  })

  it('fans one change out to the mention lexicon and stops after disposal', async (t) => {
    const first = fixtureName()
    const second = fixtureName()
    const pack = fakeContext()
    t.after(async () => {
      pack.lifecycle.abort() // idempotent: the in-test abort already landed on close()
      await rm(join(bundledTeamsDir(), first), { recursive: true, force: true })
      await rm(join(bundledTeamsDir(), second), { recursive: true, force: true })
    })
    apply(pack.ctx, { ...BASE, mentionEnabled: true })
    await sleep(150)
    await writeBundledTeam(first)
    const deadline = Date.now() + 6000
    while (pack.invalidations() === 0 && Date.now() < deadline) await sleep(30)
    assert.ok(pack.invalidations() > 0, 'the mention injector shares the invalidation fan-out')

    const settled = pack.invalidations()
    pack.lifecycle.abort()
    await sleep(120)
    await writeBundledTeam(second)
    await sleep(250)
    assert.equal(pack.invalidations(), settled, 'a disposed registration must stop watching')
  })

  it('teamWatchEnabled=false never invalidates', async (t) => {
    const name = fixtureName()
    const pack = fakeContext()
    t.after(async () => {
      pack.lifecycle.abort() // nothing was attached with the switch off, but keep the shape uniform
      await rm(join(bundledTeamsDir(), name), { recursive: true, force: true })
    })
    apply(pack.ctx, { ...BASE, mentionEnabled: false, teamWatchEnabled: false })
    await writeBundledTeam(name)
    await sleep(250)
    assert.equal(pack.invalidations(), 0, 'the switch must fully disable hot reload')
  })
})
