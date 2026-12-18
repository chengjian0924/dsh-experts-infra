/**
 * Host config-schema bridge for the three live team-state keys.
 *
 * The settings forms service only renders fields whose schema node is marked
 * volatile (`@deepseek-ai/dsh-settings/src/schema.ts` volatileForm), and
 * volatile values arrive in `apply(ctx, config)` as cosmokit live refs
 * (`{ get() }`) once the loader has run `Config()` — both verified against the
 * installed host (see docs/seams.md 接点台账).
 *
 * `Config` is therefore declared on the host's schemastery when it can be
 * resolved, and exported as `undefined` otherwise: a host without schemastery
 * keeps loading the plugin with plain-object config (config.js unwraps nothing,
 * the panel degrades to read-only).
 */

import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Candidate locations for the host's schemastery build, most specific first:
 * 1. ordinary package resolution from this plugin (installed profiles);
 * 2. `<dshHome>/profiles/node_modules/...` (GUI default profile);
 * 3. any `<dshHome>/profiles/<name>/node_modules/...` (multi-profile hosts,
 *    including linked development profiles).
 */
function schemasteryCandidates() {
  const candidates = []
  try {
    candidates.push(createRequire(import.meta.url).resolve('@deepseek-ai/schemastery'))
  } catch {
    // not installed as a package neighbor; fall through to profile lookup
  }
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const profilesRoot = join(dshHome, 'profiles')
  candidates.push(
    join(profilesRoot, 'node_modules', '@deepseek-ai', 'schemastery', 'lib', 'index.cjs'),
  )
  try {
    for (const entry of readdirSync(profilesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      candidates.push(
        join(profilesRoot, entry.name, 'node_modules', '@deepseek-ai', 'schemastery', 'lib', 'index.cjs'),
      )
    }
  } catch {
    // no profiles directory (headless hosts) — the first candidates decide
  }
  return candidates.filter((path, index) => candidates.indexOf(path) === index)
}

/** @returns {Function | undefined} the schemastery factory when loadable */
function loadHostSchemastery() {
  for (const candidate of schemasteryCandidates()) {
    if (!existsSync(candidate)) continue
    try {
      const mod = createRequire(import.meta.url)(candidate)
      const factory = typeof mod === 'function' ? mod : typeof mod?.default === 'function' ? mod.default : undefined
      if (factory === undefined) continue
      // The volatile marker (node.meta.volatile, read by the host settings
      // forms) must exist; older builds (e.g. 3.18.2 in some profile layers)
      // cannot power the live keys, so the search continues past them.
      const probe = factory.object({})
      if (probe === undefined || probe === null || typeof probe.volatile !== 'function') continue
      return factory
    } catch {
      // unreadable or incompatible build — try the next candidate
    }
  }
  return undefined
}

const z = loadHostSchemastery()

/**
 * Live team-state schema. Only the three new keys are declared: schemastery
 * keeps undeclared keys verbatim (verified 2026-12-18), so the 28 legacy
 * config keys pass through untouched. Volatile + default([]) means `get()`
 * returns `[]` while the value is unset. Nested fields are optional by
 * omission (no `.required()`), matching the overlay validator in config.js.
 */
export const Config = z === undefined ? undefined : z.object({
  disabledTeams: z.array(z.string()).default([]).volatile(),
  disabledExperts: z.array(z.string()).default([]).volatile(),
  teamEdits: z.array(z.object({
    team: z.string(),
    description: z.string(),
    whenToUse: z.string(),
    experts: z.array(z.object({
      id: z.string(),
      card: z.string(),
    })),
  })).default([]).volatile(),
})

/** Whether live settings forms are available in this host. */
export function hasLiveConfig() {
  return Config !== undefined
}
