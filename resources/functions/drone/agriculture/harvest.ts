import { countScouting } from './scouting-counts'

export const harvestByteLimit = 1024 * 1024
function invalid(): never { throw new TypeError('Invalid harvest evidence') }
async function hash(text: string) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}
function lines(text: string) {
  if (typeof text !== 'string' || text.length > harvestByteLimit || /[^\x20-\x7E\r\n]/.test(text)) invalid()
  return text.replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
}
function fields(row: string | undefined, count: number) {
  const values = row?.split(',')
  if (!values || values.length !== count || values.some(value => !value)) invalid()
  return values
}
function id(value: string | undefined) {
  if (!value || !/^[a-z][a-z0-9-]{0,63}$/.test(value)) invalid()
  return value
}
function integer(value: string | undefined, max: number, min = 0) {
  if (!value || !/^(0|[1-9][0-9]{0,10})$/.test(value) || Number(value) < min || Number(value) > max) invalid()
  return Number(value)
}
function utc(value: string | undefined) {
  if (!value || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value.replace('Z', '.000Z')) invalid()
  return value
}

interface Sample {
  sample: string
  eastMm: number
  northMm: number
  errorMm: number
  collectedUtc: string
  valueBp: number
  errorBp: number
}
interface Zone {
  zone: string
  westMm: number
  southMm: number
  eastMm: number
  northMm: number
  samples: Sample[]
  review: { grower: string, reviewedUtc: string, decision: 'ready' | 'hold' | 'defer' } | null
}

// Disjoint plan rectangles. Sum in square millimetres before converting to hectares.
export function squareMm(zone: Pick<Zone, 'westMm' | 'eastMm' | 'southMm' | 'northMm'>) {
  return BigInt(zone.eastMm - zone.westMm) * BigInt(zone.northMm - zone.southMm)
}

function hectares(mm2: bigint) {
  return Number(mm2) / 1e10
}

function parsePlan(text: string) {
  const rows = lines(text)
  const [version, source, visit, field, revision, crs] = fields(rows[0], 6)
  let criteria = null
  if (version === 'harvest-v2') {
    if (rows[3] !== 'baseline,assisted,maxFalseReadyBp,maxMissedReadyBp,minCoverageBp,minSavedSeconds') invalid()
    const [baseline, assisted, falseReady, missedReady, coverage, seconds] = fields(rows[4], 6)
    if (baseline === assisted) invalid()
    criteria = {
      baseline: id(baseline), assisted: id(assisted), maxFalseReadyBp: integer(falseReady, 10000),
      maxMissedReadyBp: integer(missedReady, 10000), minCoverageBp: integer(coverage, 10000, 1),
      minSavedSeconds: integer(seconds, 1e9),
    }
    rows.splice(3, 2)
  }
  else if (version !== 'harvest-v1') invalid()
  if ((source !== 'synthetic' && source !== 'field' && source !== 'benchmark')
    || !crs || !/^EPSG:32[67](0[1-9]|[1-5][0-9]|60)$/.test(crs)
    || rows[1] !== 'crop,variety,use,method,grower,approvedUtc,minBp,maxBp,maxAgeMinutes,minSites'
    || rows[3] !== 'zone,westMm,southMm,eastMm,northMm' || rows.length < 5 || rows.length > 1028) invalid()
  const [crop, variety, use, method, grower, approved, min, max, age, sites] = fields(rows[2], 10)
  const standard = {
    crop: id(crop), variety: id(variety), use: id(use), method: id(method), grower: id(grower), approvedUtc: utc(approved),
    minBp: integer(min, 10000), maxBp: integer(max, 10000), maxAgeMinutes: integer(age, 525600, 1), minSites: integer(sites, 256, 1),
  }
  if (standard.minBp >= standard.maxBp) invalid()
  const zones = new Map<string, Zone>()
  for (const row of rows.slice(4)) {
    const [name, west, south, east, north] = fields(row, 5)
    const zone = id(name), westMm = integer(west, 900000000, 100000000), eastMm = integer(east, 900000000, 100000000)
    const southMm = integer(south, 1e10), northMm = integer(north, 1e10)
    if (zones.has(zone) || westMm >= eastMm || southMm >= northMm) invalid()
    for (const other of zones.values()) {
      if (westMm < other.eastMm && eastMm > other.westMm && southMm < other.northMm && northMm > other.southMm) invalid()
    }
    zones.set(zone, { zone, westMm, southMm, eastMm, northMm, samples: [], review: null })
  }
  return { source, criteria, visit: id(visit), field: id(field), revision: id(revision), crs, standard, zones }
}

