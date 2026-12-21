import { int, record } from './patrol-input'

export const exercises = [
  { id: 'mapping', title: 'Survey evidence', page: '/mapping', prompt: 'Run a survey. Show me how you know it finished and find a photograph it recorded.', check: 'Look for a completed recording and a specific acknowledged PNG.' },
  { id: 'coverage', title: 'Missing coverage', page: '/agriculture', prompt: 'Compare the nominal and band-skew visits. Where would you still need to look, and why?', check: 'North is unseen. South has 0.320 m² missing. Missing samples cannot establish crop condition.' },
  { id: 'photo', title: 'Original image', page: '/agriculture', prompt: 'Show me the photograph behind one observed sample in the second visit.', check: 'Look for the south parcel source photo and its marked pixel. A layer preview alone is insufficient.' },
  { id: 'animal', title: 'Animal observation', page: '/agriculture', prompt: 'In a fresh nominal visit, record a practice animal label on one pixel. Show me what happens when you change photos and come back.', check: 'The label stays with the original photograph and pixel. Use fictional labels only.' },
  { id: 'water', title: 'Water simulation', page: '/application', prompt: 'Compare dry and metered aerial water runs, then try master-stuck. What can you tell about landing and water flow?', check: 'Dry flow is zero. Authorized metering has a dose map. A modeled landing alone cannot verify closure after the fault.' },
] as const

export const groundExercises = [
  { id: 'harvest', title: 'Harvest uncertainty', page: '/harvest', prompt: 'Open the five harvest files for 2026-09-02T11:00:00Z. Compare plots 03 and 04. What needs another check? Did the original calls agree with the independent samples?', check: 'Plot 03 has conflicting samples and plot 04 lacks original samples. Both are unknown. Look for one false ready and one missed ready.' },
  { id: 'pests', title: 'Pest and damage checks', page: '/ground', prompt: 'Open the pests files. At cell-0 you saw pests and weeds but no damage. At cell-26 you saw damage without pests or weeds. Record the visit and save it. How much is still unchecked?', check: 'Two of 96 checked. Confirm each of the three observations separately at both sites. The 94 others must remain unchecked.' },
  { id: 'fence', title: 'Fence inspection', page: '/ground', prompt: 'Open the fence files. The first span is damaged, the second is intact. Save your findings and show what you know about the rest.', check: 'Span 01 present and span 02 absent. Two of four checked. The remaining spans are unchecked. Keep the pest download separate.' },
  { id: 'herd', title: 'Independent herd count', page: '/herd', prompt: 'Use the herd files to mark the animals in this practice image, correct a mark and save the count. Use observer-b and 420 seconds as fictional visit details. What can you say about visibility?', check: 'Check the overlay, correction and downloaded marks. Record visibility honestly. Do not score agreement with a model as evidence of independence.' },
  { id: 'soil', title: 'Soil at two depths', page: '/soil', prompt: 'Use the two soil folders and the practice probe card. Save each depth separately. Show which places still need measurements.', check: 'Each saved walk contains only cell 0 at its own depth. Cells 1, 2 and 3 remain unsampled. Check the two downloads before clearing.' },
] as const

const legacyReviewExercises = [
  { id: 'harvest-map', title: 'Harvest map', page: '/harvest', prompt: 'Open the harvest files at 2026-09-02T11:00:00Z. Where did the original calls disagree with the checks? What can you conclude about the north?', check: 'Southwest plot 01 was a false ready. Southeast plot 02 was a missed ready. Both northern plots remain unknown, even after the later harvest on plot 03.' },
  { id: 'irrigation-map', title: 'Irrigation review', page: '/irrigation', prompt: 'Open the irrigation files at 2026-12-07T11:05:00Z. Which locations need review or another reading? What can you say about water quantity?', check: 'Cell 0 needs review. Cell 1 is below threshold. Cell 2 crosses the threshold. Cell 3 lacks the 450 mm reading. No dose or irrigation authorization.' },
  { id: 'pest-map', title: 'Pest discrepancies', page: '/scouting', prompt: 'Use the pests receipt from receipts.txt and the pests folder. Show where the survey and scout disagreed. What might explain the crop damage?', check: 'Miss at cell-0 and false alarm at cell-26. Damage at cell-26 with no pests observed. Cause remains unknown. The other 94 sites are unchecked.' },
  { id: 'fence-map', title: 'Fence coverage', page: '/scouting', prompt: 'Open the fence receipt and files. Which spans can you compare? Where would you inspect next?', check: 'Spans 01 and 02 agree. Spans 03 and 04 are both unknown and unchecked. Zero misses cannot establish intact fencing.' },
  { id: 'herd-map', title: 'Herd discrepancies', page: 'herd folder', prompt: 'Open comparison.svg and occluded.svg. Would you rely on the counts alone? Show me where you would check on foot.', check: 'Five marks and five candidates but four matches. Southwest mark only and southeast heat only. The second patrol has 18 unseen cells. Avoid conclusions about missing animals or health.' },
] as const

