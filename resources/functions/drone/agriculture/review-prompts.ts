// Partner discussion prompts and review formatting. No trial identifiers, prices or field records.
export const prompts = [
  { scene: 'Mapping', ask: 'What does the lane plan establish?', a: 'Photos have covered the field', b: 'The intended path and photo count', key: 1, why: 'Check captured images and gaps after the flight.' },
  { scene: 'Irrigation', ask: 'Site 3 straddles the moisture deficit trigger. What next?', a: 'Repeat the soil check', b: 'Use the upper limit as the watering amount', key: 0, why: 'The range spans both sides of the trigger. A deficit alone cannot set a dose.' },
  { scene: 'Harvest', ask: 'Samples disagree on plot 03. What should the grower do?', a: 'Use the result from plot 01', b: 'Resample plot 03', key: 1, why: 'The evidence for plot 01 applies to that plot alone.' },
  { scene: 'Pests', ask: 'Patch A crossed the cover loss threshold. What do we know?', a: 'A needs a closer look on foot', b: 'Insects caused the loss', key: 0, why: 'Compare leaves with nearby rows to investigate the cause.' },
  { scene: 'Livestock', ask: 'What can we report from the warm shapes?', a: 'A complete head count', b: 'Locations to check for animals', key: 1, why: 'Heat sources can overlap and parts of the pasture were unseen.' },
  { scene: 'Fences', ask: 'How should we record a grey stretch?', a: 'Unassessed until inspected', b: 'Intact because no change was flagged', key: 0, why: 'The images lack enough information to check this stretch.' },
  { scene: 'Dry run', ask: 'What happened inside the blue zone on the dry run?', a: 'The simulator released no water', b: 'The simulator watered the whole zone', key: 0, why: 'Blue shows the plan. Only the separate wet simulations model flow.' },
  { scene: 'Costs', ask: 'What does a lower annual ownership cost tell us?', a: 'A supplier guarantees a cheaper first season', b: 'Ownership could save money under the stated assumptions', key: 1, why: 'Check first-season cash, local quotes and achievable workload separately.' },
] as const

export function partnerReview(choices: readonly number[]) {
  if (choices.length !== prompts.length) return null
  const rows = prompts.map((p, i) => {
    const choice = choices[i]
    if (choice !== 0 && choice !== 1 && choice !== 2) throw new RangeError('Unknown partner answer')
    const answer = [p.a, p.b, 'Unsure'][choice]!
    const result = choice === 2 ? 'Unsure' : choice === p.key ? 'Matches example' : 'Discuss'
    return { scene: p.scene, question: p.ask, answer, result, explanation: (p.key ? p.b : p.a) + '. ' + p.why }
  })
  const revisit = rows.flatMap((row, index) => row.result === 'Matches example' ? [] : [{ ...row, index }])
  const count = revisit.length
  return {
    rows, revisit,
    summary: count === 1 ? '1 topic to revisit' : count + ' topics to revisit',
    download: 'data:application/json;charset=utf-8,' + encodeURIComponent(JSON.stringify({ format: 'partner-debrief-v1', evidence: 'synthetic tour discussion only', rows }, null, 2)),
  }
}