export function harvestAgeLimit(collectedUtc: string, maxAgeMinutes: number) {
  return Date.parse(collectedUtc) + maxAgeMinutes * 60000
}

// The approved age limit is inclusive. Callers validate the UTC values first.
export function olderThanHarvestWindow(collectedUtc: string, cutoff: string, maxAgeMinutes: number) {
  return Date.parse(cutoff) > harvestAgeLimit(collectedUtc, maxAgeMinutes)
}

export function harvestInterval({ valueBp, errorBp }: Sample, standard: ReturnType<typeof parsePlan>['standard']) {
  const low = valueBp - errorBp, high = valueBp + errorBp
  const band = low > standard.maxBp ? 'above'
    : high < standard.minBp ? 'below'
      : low >= standard.minBp && high <= standard.maxBp ? 'within' : 'uncertain'
  return { low, high, band }
}

function classify(zone: Zone, standard: ReturnType<typeof parsePlan>['standard'], asOf: string) {
  const { samples, review } = zone
  const reasons: string[] = []
  if (samples.length < standard.minSites) reasons.push(samples.length ? 'insufficient-sites' : 'unsampled')
  if (samples.some(s => olderThanHarvestWindow(s.collectedUtc, asOf, standard.maxAgeMinutes))) reasons.push('stale')
  const bands = new Set(samples.map(sample => harvestInterval(sample, standard).band))
  if (bands.has('uncertain')) reasons.push('threshold-overlap')
  if (bands.size > 1) reasons.push('conflicting-samples')
  const candidate = reasons.length ? 'unknown' : bands.has('within') ? 'ready' : 'hold'
  if (!review) reasons.push('unreviewed')
  else if (review.decision === 'defer') reasons.push('deferred')
  else if (candidate !== 'unknown' && review.decision !== candidate) reasons.push('review-disagreement')
  return { ...zone, bands: [...bands], reasons, moisture: candidate === 'ready' ? 'within' : candidate === 'hold' ? 'outside' : 'unknown', decision: reasons.length ? 'unknown' : candidate }
}

/** Give direction only when the site and time checks support a single moisture band. */
export function harvestMoisture(zone: ReturnType<typeof classify>) {
  if (zone.moisture === 'within') return 'within'
  if (zone.moisture === 'outside' && zone.bands.length === 1) {
    const band = zone.bands[0]
    if (band === 'above' || band === 'below') return band
  }
  return 'unknown'
}

function prediction(decision: string) {
  return decision === 'ready' ? 'flagged' : decision === 'hold' ? 'clear' : 'unknown'
}

type Review = Awaited<ReturnType<typeof reviewHarvest>>

/** Compare the frozen review to separately collected measurements and
 * later grower dispositions. Neither can change a zone decision. */