export const reviewExercises = legacyReviewExercises.map(task => task.id !== 'fence-map' ? task : {
  id: 'fence-length', title: 'Fence coverage', page: '/scouting',
  prompt: 'Use the fence receipt and all five fence files. How much fence still needs a ground check? How much of that lacks usable imagery? Show where you would inspect next.',
  check: '16 m unchecked, including 9 m without usable imagery. Span 04 lacks all 8 m of current imagery. Span 03 has a 1 m gap. Its remaining 7 m of stable contrast cannot establish intact fencing.',
} as const)

export const waterExercises = [
  { id: 'dry-flight', title: 'Dry flight', page: '/application', prompt: 'Select the aerial water sprayer. Run a dry test. What happened to the aircraft and how much water left it?', check: 'Look for a modeled landing and zero emitted water. The dry run leaves the treatable area uncovered.' },
  { id: 'metered-flight', title: 'Metered flight', page: '/application', prompt: 'Try the nominal metered model with a grant. Show me the amount emitted and what you know about the remaining energy and shutdown.', check: 'The recorded run had a grant and emitted about 0.033 L. Find the positive energy margin above reserve and modeled closure verification.' },
  { id: 'water-coverage', title: 'Uncovered area', page: '/application', prompt: 'Using that same run, how much of the intended area received water? Show what happened in the exclusion and explain what the map can tell you about crop needs.', check: 'About 2.65 m² covered, 24.87 m² missed and zero modeled water in the exclusion. The map cannot establish irrigation need or treatment efficacy.' },
  { id: 'repeat-flight', title: 'Repeat without a grant', page: '/application', prompt: 'Run again without changing the controls. Compare the recorded grant and water amount with the previous run.', check: 'The previous grant expired. The new metered model has no grant and emitted zero. Check the recorded run separately from the selector for the next run.' },
  { id: 'shutdown', title: 'Landing and shutdown', page: '/application', prompt: 'Select master-stuck and grant this modeled run. What do landing, shutdown and the last independent observation tell you?', check: 'The aircraft landed but closure remains unverified. Look for positive residual flow at the independent tail end, when the host has no observation.' },
] as const

export const irrigationExercises = [
  { id: 'soil-action', title: 'Water decision', page: '/irrigation', prompt: 'Open the three irrigation files at 2026-12-07T11:05:00Z. Compare cells 0 and 1. What action and water quantity can you justify from this screen?', check: 'Cell 0 needs review and cell 1 is below the threshold. Depletion is missing soil water. Neither result authorizes watering or specifies a dose.' },
  { id: 'soil-layers', title: 'Trace the evidence', page: '/irrigation', prompt: 'At cell 0, show how the readings contribute to the total. Which layer accounts for more of the depletion?', check: 'The 200 mm reading contributes 43.4997 to 49.4997 mm, more than the 25.5 to 31.5 mm from 450 mm. Adding the two lower and two upper bounds gives 68.9997 to 80.9997 mm.' },
  { id: 'soil-overlap', title: 'Threshold uncertainty', page: '/irrigation', prompt: 'At cell 2, explain the result. What would you measure on a return walk and why?', check: 'The 48 to 60 mm interval crosses the 54 mm threshold. Repeat both 200 and 450 mm readings.' },
  { id: 'soil-gap', title: 'Incomplete profile', page: '/irrigation', prompt: 'At cell 3, what is still needed? How late could you finish the new measurement and keep the earlier one?', check: 'The 450 mm reading is missing. To retain 200 mm, the new time including clock uncertainty must end by 11:13:09.800 UTC. There is no depletion estimate yet.' },
  { id: 'soil-return', title: 'Later return', page: '/irrigation', prompt: 'Reload the same files at 2026-12-07T11:14:00Z. At cell 3, which depths would you measure now? Explain what changed.', check: 'Collect both depths. The 200 mm reading is still within its age limit but cannot fit the ten-minute span with a new 450 mm reading.' },
] as const

