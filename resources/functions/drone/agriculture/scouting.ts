import { createHash } from 'node:crypto'
import { countScouting } from './scouting-counts'
import { invalid, label, lines, parseChecks, predictions, references, samples, scoutingByteLimit, sources, tasks } from './scouting-input'

export { pestChecksLimit, scoutingByteLimit } from './scouting-input'

function digest(text: string) { return createHash('sha256').update(text).digest('hex') }

function parseSurvey(survey: string) {
  const input = lines(survey)
  const metadata = (input[0] ?? invalid()).split(',')
  if (metadata.length !== 4 || !metadata[3] || metadata[0] !== 'scouting-v1' || !/^[a-z][a-z0-9-]{0,63}$/.test(metadata[3])) invalid()
  const source = label(metadata[1], sources)
  const task = label(metadata[2], tasks)
  const surveySha256 = digest(survey)
  const observations = samples(input, 'sample,prediction', predictions)
  return { source, task, surveySha256, observations }
}

/** Keep prediction labels and any grouping in the original row order off the scout's worksheet. */
export function scoutingWorksheet(survey: string) {
  const { surveySha256, observations } = parseSurvey(survey)
  const rows = [...observations.keys()].sort().map(id => `${id},unchecked`)
  const csv = [`checks-v1,${surveySha256}`, 'sample,reference', ...rows, ''].join('\n')
  // The longest reference label can make a valid input too large to round-trip.
  if (csv.length > scoutingByteLimit) invalid()
  return { csv, receipt: { version: 1, kind: 'scouting-worksheet', samples: rows.length, surveySha256, worksheetSha256: digest(csv) } }
}

/** Compare a frozen scouting roster with an independent check of the same sample units. */
export function compareScouting(survey: string, checks: string) {
  const { source, task, surveySha256, observations } = parseSurvey(survey)
  const { surveySha256: expected, truth, context } = parseChecks(checks)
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
  return { version: 2, ...shared, byWeeds: groupBy('weeds'), byDamage: groupBy('damage') }
}
