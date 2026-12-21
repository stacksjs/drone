import { createHash } from 'node:crypto'
import type { DrawSite } from './blind-draw'
import { matchPlan, savedSelection, worksheetContent, worksheetReceipt } from './scouting-plan'
import { scoreDraw } from './blind-draw'
import { countPests, countScouting } from './scouting-counts'
import { invalid, parseChecks, parseSurvey, references } from './scouting-input'

export { pestChecksLimit, scoutingByteLimit } from './scouting-input'

function digest(text: string) { return createHash('sha256').update(text).digest('hex') }

/** Keep prediction labels and any grouping in the original row order off the scout's worksheet. */
export function scoutingWorksheet(survey: string, draw?: string) {
  const { surveySha256, observations } = parseSurvey(survey, digest(survey))
  const content = worksheetContent(surveySha256, [...observations.keys()], draw)
  return { csv: content.csv, receipt: worksheetReceipt(content, digest(content.csv), content.selection && digest(content.selection)) }
}

// Rebuild the original receipt from the verified roster, including its blank
// worksheet. This checks consistency only. Keep the original receipt privately.
export function checkDrawPlan(surveySha256: string, sites: DrawSite[], plan: string) {
  const content = savedSelection(surveySha256, sites.map(s => s.sample), plan)
  const draw = matchPlan(plan, worksheetReceipt(content, digest(content.csv), digest(content.selection)))
  const { totals, extra } = scoreDraw(sites, draw.walkNumber, String(draw.size)) ?? invalid()
  return { ...draw, totals, extra }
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