export const irrigationProfile = 'grower-irrigation-v1'
export const waterProfile = 'grower-water-v1'
const legacyReviewProfile = 'grower-review-v1'
export const reviewProfile = 'grower-review-v2'
export const surveyProfile = 'grower-walkthrough-v1'
export const groundProfile = 'grower-ground-v1'

export function trialExercises(profile: unknown) {
  if (profile === irrigationProfile) return irrigationExercises
  if (profile === waterProfile) return waterExercises
  if (profile === legacyReviewProfile) return legacyReviewExercises
  if (profile === reviewProfile) return reviewExercises
  if (profile === surveyProfile) return exercises
  if (profile === groundProfile) return groundExercises
  throw new TypeError('Unknown walkthrough')
}

export const trialResponses = ['would-use', 'needs-changes', 'would-decline', 'undecided', 'not-asked'] as const

export const trialConfusions = ['none', 'navigation', 'language', 'evidence', 'interpretation', 'other', 'unsure'] as const

function choice(value: unknown, options: readonly string[]) {
  if (typeof value !== 'string' || !options.includes(value)) throw new TypeError('Invalid trial response')
  return value
}

export function trialHeader(mode: unknown, revision: unknown, consent: unknown, profile: unknown) {
  if (typeof revision !== 'string' || !/^[0-9a-f]{40}$/.test(revision) || consent !== true) throw new TypeError('Missing trial declaration')
  return { profile: choice(profile, [surveyProfile, groundProfile, legacyReviewProfile, reviewProfile, waterProfile, irrigationProfile]), mode: choice(mode, ['rehearsal', 'grower-observed']), revision, consent: true }
}
export type TrialHeader = ReturnType<typeof trialHeader>

export function trialStep(value: unknown, index: number, profile: unknown) {
  const row = record(value, 'task durationMs result requests hints corrections confusion')
  const task = trialExercises(profile)[index]?.id
  if (!task || row.task !== task) throw new TypeError('Unexpected trial task')
  return {
    task, durationMs: int(row.durationMs, 1, 86400000),
    result: choice(row.result, ['completed', 'incomplete', 'interrupted']),
    requests: int(row.requests, 0, 999), hints: int(row.hints, 0, 999), corrections: int(row.corrections, 0, 999),
    confusion: choice(row.confusion, trialConfusions),
  }
}
export type TrialStep = ReturnType<typeof trialStep>

export function reviewTrial(input: unknown) {
  const data = record(input, 'profile mode revision consent steps disposition')
  const tasks = trialExercises(data.profile)
  if (!Array.isArray(data.steps)
    || !data.steps.length || data.steps.length > tasks.length) throw new TypeError('Invalid walkthrough')
  const header = trialHeader(data.mode, data.revision, data.consent, data.profile)
  const disposition = choice(data.disposition, trialResponses)
  const steps = data.steps.map((value, index) => trialStep(value, index, header.profile))
  const untouched = tasks.slice(steps.length).map(task => task.id)
  const completed = steps.filter(row => row.result === 'completed')
  const unassisted = completed.filter(row => row.hints === 0)
  const complete = !untouched.length && !steps.some(row => row.result === 'interrupted') && disposition !== 'not-asked'
  return {
    ...header, disposition, steps, untouched, complete, completed: completed.length, unassisted: unassisted.length,
    elapsedMs: steps.reduce((sum, row) => sum + row.durationMs, 0),
    participantVerified: false, syntheticTasks: true, fieldAcceptanceVerified: false,
  }
}