export async function validateHarvest(plan: string, report: Review, independent: string, dispositions?: string) {
  const reference = await reviewHarvest(plan, independent, report.asOfUtc)
  if (reference.planSha256 !== report.planSha256 || reference.samplesSha256 === report.samplesSha256) invalid()
  const seen = new Set(report.zones.flatMap(zone => zone.samples.map(s => s.sample)))
  const outcomes = new Map<string, { grower: string, recordedUtc: string, disposition: 'harvested' | 'held' }>()
  let labour = null
  let closedUtc: string | null = null
  if (dispositions !== undefined) {
    const rows = lines(dispositions)
    const [version, survey, observed, close] = fields(rows[0], 4)
    closedUtc = utc(close)
    if (report.criteria) {
      if (version !== 'disposition-v2' || rows[1] !== 'method,wholeFieldPersonSeconds') invalid()
      const [first, base] = fields(rows[2], 2)
      const [second, assisted] = fields(rows[3], 2)
      if (first !== report.criteria.baseline || second !== report.criteria.assisted) invalid()
      const baselineSeconds = integer(base, 1e9, 1), assistedSeconds = integer(assisted, 1e9, 1)
      const savedSeconds = baselineSeconds - assistedSeconds
      labour = { baselineSeconds, assistedSeconds, savedSeconds, savedFraction: savedSeconds / baselineSeconds }
      rows.splice(1, 3)
    }
    else if (version !== 'disposition-v1') invalid()
    if (survey !== report.surveySha256 || observed !== reference.samplesSha256
      || closedUtc < report.asOfUtc || rows[1] !== 'zone,grower,recordedUtc,disposition') invalid()
    const names = new Set(report.zones.map(z => z.zone))
    for (const row of rows.slice(2)) {
      const [key, grower, date, disposition] = fields(row, 4)
      const zone = id(key), recordedUtc = utc(date)
      if (!names.has(zone) || outcomes.has(zone) || grower !== report.standard.grower
        || recordedUtc < report.asOfUtc || recordedUtc > closedUtc || (disposition !== 'harvested' && disposition !== 'held')) invalid()
      outcomes.set(zone, { grower, recordedUtc, disposition })
    }
  }
  const zones = reference.zones.map((zone, i) => {
    const original = report.zones[i]!
    for (const sample of zone.samples) {
      if (seen.has(sample.sample) || original.samples.some(s =>
        Math.abs(s.eastMm - sample.eastMm) <= s.errorMm + sample.errorMm
        && Math.abs(s.northMm - sample.northMm) <= s.errorMm + sample.errorMm)) invalid()
    }
    const check: 'unchecked' | 'present' | 'absent' = zone.moisture === 'unknown' ? 'unchecked' : zone.moisture === 'within' ? 'present' : 'absent'
    const outcome = outcomes.get(zone.zone) ?? null
    return {
      zone: zone.zone, decision: original.decision, check, samples: zone.samples, bands: zone.bands,
      reasons: zone.reasons.filter(reason => reason !== 'unreviewed'), outcome,
      dispositionAgrees: !outcome || original.decision === 'unknown' ? null : (original.decision === 'ready') === (outcome.disposition === 'harvested'),
    }
  })
  let compared = 0n, unresolved = 0n, falseArea = 0n, missedArea = 0n
  for (const [index, zone] of zones.entries()) {
    const area = squareMm(report.zones[index]!)
    if (zone.decision === 'unknown' || zone.check === 'unchecked') {
      unresolved += area
      continue
    }
    compared += area
    if (zone.decision === 'ready' && zone.check === 'absent') falseArea += area
    if (zone.decision === 'hold' && zone.check === 'present') missedArea += area
  }
  const areaHa = {
    comparable: hectares(compared), unresolved: hectares(unresolved),
    falseReady: hectares(falseArea), missedReady: hectares(missedArea),
  }
  const csv = ['checks-v1,' + report.surveySha256, 'sample,reference', ...zones.map(z => z.zone + ',' + z.check), ''].join('\n')
  const comparison = {
    version: 1, kind: 'scouting-sample-comparison', source: report.source, task: 'harvest-ready',
    surveySha256: report.surveySha256, checksSha256: await hash(csv),
    ...countScouting(new Map(zones.map(z => [z.zone, prediction(z.decision)])), new Map(zones.map(z => [z.zone, z.check]))),
  }
  const { flagged, clear } = comparison
  function rate(count: number, total: number) { return { count, total, fraction: total ? count / total : null } }
  const comparable = zones.filter(zone => zone.dispositionAgrees !== null)
  const falseReady = rate(flagged.absent, flagged.present + flagged.absent)
  const missedReady = rate(clear.present, flagged.present + clear.present)
  const coverage = rate(comparison.comparable, zones.length)
  const criteria = report.criteria
  let trial = null
  if (criteria) {
    const gates = {
      falseReady: falseReady.total ? falseReady.count * 10000 <= criteria.maxFalseReadyBp * falseReady.total : null,
      missedReady: missedReady.total ? missedReady.count * 10000 <= criteria.maxMissedReadyBp * missedReady.total : null,
      coverage: coverage.count * 10000 >= criteria.minCoverageBp * coverage.total,
      labour: labour ? labour.savedSeconds >= criteria.minSavedSeconds : null,
      dispositions: outcomes.size === zones.length ? true : null,
    }
    const results = Object.values(gates)
    const status = results.includes(false) ? 'unmet' : results.includes(null) ? 'incomplete' : 'met'
    trial = { status, gates, labour, precommitmentVerified: false, timingVerified: false }
  }
  return {
    independentSha256: reference.samplesSha256, dispositionSha256: dispositions === undefined ? null : await hash(dispositions),
    closedUtc, zones, areaHa, comparison, csv, trial, falseReady, missedReady, coverage,
    dispositionCoverage: rate(outcomes.size, zones.length),
    dispositionAgreement: rate(comparable.filter(z => z.dispositionAgrees).length, comparable.length),
    independenceVerified: false, growerAuthenticated: false,
  }
}

/** Historical, operator-declared whole-sample wet-basis measurements. No live harvest authorization. */
const moistureHeader = 'sample,zone,eastMm,northMm,errorMm,collectedUtc,method,valueBp,errorBp'

