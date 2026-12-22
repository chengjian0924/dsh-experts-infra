/**
 * Config-driven team overlays: expert disabling and persona-card edits.
 *
 * M8 (2026-12-18): the panel writes three live config keys (disabledTeams,
 * disabledExperts, teamEdits — see config.js). This module applies the
 * per-team slice of that state to a freshly validated manifest, producing the
 * effective manifest the skill body is composed from.
 *
 * Rules (fail loud, 红线 2):
 * - disabledExperts entries must reference an existing specialist; disabling
 *   the coordinator is rejected (a team must keep exactly one).
 * - teamEdits expert overlays must reference existing experts; the card
 *   text follows the manifest card limits (already enforced in config.js).
 * - Escalation rows whose from/to expert was removed are dropped together
 *   with the expert, keeping the matrix internally consistent.
 */

import { pluginError } from './errors.js'

/**
 * @typedef {Object} TeamOverlayResult
 * @property {object} manifest effective manifest for composition
 * @property {ReadonlyArray<{id: string, role: string, card: string, modelHint?: string}>} disabledRoster
 *           removed experts, preserved for the panel's disabled section (the
 *           persona card travels along so the display layer stays Chinese-first)
 * @property {boolean} edited whether a teamEdits overlay applied to this team
 */

/**
 * Apply the team-scoped slice of live team state to a validated manifest.
 * @param {object} manifest output of validateTeam()
 * @param {{disabledTeams: readonly string[], disabledExperts: readonly string[], teamEdits: readonly object[]}} state
 *        live snapshot from readTeamState()
 * @param {object | null} overlay this team's teamEdits entry, if any
 * @returns {TeamOverlayResult}
 */
export function applyTeamOverlay(manifest, state, overlay) {
  const prefix = `${manifest.name}/`
  const disabledIds = new Set(
    state.disabledExperts.filter((key) => key.startsWith(prefix)).map((key) => key.slice(prefix.length)),
  )
  if (disabledIds.size === 0 && overlay === null) {
    return { manifest, disabledRoster: Object.freeze([]), edited: false }
  }

  const byId = new Map(manifest.experts.map((expert) => [expert.id, expert]))
  for (const id of disabledIds) {
    const expert = byId.get(id)
    if (expert === undefined) {
      throw pluginError(
        `dsh-experts: disabledExperts references unknown expert "${id}" in team "${manifest.name}"`,
        'INVALID_CONFIG',
      )
    }
    if (expert.role === 'coordinator') {
      throw pluginError(
        `dsh-experts: disabledExperts cannot disable the coordinator of team "${manifest.name}" (expert "${id}")`,
        'INVALID_CONFIG',
      )
    }
  }

 const cards = new Map(manifest.cards)
 // Ids whose persona cards are config overrides masking the file cards
 // (2026-12-22 user ruling: overrides must be visible and reversible from
 // the panel — this list feeds the additive `overridden` roster flag).
 const overridden = []
 if (overlay !== null && Array.isArray(overlay.experts)) {
   for (const edit of overlay.experts) {
     const expert = byId.get(edit.id)
     if (expert === undefined) {
       throw pluginError(
         `dsh-experts: teamEdits references unknown expert "${edit.id}" in team "${manifest.name}"`,
         'INVALID_CONFIG',
       )
     }
     cards.set(edit.id, edit.card)
     overridden.push(edit.id)
   }
 }

  const survivors = manifest.experts.filter((expert) => !disabledIds.has(expert.id))
  const disabledRoster = manifest.experts
    .filter((expert) => disabledIds.has(expert.id))
    .map((expert) => Object.freeze({
     id: expert.id,
     role: expert.role,
     ...(expert.modelHint === undefined ? {} : { modelHint: expert.modelHint }),
     ...(overridden.includes(expert.id) ? { overridden: true } : {}),
     // 2026-12-18 user ruling: disabled experts must keep showing their
     // persona title/excerpt everywhere (panel grid + detail modal), never
     // degrade to the raw id. The overlay-edited card text (if any) wins.
     card: cards.get(expert.id) ?? '',
   }))
  const survivorsIds = new Set(survivors.map((expert) => expert.id))
  const escalations = manifest.escalations.filter((esc) => survivorsIds.has(esc.from) && survivorsIds.has(esc.to))

 const effective = Object.freeze({
   ...manifest,
   ...(overlay?.description === undefined ? {} : { description: overlay.description }),
   ...(overlay?.whenToUse === undefined ? {} : { whenToUse: overlay.whenToUse }),
   // Additive; absent when no card override applies (old consumers unaffected).
   ...(overridden.length === 0 ? {} : { overriddenExperts: Object.freeze([...overridden]) }),
   experts: Object.freeze(survivors),
   cards,
   escalations: Object.freeze(escalations),
 })
  return { manifest: effective, disabledRoster: Object.freeze(disabledRoster), edited: overlay !== null }
}
