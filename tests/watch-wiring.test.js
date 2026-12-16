import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.js'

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
    workingDirectory: { get: () => undefined },
    llm: { stream: async function* () {} },
    logger: { warn() {} },
    on: () => () => {},
  }
  return { ctx, registrations, lifecycle, invalidations: () => invalidations }
}

// Watcher-only harness: every unrelated module stays off so a failure points at
// the M5-1 wiring, not at wiki/egress side effects.
const BASE = {
  includeDefaultRoots: false,
  includeBundledTeams: false,
  wikiEnabled: false,
  egressEnabled: false,
  teamWatchPollIntervalMs: 40,
  teamWatchDebounceMs: 10,
}

async function writeTeam(root, name) {
  const team = join(root, name)
  await mkdir(join(team, 'experts'), { recursive: true })
  const manifest = {
    name,
    description: 'wiring fixture',
    workflow: 'advice',
    experts: [{ id: 'director', role: 'coordinator', card: 'experts/director.md' }],
  }
  await writeFile(join(team, 'team.json'), JSON.stringify(manifest) + '\n')
  await writeFile(join(team, 'experts', 'director.md'), '# 专家：director（负责人）\n\n内容\n')
}

describe('apply: M5-1 hot reload wiring', () => {
  it('invalidates the catalog when a new team appears on disk', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-wire-'))
    try {
      const pack = fakeContext()
      apply(pack.ctx, { ...BASE, mentionEnabled: false, teamDirs: [root] })
      await sleep(150) // roots attached + poll baseline established
      assert.equal(pack.invalidations(), 0, 'steady state must not invalidate in a loop')

      await writeTeam(root, 'wired')
      const deadline = Date.now() + 6000
      while (pack.invalidations() === 0 && Date.now() < deadline) await sleep(30)
      assert.ok(pack.invalidations() > 0, 'a new team dir must reach SkillProviderControl.invalidate()')

      const listed = await pack.registrations[0].list({})
      const names = (Array.isArray(listed) ? listed : listed.candidates).map((c) => c.name)
      assert.ok(names.includes('experts-wired'), 'roster visible without restart: ' + names.join(','))
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('fans one change out to the mention lexicon and stops after disposal', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-wire2-'))
    try {
      const pack = fakeContext()
      apply(pack.ctx, { ...BASE, mentionEnabled: true, teamDirs: [root] })
      await sleep(150)
      await writeTeam(root, 'before')
      const deadline = Date.now() + 6000
      while (pack.invalidations() === 0 && Date.now() < deadline) await sleep(30)
      assert.ok(pack.invalidations() > 0, 'the mention injector shares the invalidation fan-out')

      const settled = pack.invalidations()
      pack.lifecycle.abort()
      await sleep(120)
      await writeTeam(root, 'after')
      await sleep(250)
      assert.equal(pack.invalidations(), settled, 'a disposed registration must stop watching')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('teamWatchEnabled=false never invalidates', async () => {
    const root = await mkdtemp(join(tmpdir(), 'dsh-wire3-'))
    try {
      const pack = fakeContext()
      apply(pack.ctx, { ...BASE, mentionEnabled: false, teamWatchEnabled: false, teamDirs: [root] })
      await writeTeam(root, 'quiet')
      await sleep(250)
      assert.equal(pack.invalidations(), 0, 'the switch must fully disable hot reload')
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })
})
