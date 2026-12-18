import { createHash } from 'node:crypto'
import { countScouting } from './scouting-counts'
import { invalid, parseChecks, parseSurvey, references, scoutingByteLimit } from './scouting-input'

export { pestChecksLimit, scoutingByteLimit } from './scouting-input'

function digest(text: string) { return createHash('sha256').update(text).digest('hex') }

/** Keep prediction labels and any grouping in the original row order off the scout's worksheet. */
export function scoutingWorksheet(survey: string) {
  const { surveySha256, observations } = parseSurvey(survey, digest(survey))
  const rows = [...observations.keys()].sort().map(id => `${id},unchecked`)
  const csv = [`checks-v1,${surveySha256}`, 'sample,reference', ...rows, ''].join('\n')
  // The longest reference label can make a valid input too large to round-trip.
  if (csv.length > scoutingByteLimit) invalid()
  return { csv, receipt: { version: 1, kind: 'scouting-worksheet', samples: rows.length, surveySha256, worksheetSha256: digest(csv) } }
}

/** Compare a frozen scouting roster with an independent check of the same sample units. */
export function compareScouting(survey: string, checks: string) {
  const { source, task, surveySha256, observations } = parseSurvey(survey, digest(survey))
  const { surveySha256: expected, truth, context, counts, countUnit } = parseChecks(checks)
  if (expected !== surveySha256) invalid()
  const totals = countScouting(observations, truth)
  const shared = {
    kind: 'scouting-sample-comparison', source, task,
    surveySha256, checksSha256: digest(checks), ...totals,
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
  function counted(prediction: 'flagged' | 'clear' | 'unknown') {
    let sites = 0, checked = 0, pests = 0
    for (const [id, count] of counts!) {
      if (observations.get(id) !== prediction) continue
      sites++
      checked += count.checked
      pests += count.pests
    }
    const rate = checked ? pests / checked : null
    return countUnit === 'tillers'
      ? { sites, tillers: checked, pests, pestsPerTiller: rate }
      : { sites, plants: checked, pests, pestsPerPlant: rate }
  }
  return { version: countUnit === 'tillers' ? 4 : 3, ...grouped, counts: {
    uncountedSites: observations.size - counts.size,
    flagged: counted('flagged'), clear: counted('clear'), unknown: counted('unknown'),
  } }
}