// The independent sampler stops here, before classification or grower review.
export async function harvestReadings(plan: string, asOfUtc: string, measurements?: string) {
  const { zones, standard, ...field } = parsePlan(plan)
  const asOf = utc(asOfUtc)
  if (asOf < standard.approvedUtc) invalid()
  const planSha256 = await hash(plan)
  const samples = measurements === undefined ? ['moisture-v1,' + planSha256, moistureHeader] : lines(measurements)
  if (samples[0] !== `moisture-v1,${planSha256}` || samples[1] !== moistureHeader) invalid()
  let latest = standard.approvedUtc
  const seen = new Set<string>()
  for (const row of samples.slice(2)) {
    const [name, location, x, y, radius, date, method, value, bound] = fields(row, 9)
    const sample = id(name), zone = zones.get(id(location)) ?? invalid(), collectedUtc = utc(date)
    const eastMm = integer(x, 900000000), northMm = integer(y, 1e10), errorMm = integer(radius, 1e8)
    const valueBp = integer(value, 10000), errorBp = integer(bound, 10000)
    if (seen.has(sample) || zone.samples.length >= 256 || method !== standard.method
      || collectedUtc < standard.approvedUtc || collectedUtc > asOf || valueBp < errorBp || valueBp + errorBp > 10000
      || eastMm - errorMm <= zone.westMm || eastMm + errorMm >= zone.eastMm
      || northMm - errorMm <= zone.southMm || northMm + errorMm >= zone.northMm) invalid()
    // Overlapping location uncertainty boxes cannot establish distinct sampling sites.
    if (zone.samples.some(s => Math.abs(s.eastMm - eastMm) <= s.errorMm + errorMm && Math.abs(s.northMm - northMm) <= s.errorMm + errorMm)) invalid()
    if (collectedUtc > latest) latest = collectedUtc
    seen.add(sample)
    zone.samples.push({ sample, eastMm, northMm, errorMm, collectedUtc, valueBp, errorBp })
  }
  return { zones, standard, field, planSha256, asOf, latest, samples }
}

export async function reviewHarvest(plan: string, measurements: string, asOfUtc: string, reviews?: string) {
  if (typeof measurements !== 'string') invalid()
  const { zones, standard, field, planSha256, asOf, latest } = await harvestReadings(plan, asOfUtc, measurements)
  const samplesSha256 = await hash(measurements)
  if (reviews !== undefined) {
    const rows = lines(reviews)
    if (rows[0] !== `review-v1,${samplesSha256}` || rows[1] !== 'zone,grower,reviewedUtc,decision') invalid()
    for (const row of rows.slice(2)) {
      const [location, grower, date, decision] = fields(row, 4)
      const zone = zones.get(id(location)) ?? invalid(), reviewedUtc = utc(date)
      if (zone.review || grower !== standard.grower || reviewedUtc > asOf || reviewedUtc < latest
        || (decision !== 'ready' && decision !== 'hold' && decision !== 'defer')) invalid()
      zone.review = { grower, reviewedUtc, decision }
    }
  }
  const results = [...zones.values()].map(zone => classify(zone, standard, asOf))
  let ready = 0n, hold = 0n, unknown = 0n
  for (const zone of results) {
    const area = squareMm(zone)
    if (zone.decision === 'ready') ready += area
    else if (zone.decision === 'hold') hold += area
    else unknown += area
  }
  const areaHa = { total: hectares(ready + hold + unknown), ready: hectares(ready), hold: hectares(hold), unknown: hectares(unknown) }
  const predictions = results.map(z => `${z.zone},${prediction(z.decision)}`)
  const reviewSha256 = reviews === undefined ? null : await hash(reviews)
  // Bind the blind worksheet even when different visits have identical zone labels.
  const surveyId = 'h-' + (await hash(JSON.stringify([planSha256, samplesSha256, reviewSha256, asOf]))).slice(0, 62)
  const survey = [`scouting-v1,${field.source},harvest-ready,${surveyId}`, 'sample,prediction', ...predictions, ''].join('\n')
  const surveySha256 = await hash(survey)
  return {
    version: 1, kind: 'harvest-moisture-review', ...field, standard, asOfUtc: asOf, planSha256, samplesSha256,
    reviewSha256, areaHa, zones: results, survey, surveySha256,
    status: results.some(z => z.decision === 'unknown') ? 'partial' : 'reviewed', harvestAuthorized: false,
  }
}

