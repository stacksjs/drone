import { createHash } from 'node:crypto'
import type { analyzeFarmCosts } from './cost-ledger'

type Analysis = ReturnType<typeof analyzeFarmCosts>
type Cost = Analysis['report']['results'][number]
type Interval = { start: number, end: number }
const activities = ['travel', 'setup', 'survey', 'swap', 'move', 'supervision', 'processing', 'follow-up', 'other']
export const crewByteLimit = 1024 * 1024

function invalid(): never { throw new TypeError('Invalid farm time log') }

function minute(value: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d:00Z$/.test(value)) invalid()
  const ms = Date.parse(value)
  if (!Number.isFinite(ms) || new Date(ms).toISOString() !== value.slice(0, -1) + '.000Z') invalid()
  return ms / 60000
}

// Union only paid intervals. Breaks are excluded and two people working
// simultaneously add two person-minutes but only one active minute.
function activeMinutes(rows: Interval[]) {
  let minutes = 0, last = -Infinity
  for (const row of rows) {
    minutes += Math.max(0, row.end - Math.max(last, row.start))
    last = Math.max(last, row.end)
  }
  return minutes
}

// Express the cost gap in sixtieths of a cent before rounding up the
// required savings. A null result means removing all paid time cannot close it.
function cuts(fleet: Cost, reference: Cost) {
  function operating(row: Cost) {
    return BigInt(row.fixedCents + row.travelCents + row.serviceCents + row.otherCents) * 60n
      + BigInt(row.crewMinutes) * BigInt(row.hourlyCents)
  }
  const difference = operating(fleet) - operating(reference)
  const capital = BigInt(fleet.purchaseCents) * 60n, alternative = BigInt(reference.purchaseCents) * 60n
  const life = BigInt(fleet.seasons), otherLife = BigInt(reference.seasons)
  function required(gap: bigint, scale: bigint) {
    if (gap <= 0n) return 0
    const rate = BigInt(fleet.hourlyCents) * scale
    if (gap > BigInt(fleet.crewMinutes) * rate) return null
    return Number((gap + rate - 1n) / rate)
  }
  return {
    fleet: fleet.name, reference: reference.name,
    firstSeasonMinutes: required(difference + capital - alternative, 1n),
    seasonalMinutes: required(difference * life * otherLife + capital * otherLife - alternative * life, life * otherLife),
    seasonalMinutesWithoutFleetCapital: required(difference * otherLife - alternative, otherLife),
  }
}

export function auditCrewTime(text: string, digest: string, { attempts, report }: Analysis) {
  if (!text || text.length > crewByteLimit || /[^\x20-\x7E\r\n]/.test(text)) invalid()
  const lines = text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
  if (lines[0] !== 'farm-crew-v1,' + digest || lines[1] !== 'attempt,worker,activity,startUtc,endUtc' || lines.length < 3) invalid()
  const rows = lines.slice(2).map(line => {
    const fields = line.split(',')
    const [attempt, worker, activity, from, until] = fields
    if (fields.length !== 5 || !attempt || !worker || !activity || !from || !until
      || !/^[a-z][a-z0-9-]{0,47}$/.test(worker) || !activities.includes(activity)) invalid()
    const entry = attempts.get(attempt)
    const start = minute(from), end = minute(until)
    if (!entry || end <= start) invalid()
    return { attempt, worker, activity, start, end, option: entry.option, outcome: entry.outcome }
  }).sort((a, b) => a.start - b.start)
  const ends = new Map<string, number>(), totals = new Map<string, number>()
  for (const row of rows) {
    if (row.start < (ends.get(row.worker) ?? -Infinity)) invalid()
    ends.set(row.worker, row.end)
    totals.set(row.attempt, (totals.get(row.attempt) ?? 0) + row.end - row.start)
  }
  for (const [id, entry] of attempts) if ((totals.get(id) ?? 0) !== entry.crewMinutes) invalid()
  const options = report.results.map(({ name, crewMinutes }) => {
    const shifts = rows.filter(row => row.option === name)
    const active = activeMinutes(shifts)
    const minutes = (selected: Interval[]) => selected.reduce((sum, row) => sum + row.end - row.start, 0)
    return {
      name, crewMinutes, activeMinutes: active, concurrentCrewMinutes: crewMinutes - active,
      rejectedMinutes: minutes(shifts.filter(row => row.outcome === 'rejected')),
      unknownMinutes: minutes(shifts.filter(row => row.outcome === 'unknown')),
      activityMinutes: Object.fromEntries(activities.map(key => [key, minutes(shifts.filter(row => row.activity === key))])),
    }
  })
  const byName = new Map(report.results.map(row => [row.name, row]))
  return {
    sourceSha256: createHash('sha256').update(text).digest('hex'), intervals: rows.length, options,
    requiredSavings: report.purchaseLimits.map(pair => cuts(byName.get(pair.fleet)!, byName.get(pair.reference)!)),
    timeVerified: false,
  }
}
