import { createHash } from 'node:crypto'
import type { DrawSite } from './blind-draw'
import { blindDraw, scoreDraw } from './blind-draw'
import { countPests, countScouting } from './scouting-counts'
import { invalid, parseChecks, parseSurvey, references, scoutingByteLimit } from './scouting-input'

export { pestChecksLimit, scoutingByteLimit } from './scouting-input'

function digest(text: string) { return createHash('sha256').update(text).digest('hex') }

/** Keep prediction labels and any grouping in the original row order off the scout's worksheet. */
export function scoutingWorksheet(survey: string, draw?: string) {
  const { surveySha256, observations } = parseSurvey(survey, digest(survey))
  return worksheet(surveySha256, [...observations.keys()], draw)
}

function worksheet(surveySha256: string, ids: string[], draw?: string) {
  const rows = ids.sort().map(id => `${id},unchecked`)
  const csv = [`checks-v1,${surveySha256}`, 'sample,reference', ...rows, ''].join('\n')
  if (csv.length > scoutingByteLimit) invalid()
  const receipt = { version: 1, kind: 'scouting-worksheet', samples: rows.length, surveySha256, worksheetSha256: digest(csv) }
  if (draw === undefined) return { csv, receipt }
  if (typeof draw !== 'string' || !/^[1-9]\d{0,9},[1-9]\d{0,4}$/.test(draw)) invalid()
  const [walkNumber, size] = draw.split(',') as [string, string]
  const order = blindDraw(ids.map(sample => ({ sample })), walkNumber, size) ?? invalid()
  const planSha256 = digest(JSON.stringify([surveySha256, walkNumber, order.map(i => ids[i])]))
  return { csv, receipt: { ...receipt, draw: { version: 1, walkNumber, size: order.length, planSha256 } } }
}

// Rebuild the original receipt from the verified roster, including its blank
// worksheet. This checks consistency only. Keep the original receipt privately.
export function checkDrawPlan(surveySha256: string, sites: DrawSite[], plan: string) {
  if (typeof plan !== 'string' || plan.length > 1024) invalid()
  const { walkNumber, size } = JSON.parse(plan)?.draw ?? invalid()
  if (typeof walkNumber !== 'string' || !Number.isSafeInteger(size)) invalid()
  const { receipt } = worksheet(surveySha256, sites.map(s => s.sample), walkNumber + ',' + size)
  if (!('draw' in receipt) || plan.replace(/\r?\n$/, '') !== JSON.stringify(receipt)) invalid()
  const { totals, extra } = scoreDraw(sites, walkNumber, String(size)) ?? invalid()
  return { ...receipt.draw, totals, extra }
}

/** Compare a frozen scouting roster with an independent check of the same sample units. */
export function compareScouting(survey: string, checks: string, plan?: string) {
  const { source, task, surveySha256, observations } = parseSurvey(survey, digest(survey))
  const { surveySha256: expected, truth, context, counts, countUnit } = parseChecks(checks)
  if (expected !== surveySha256) invalid()
  const totals = countScouting(observations, truth)
  const shared = {
    kind: 'scouting-sample-comparison', source, task,
    surveySha256, checksSha256: digest(checks), ...totals,
    ...(plan === undefined ? {} : { draw: checkDrawPlan(surveySha256, [...observations].map(([sample, prediction]) =>
      ({ sample, prediction, finding: truth.get(sample)! })), plan) }),
  }
  if (!context) return { version: 1, ...shared }
  if (task !== 'pest') invalid()
  function groupBy(key: 'weeds' | 'damage') {
    function group(value: typeof references[number]) {
      const subset = new Map([...observations].filter(([id]) => context?.get(id)?.[key] === value))
      return countScouting(subset, new Map([...truth].filter(([id]) => subset.has(id))))
    }
    return { present: group('present'), absent: group('absent'), unchecked: group('unchecked') }
  }
  const grouped = { ...shared, byWeeds: groupBy('weeds'), byDamage: groupBy('damage') }
  if (!counts) return { version: 2, ...grouped }
  if (!countUnit) invalid()
  return { version: countUnit === 'tillers' ? 4 : 3, ...grouped, counts: countPests(observations, counts, countUnit) }
}
