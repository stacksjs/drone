import { createHash } from 'node:crypto'

export const scoutingByteLimit = 262144
const tasks = ['pest', 'animal-presence', 'fence-damage', 'irrigation-need', 'harvest-ready'] as const
const sources = ['synthetic', 'benchmark', 'field'] as const
const predictions = ['flagged', 'clear', 'unknown'] as const
const references = ['present', 'absent', 'unchecked'] as const

function invalid(): never { throw new TypeError('Invalid scouting comparison') }
function digest(text: string) { return createHash('sha256').update(text).digest('hex') }
function label<T extends string>(value: string | undefined, allowed: readonly T[]): T {
  return allowed.find(option => option === value) ?? invalid()
}

function lines(text: string) {
  if (typeof text !== 'string' || text.length > scoutingByteLimit || /[^\x20-\x7E\r\n]/.test(text)) invalid()
  const rows = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  if (rows.length < 3 || rows.length > 10002) invalid()
  return rows
}

// Restrict both tables to opaque IDs and fixed labels. No location or free text fields.
function samples<T extends string>(rows: string[], header: string, allowed: readonly T[]) {
  if (rows[1] !== header) invalid()
  const result = new Map<string, T>()
  for (const row of rows.slice(2)) {
    const parts = row.split(',')
    const id = parts[0]
    if (parts.length !== 2 || !id || !/^[a-z][a-z0-9-]{0,63}$/.test(id) || result.has(id)) invalid()
    result.set(id, label(parts[1], allowed))
  }
  return result
}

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
  const ground = lines(checks)
  if (ground[0] !== `checks-v1,${surveySha256}`) invalid()
  const truth = samples(ground, 'sample,reference', references)
  if (truth.size !== observations.size) invalid()
  const counts = {
    flagged: { present: 0, absent: 0, unchecked: 0 },
    clear: { present: 0, absent: 0, unchecked: 0 },
    unknown: { present: 0, absent: 0, unchecked: 0 },
  }
  for (const [id, prediction] of observations) {
    const reference = truth.get(id)
    if (!reference) invalid()
    counts[prediction][reference]++
  }
  const { flagged, clear, unknown } = counts
  const flaggedChecked = flagged.present + flagged.absent
  const clearChecked = clear.present + clear.absent
  return {
    version: 1, kind: 'scouting-sample-comparison', source, task,
    surveySha256, checksSha256: digest(checks),
    samples: observations.size, ...counts,
    comparable: flaggedChecked + clearChecked,
    bothGroupsChecked: flaggedChecked > 0 && clearChecked > 0,
    misses: clear.present, falseAlarms: flagged.absent,
    unchecked: flagged.unchecked + clear.unchecked + unknown.unchecked,
    unknownCoverage: unknown.present + unknown.absent + unknown.unchecked,
  }
}
