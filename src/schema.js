/**
 * Host config-schema bridge for the live keys: the three team-state arrays
 * (disabledTeams / disabledExperts / teamEdits) plus the M12 collector toggle
 * (collectorEnabled). Only fields declared here as volatile are writable from
 * the settings panel (seam S13).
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
 *
 * The host build must be pulled in through the ESM loader (`await import`),
 * never through `require(schemastery/lib/index.cjs)`: the CJS build requires
 * `@deepseek-ai/cosmokit`, a pure-ESM package, and Node's require(esm) bridge
 * hard-fails with ERR_REQUIRE_ASYNC_MODULE whenever that module is mid-load in
 * the host's startup ESM graph (the 2026-12-18 read-only-panel incident: every
 * restart raced the bridge and the panel came up read-only). An ESM import
 * shares the host's module graph, so the loader simply waits for the in-flight
 * dependencies instead of throwing. The probe therefore runs asynchronously at
 * module evaluation (top-level await).
 */

import { createRequire } from 'node:module'
import { existsSync, readdirSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { homedir } from 'node:os'
import { join } from 'node:path'

/**
 * Probe report for the host-side diagnostics surface (web.js exposes it on
 * the teams payload). Records every candidate the loader considered and
 * why it was accepted or skipped, so a host where `Config` resolved to
 * `undefined` can say so precisely instead of degrading silently.
 */
const probe = { dshHome: null, candidates: [], loaded: null }

/**
 * Candidate locations for the host's schemastery build, most specific first:
 * 1. ordinary package resolution from this plugin (installed profiles);
 * 2. `<dshHome>/profiles/node_modules/...` (GUI default profile);
 * 3. any `<dshHome>/profiles/<name>/node_modules/...` (multi-profile hosts,
 *    including linked development profiles).
 * Within each location the ESM build (`lib/index.mjs`) is probed first and the
 * CJS build only as a fallback for hosts that ship no `.mjs`.
 */
function schemasteryCandidates() {
  const candidates = []
  /** ESM sibling of a CJS entry path (identity when not a .cjs path). */
  const esmTwin = (path) => path.replace(/\.cjs$/, '.mjs')
  try {
    const resolved = createRequire(import.meta.url).resolve('@deepseek-ai/schemastery')
    candidates.push(esmTwin(resolved), resolved)
  } catch {
    // not installed as a package neighbor; fall through to profile lookup
  }
  const dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  const profilesRoot = join(dshHome, 'profiles')
  const layer = (...parts) => join(profilesRoot, ...parts, '@deepseek-ai', 'schemastery', 'lib', 'index.mjs')
  candidates.push(layer('node_modules'))
  try {
    for (const entry of readdirSync(profilesRoot, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) continue
      candidates.push(layer(entry.name, 'node_modules'))
    }
  } catch {
    // no profiles directory (headless hosts) — the first candidates decide
  }
  // CJS fallbacks trail every ESM probe so hosts without an .mjs build still
  // resolve (accepting the require-bridge race there is better than no Config).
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
    // same reason as above
  }
  return candidates.filter((path, index) => candidates.indexOf(path) === index)
}

/** @returns {Function | undefined} the schemastery factory when loadable */
async function loadHostSchemastery() {
  probe.dshHome = process.env.DSH_HOME?.trim() || join(homedir(), '.dsh')
  for (const candidate of schemasteryCandidates()) {
    if (!existsSync(candidate)) {
      probe.candidates.push({ path: candidate, outcome: 'missing' })
      continue
    }
    const entry = { path: candidate, outcome: 'load-failed' }
    probe.candidates.push(entry)
    try {
      // ESM import for both builds: importing a .cjs path yields its
      // module.exports on `default`, which the pick below already handles.
      const mod = await import(pathToFileURL(candidate).href)
      const factory = typeof mod === 'function' ? mod
        : typeof mod?.default === 'function' ? mod.default
        : typeof mod?.object === 'function' ? mod
        : undefined
      if (factory === undefined) {
        entry.outcome = 'not-a-factory'
        continue
      }
      // The volatile marker (node.meta.volatile, read by the host settings
      // forms) must exist; older builds (e.g. 3.18.2 in some profile layers)
      // cannot power the live keys, so the search continues past them.
      const volatileCheck = factory.object({})
      if (volatileCheck === undefined || volatileCheck === null || typeof volatileCheck.volatile !== 'function') {
        entry.outcome = 'no-volatile-support'
        continue
      }
      entry.outcome = 'loaded'
      probe.loaded = candidate
      return factory
    } catch (error) {
      // Unreadable or incompatible build — try the next candidate, but keep
      // the failure text: the panel diagnostics surface must let a user
      // locate the cause in one read (宪法红线 2, 2026-12-18 desktop
      // load-failed incident: outcome alone never said why).
      entry.error = `${error?.name ?? 'Error'}: ${String(error?.message ?? error).slice(0, 200)}`
    }
  }
  return undefined
}

// Top-level await: the plugin's module evaluation finishes only once the host
// build has been (or definitively was not) found — see the header note on why
// this must go through the ESM loader.
const z = await loadHostSchemastery()

/**
 * Live schema. Only these keys are declared: schemastery keeps undeclared
 * keys verbatim (verified 2026-12-18), so the 28 legacy
 * config keys pass through untouched. Volatile + default([]) means `get()`
 * returns `[]` while the value is unset. Nested fields are optional by
 * omission (no `.required()`), matching the overlay validator in config.js.
 */
export const Config = z === undefined ? undefined : z.object({
  disabledTeams: z.array(z.string()).default([]).volatile(),
  disabledExperts: z.array(z.string()).default([]).volatile(),
  // M12: the experts-kb collector master switch lives in the panel ops bar.
  // Volatile so the panel can flip it without a restart; config.js re-reads
  // the live ref at every compose (teams.js liveCollectorEnabled), including
  // the wikiSink=mnemon precondition check that apply-time validation cannot
  // cover for a later flip.
  collectorEnabled: z.boolean().default(false).volatile(),
  // M3 纪要路由（2026-12-29）：声明为 volatile，钉死 `provider/model` 或改回 `follow`
  // 在设置页写完即生效（宿主 fiber 重解析配置）——换一次路由不该再重启一轮宿主。
  wikiModel: z.string().default('follow').volatile(),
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

/**
 * @returns {object} a detached copy of the schemastery probe report:
 *   `dshHome` the home the search used, `candidates` one `{path, outcome}`
 *   row per candidate (outcome ∈ missing | load-failed | not-a-factory |
 *   no-volatile-support | loaded; load-failed rows carry an `error` text),
 *   and `loaded` the winning path or null.
 */
export function schemasteryProbe() {
  return JSON.parse(JSON.stringify(probe))
}