export async function harvestAssessment(plan: string, samples: string, asOf: string, review?: string, independent?: string, outcomes?: string) {
  if (outcomes !== undefined && independent === undefined) throw new TypeError('Independent samples required')
  const { survey, ...report } = await reviewHarvest(plan, samples, asOf, review)
  const validation = independent === undefined ? undefined : await validateHarvest(plan, { ...report, survey }, independent, outcomes)
  return { report: { ...report, validation }, survey, plan, samples, review, independent, outcomes }
}

type AssessedVisit = Omit<Review, 'survey'> & { validation?: Awaited<ReturnType<typeof validateHarvest>> }

export class HarvestWindowError extends TypeError {
  constructor(cutoff: string) {
    super('Independent samples for the return visit must be collected after ' + cutoff + '. Check the original sampling records.')
  }
}

// Compare decisions from two recomputed visits. No same-plant or continuous crop assumption.
export function compareHarvestVisits(before: AssessedVisit, after: AssessedVisit) {
  const { approvedUtc: firstApproval, ...first } = before.standard
  const { approvedUtc: nextApproval, ...next } = after.standard
  if (before.visit === after.visit || before.asOfUtc >= after.asOfUtc || firstApproval > nextApproval
    || before.source !== after.source || before.field !== after.field || before.revision !== after.revision
    || before.crs !== after.crs || before.zones.length !== after.zones.length
    || JSON.stringify(first) !== JSON.stringify(next) || JSON.stringify(before.criteria) !== JSON.stringify(after.criteria)
    || !before.reviewSha256 || !after.reviewSha256) invalid()

  // The normal age windows can overlap. A separate sample may still be
  // young enough to score in isolation and belong to the earlier visit.
  if (after.validation?.zones.some(zone => zone.samples.some(sample => sample.collectedUtc <= before.asOfUtc)))
    throw new HarvestWindowError(before.asOfUtc)

  const previous = new Map(before.zones.map(zone => [zone.zone, zone]))
  const records = new Map(before.validation?.zones.map(zone => [zone.zone, zone.outcome]))
  // A recorded cut can cover only part of a zone. Set aside the entire
  // rectangle for review without asserting how much was actually cut.
  let verifyHarvest = 0n, ready = 0n, hold = 0n, unknown = 0n
  const zones = after.zones.map(zone => {
    const prior = previous.get(zone.zone)
    if (!prior || prior.eastMm !== zone.eastMm || prior.westMm !== zone.westMm
      || prior.northMm !== zone.northMm || prior.southMm !== zone.southMm
      || zone.samples.some(sample => sample.collectedUtc <= before.asOfUtc)
      || (zone.review && zone.review.reviewedUtc <= before.asOfUtc)) invalid()
    // Use the recording time as a cutoff, never as an assumed time of cutting.
    const record = records.get(zone.zone)
    const priorOutcome = record && record.recordedUtc <= after.asOfUtc ? record : null
    const change = priorOutcome?.disposition === 'harvested' ? 'verify-harvest'
      : zone.decision === 'unknown' ? 'recheck'
      : prior.decision === 'unknown' ? 'no-prior-decision'
        : prior.decision === zone.decision ? 'unchanged'
          : zone.decision === 'ready' ? 'hold-to-ready' : 'ready-to-hold'
    const reviewStatus = change === 'verify-harvest' ? 'verify-harvest' : zone.decision
    const area = squareMm(zone)
    if (reviewStatus === 'verify-harvest') verifyHarvest += area
    else if (reviewStatus === 'ready') ready += area
    else if (reviewStatus === 'hold') hold += area
    else unknown += area
    return {
      zone: zone.zone, reviewStatus, previous: prior.decision, current: zone.decision, change, priorOutcome,
      previousReasons: prior.reasons, currentReasons: zone.reasons,
    }
  })
  return {
    previousVisit: before.visit, previousAsOfUtc: before.asOfUtc, previousSurveySha256: before.surveySha256,
    previousIndependentSha256: before.validation?.independentSha256 ?? null,
    previousDispositionSha256: before.validation?.dispositionSha256 ?? null,
    currentIndependentSha256: after.validation?.independentSha256 ?? null,
    currentDispositionSha256: after.validation?.dispositionSha256 ?? null,
    currentVisit: after.visit, currentAsOfUtc: after.asOfUtc, currentSurveySha256: after.surveySha256,
    reviewAreaHa: { ready: hectares(ready), hold: hectares(hold), unknown: hectares(unknown), verifyHarvest: hectares(verifyHarvest) },
    zones, requiresHarvestCheck: verifyHarvest > 0n, harvestAuthorized: false,
  }
}
