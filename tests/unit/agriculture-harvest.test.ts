import { harvestRevisit } from '../../scripts/harvest-revisit-fixture'
import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareHarvestVisits, harvestAssessment, harvestMoisture, reviewHarvest } from '../../resources/functions/drone/agriculture/harvest'
import { writeHarvestField } from '../../resources/functions/drone/agriculture/harvest-export'
import { compareScouting, scoutingWorksheet } from '../../resources/functions/drone/agriculture/scouting'

const path = (name: string) => `examples/harvest/${name}.csv`
const read = (name: string) => readFileSync(path(name), 'utf8')
const plan = read('plan'), samples = read('samples'), review = read('review')
const asOf = '2026-09-02T11:00:00Z'
const hash = (data: string) => createHash('sha256').update(data).digest('hex')
function withSamples(text: string) {
  return reviewHarvest(plan, text, asOf, review.replace(hash(samples), hash(text)))
}

test('review every declared zone and retain source measurements even when the grower reports hold', async () => {
  const result = await reviewHarvest(plan, samples, asOf, review)
  expect(result.zones.map(z => z.decision)).toEqual(['ready', 'hold', 'unknown', 'unknown'])
  expect(result.zones[2]!.reasons).toEqual(['conflicting-samples'])
  expect(result.zones[3]!.reasons).toContain('unsampled')
  expect(result.zones[2]!.samples.map(s => s.valueBp)).toEqual([6800, 7300])
  expect(result.harvestAuthorized).toBe(false)
  expect(result.status).toBe('partial')
  expect((await reviewHarvest(plan, samples, asOf)).zones.every(z => z.decision === 'unknown')).toBe(true)
  expect((await reviewHarvest(plan, samples, asOf, review.replace(',ready', ',hold'))).zones[0]!.reasons).toEqual(['review-disagreement'])
  expect((await reviewHarvest(plan, samples, asOf, review.replace(',ready', ',defer'))).zones[0]!.reasons).toEqual(['deferred'])
})

test('map moisture direction independently of grower agreement and withhold unsupported bands', async () => {
  const below = (await withSamples(samples.replace('6700', '6100').replace('6800', '6400'))).zones[0]!
  expect(below.decision).toBe('unknown')
  expect(harvestMoisture(below)).toBe('below')
  const stale = await reviewHarvest(plan, samples, '2026-09-02T15:00:01Z')
  expect(harvestMoisture(stale.zones[0]!)).toBe('unknown')
  expect(harvestMoisture((await withSamples(samples.replace('6700', '6549'))).zones[0]!)).toBe('unknown')
  expect(harvestMoisture((await withSamples(samples.replace(/^s2,.*\n/m, ''))).zones[0]!)).toBe('unknown')
})

test('require the entire error interval inside the agreed band and every site within the age limit', async () => {
  expect((await withSamples(samples.replace('6700', '6550'))).zones[0]!.decision).toBe('ready')
  expect((await withSamples(samples.replace('6700', '6549'))).zones[0]!.reasons).toContain('threshold-overlap')
  expect((await withSamples(samples.replace('6800', '6851'))).zones[0]!.decision).toBe('unknown')
  expect((await withSamples(samples.replace(/^s2,.*\n/m, ''))).zones[0]!.reasons).toContain('insufficient-sites')
  expect((await reviewHarvest(plan, samples, '2026-09-02T15:00:00Z', review)).zones[0]!.decision).toBe('ready')
  expect((await reviewHarvest(plan, samples, '2026-09-02T15:00:01Z', review)).zones[0]!.reasons).toEqual(['stale'])
  expect((await withSamples(samples.replace('7200', '6400'))).zones[1]!.reasons).toContain('conflicting-samples')
})

test('refuse mismatched plans, impossible dates, unverifiable site membership and duplicate evidence', async () => {
  for (const bad of [
    samples.replace('s2,', 's1,'), samples.replace('plot-01', 'plot-02'), samples.replace('plot-01', 'plot-77'),
    samples.replace('500010000', '500000500'), samples.replace('500010000,4100010000', '500031000,4100031000'),
    samples.replace('whole-plant', 'kernel'), samples.replace('6700,50', '9900,101'),
    samples.replace('2026-09-02', '2026-08-31'), samples.replace('2026-09-02', '2026-09-31'),
    samples.replace('09:00:00', '11:00:01'), samples.replace('6700', '6.7e3'),
  ]) await expect(withSamples(bad)).rejects.toThrow()
  for (const bad of [plan.replace('field-a', 'field-b'), plan.replace('rev-03', 'rev-04'), plan.replace('6500', '6400')])
    await expect(reviewHarvest(bad, samples, asOf, review)).rejects.toThrow()
  for (const bad of [plan.replace('32611', '4326'), plan.replace('plot-02', 'plot-01'), plan.replace('500050000', '500050001'), plan.replace('6500', '6900')])
    await expect(reviewHarvest(bad, samples.replace(hash(plan), hash(bad)), asOf)).rejects.toThrow()
  for (const bad of [review.replace('plot-02', 'plot-01'), review.replace('grower-a', 'grower-b'), review.replace('10:00:00', '09:24:59'), review.replace('10:00:00', '11:00:01')])
    await expect(reviewHarvest(plan, samples, asOf, bad)).rejects.toThrow()
  await expect(reviewHarvest(plan, samples.replace('6700', '6701'), asOf, review)).rejects.toThrow()
})

test('blind ground checks cannot transfer between evidence sets with identical readiness labels', async () => {
  const first = (await withSamples(samples)), next = (await withSamples(samples.replace('6700', '6701')))
  const checks = scoutingWorksheet(first.survey).csv.replace('plot-01,unchecked', 'plot-01,absent').replace('plot-02,unchecked', 'plot-02,present')
  expect(checks).not.toMatch(/flagged|clear|field-a|grower-a|whole-plant/)
  const result = compareScouting(first.survey, checks)
  expect(result.falseAlarms).toBe(1)
  expect(result.misses).toBe(1)
  expect(result.unknownCoverage).toBe(2)
  expect(() => compareScouting(next.survey, checks)).toThrow()
})

test('Buddy exports an exclusive private survey and keeps rejected inputs off diagnostic streams', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-'))
  try {
    const target = join(root, 'survey.csv')
    const run = (source: string) => spawnSync('./buddy', ['farming:harvest', source, path('samples'), asOf, '--review', path('review'), '--survey', target], { encoding: 'utf8' })
    const rejected = run(path('samples'))
    expect(rejected.status).toBe(1)
    expect(rejected.stdout).toBe('')
    expect(rejected.stderr).not.toContain('plot-01')
    const accepted = run(path('plan'))
    expect(accepted.status).toBe(2)
    expect(statSync(target).mode & 0o777).toBe(0o600)
    const csv = readFileSync(target, 'utf8')
    expect(JSON.parse(accepted.stdout).surveySha256).toBe(hash(csv))
    expect(run(path('plan')).status).toBe(1)
    expect(readFileSync(target, 'utf8')).toBe(csv)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('a fully reviewed visit can include both outcomes and empty evidence never establishes readiness', async () => {
  const subset = plan.split('plot-03,')[0]!
  const observed = samples.split('s5,')[0]!.replace(hash(plan), hash(subset))
  const decisions = review.split('plot-03,')[0]!.replace(hash(samples), hash(observed))
  const complete = await reviewHarvest(subset, observed, asOf, decisions)
  expect(complete.status).toBe('reviewed')
  expect(complete.zones.map(z => z.decision)).toEqual(['ready', 'hold'])
  const blank = samples.split('s1,')[0]!
  const empty = await reviewHarvest(plan, blank, asOf, review.replace(hash(samples), hash(blank)))
  expect(empty.zones.every(z => z.decision === 'unknown' && z.reasons.includes('unsampled'))).toBe(true)
})

const independent = read('independent'), outcomes = read('outcomes')

test('independent moisture and later dispositions measure different things without changing frozen decisions', async () => {
  const result = await harvestAssessment(plan, samples, asOf, review, independent, outcomes)
  expect(result.survey).toBe((await reviewHarvest(plan, samples, asOf, review)).survey)
  const trial = result.report.validation!
  expect(trial.csv).toBe(read('checks'))
  expect(trial.falseReady).toEqual({ count: 1, total: 1, fraction: 1 })
  expect(trial.missedReady).toEqual({ count: 1, total: 1, fraction: 1 })
  expect(trial.coverage).toEqual({ count: 2, total: 4, fraction: 0.5 })
  expect(trial.dispositionCoverage.fraction).toBe(0.75)
  expect(trial.dispositionAgreement).toEqual({ count: 1, total: 2, fraction: 0.5 })
  expect(trial.zones[2]).toMatchObject({ check: 'present', decision: 'unknown', outcome: { disposition: 'harvested' }, dispositionAgrees: null })
  expect(trial.zones[3]).toMatchObject({ check: 'unchecked', outcome: null, reasons: ['unsampled'] })
  expect(trial.growerAuthenticated || trial.independenceVerified || result.report.harvestAuthorized).toBe(false)
})

test('withhold rate denominators when independent measurements cannot resolve readiness', async () => {
  const trial = (await harvestAssessment(plan, samples, asOf, review, independent.replace('7200', '6900').replace('6700', '6999'))).report.validation!
  expect(trial.zones[0]!.reasons).toContain('threshold-overlap')
  expect(trial.zones[1]!.reasons).toContain('conflicting-samples')
  expect(trial.falseReady.fraction).toBeNull()
  expect(trial.missedReady.fraction).toBeNull()
  expect(trial.dispositionAgreement.fraction).toBeNull()
  expect(trial.coverage.fraction).toBe(0)
  expect((await harvestAssessment(plan, samples, '2026-09-03T11:00:00Z', review, independent)).report.validation!.comparison.unchecked).toBe(4)
})

test('reject reused sites, copied IDs and dispositions for other visits, times or growers', async () => {
  for (const duplicate of [samples, independent.replace('i1,', 's6,'), independent.replace('500030000,4100010000', '500011000,4100011000')])
    await expect(harvestAssessment(plan, samples, asOf, review, duplicate)).rejects.toThrow()
  for (const bad of [
    outcomes.replace('399f46', '000000'), outcomes.replace('05ef3d', '000000'), outcomes.replace('grower-a', 'other'),
    outcomes.replace('plot-02', 'plot-01'), outcomes.replace('12:30:00', '10:59:59'), outcomes.replace('16:00:00', '18:00:01'),
    outcomes.replace('held', 'ready'), outcomes.replace('plot-01', 'unknown-zone'),
  ]) await expect(harvestAssessment(plan, samples, asOf, review, independent, bad)).rejects.toThrow()
  await expect(harvestAssessment(plan, samples, asOf, review, undefined, outcomes)).rejects.toThrow()
})

test('field maps retain zone bounds, dated sites, independent roles and a prediction-free survey key', async () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-map-')), target = join(root, 'review')
  try {
    const assessment = await harvestAssessment(plan, samples, asOf, review, independent, outcomes)
    const result = await writeHarvestField(target, assessment)
    const file = (name: string) => readFileSync(join(target, name), 'utf8')
    expect(hash(file('manifest.json'))).toBe(result.manifestSha256)
    expect(result.sites).toBe(12)
    expect(JSON.parse(file('report.json'))).toMatchObject({
      areaHa: { total: 1, ready: 0.25, hold: 0.25, unknown: 0.5 },
      validation: { areaHa: { comparable: 0.5, unresolved: 0.5, falseReady: 0.25, missedReady: 0.25 } },
    })
    const zones = JSON.parse(file('zones.geojson')).features
    const blind = JSON.parse(file('blind/locations.geojson')).features
    expect(zones).toHaveLength(4)
    expect(zones.map((z: { properties: { moistureBand: string } }) => z.properties.moistureBand)).toEqual(['within', 'above', 'unknown', 'unknown'])
    expect(zones[0].properties).toMatchObject({ minBp: 6500, maxBp: 6900 })
    for (const [i, zone] of zones.entries()) {
      expect(zone.properties.areaM2).toBe(2500)
      expect(zone.geometry.coordinates[0][0]).toEqual(zone.geometry.coordinates[0].at(-1))
      expect(blind[i].geometry).toEqual(zone.geometry)
    }
    expect(zones[0].geometry.coordinates[0][0]).toEqual([-117, 37.046222476])
    expect(zones[2].properties).toMatchObject({ decision: 'unknown', reasons: 'conflicting-samples', disposition: 'harvested' })
    expect(zones[3].properties.sites).toBe(0)
    expect(file('blind/locations.geojson')).not.toMatch(/ready|held|harvested|decision|reviewed|grower|sites|reason|areaHa|valueBp|moisture|minBp|maxBp/)
    expect(file('blind/checks.csv')).toBe(scoutingWorksheet(assessment.survey).csv)
    const sites = JSON.parse(file('sites.geojson')).features
    expect(sites[0].properties).toMatchObject({ sample: 's1', role: 'original', valueBp: 6700, collectedUtc: '2026-09-02T09:00:00Z' })
    expect(sites[2].properties).toMatchObject({ sample: 'i1', role: 'independent', valueBp: 7200 })
    await expect(writeHarvestField(target, assessment)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

const protocol = read('trial/plan'), observations = read('trial/samples'), signedReview = read('trial/review')
const repeats = read('trial/independent'), work = read('trial/outcomes')
async function score(log?: string, reference = repeats) {
  return (await harvestAssessment(protocol, observations, asOf, signedReview, reference, log)).report.validation!.trial!
}

test('freeze trial criteria before sampling and compare whole-field person time including losses', async () => {
  expect((await score(work))).toMatchObject({
    status: 'met', precommitmentVerified: false, timingVerified: false,
    labour: { baselineSeconds: 3600, assistedSeconds: 3000, savedSeconds: 600, savedFraction: 1 / 6 },
  })
  expect((await score(work.replace('3000', '3001')))).toMatchObject({ status: 'unmet', gates: { labour: false } })
  expect((await score(work.replace('3000', '3900'))).labour?.savedSeconds).toBe(-300)
  expect((await score())).toMatchObject({ status: 'incomplete', gates: { labour: null, dispositions: null } })
  expect((await score(work.replace(/^plot-02.*\n/m, ''))).status).toBe('incomplete')
  const outside = repeats.replace('6750', '7500').replace('6700', '7400')
  expect((await score(work.replace(hash(repeats), hash(outside)), outside))).toMatchObject({
    status: 'unmet', gates: { falseReady: false, missedReady: null, coverage: true },
  })
  expect((await score(undefined, repeats.replace('6750', '6900')))).toMatchObject({ status: 'unmet', gates: { falseReady: null, coverage: false } })
  expect((await score(undefined, repeats.replace('7200', '6700').replace('7300', '6700'))).gates.missedReady).toBe(false)
})

test('reject post-hoc criteria, mismatched methods, missing time and downgrade attempts', async () => {
  for (const altered of [protocol.replace('manual,assisted', 'manual,manual'),
    protocol.replace('10000,600', '10001,600'), protocol.replace('harvest-v2', 'harvest-v1')])
    await expect(reviewHarvest(altered, observations.replace(hash(protocol), hash(altered)), asOf)).rejects.toThrow()
  await expect(reviewHarvest(protocol.replace(',600\n', ',599\n'), observations, asOf)).rejects.toThrow()
  for (const bad of [work.replace('manual', 'other'), work.replace('3600', '0'), work.replace('3000', '-10'),
    work.replace('disposition-v2', 'disposition-v1'), work.replace('assisted,3000\n', '')]) await expect(score(bad)).rejects.toThrow()
  expect((await harvestAssessment(plan, samples, asOf, review, independent, outcomes)).report.validation!.trial).toBeNull()
})

const nextTime = '2026-09-03T11:00:00Z'

test('a recorded cut supersedes an apparent transition without rewriting the latest measurements', async () => {
  const next = await reviewHarvest(read('repeat/plan'), read('repeat/samples'), nextTime, read('repeat/review'))
  const compare = async (data: string) => {
    const first = await harvestAssessment(plan, samples, asOf, review, independent, data)
    return compareHarvestVisits(first.report, next)
  }
  const cut = outcomes.replace('14:00:00Z,held', '14:00:00Z,harvested')
  const result = await compare(cut)
  expect(result.requiresHarvestCheck).toBe(true)
  expect(result.reviewAreaHa).toEqual({ ready: 0, hold: 0, unknown: 0.5, verifyHarvest: 0.5 })
  expect(next.areaHa).toEqual({ total: 1, ready: 0.25, hold: 0, unknown: 0.75 })
  expect(result.zones.map(z => z.reviewStatus)).toEqual(['unknown', 'verify-harvest', 'verify-harvest', 'unknown'])
  expect(result.zones[1]).toMatchObject({ previous: 'hold', current: 'ready', change: 'verify-harvest' })
  expect(result.zones[3]!.priorOutcome).toBeNull()
  const later = cut.replace('2026-09-02T18', '2026-09-03T18').replace('2026-09-02T14', '2026-09-03T14')
  expect((await compare(later)).reviewAreaHa).toEqual({ ready: 0.25, hold: 0, unknown: 0.5, verifyHarvest: 0.25 })
  expect((await compare(later)).zones[1]).toMatchObject({ priorOutcome: null, change: 'hold-to-ready' })
  expect((await compare(later.replace('2026-09-03T14', '2026-09-03T11'))).zones[1]!.change).toBe('verify-harvest')
})

test('repeat decisions require the same field, rules and boundaries with new measurements after the previous cutoff', async () => {
  const first = await reviewHarvest(plan, samples, asOf, review)
  const original = read('repeat/plan')
  async function revisit(input: string, measurements = read('repeat/samples')) {
    const updated = measurements.replace(hash(original), hash(input))
    const decisions = read('repeat/review').replace(hash(read('repeat/samples')), hash(updated))
    return reviewHarvest(input, updated, nextTime, decisions)
  }
  const next = await revisit(original)
  const comparison = compareHarvestVisits(first, next)
  expect(comparison.zones.map(z => z.change)).toEqual(['recheck', 'hold-to-ready', 'recheck', 'recheck'])
  expect(comparison.zones[0]!.currentReasons).toEqual(['insufficient-sites'])
  expect(comparison.harvestAuthorized).toBe(false)
  expect(() => compareHarvestVisits(next, first)).toThrow()
  for (const changed of [
    original.replace('field-a', 'field-b'), original.replace('visit-02', 'visit-01'),
    original.replace('rev-03', 'rev-04'), original.replace('synthetic', 'field'),
    original.replace('6500', '6600'), original.replace('trial-a', 'trial-b'),
    original.replace('500000000', '500000001'), original.replace('32611', '32612'),
  ]) {
    const other = await revisit(changed)
    expect(() => compareHarvestVisits(first, other)).toThrow()
  }
  const replay = await revisit(original, read('repeat/samples').replace('2026-09-03T09:00', '2026-09-02T11:00'))
  expect(() => compareHarvestVisits(first, replay)).toThrow()
  const reordered = await revisit(original.replace(/(plot-01,.*\n)(plot-02,.*\n)/, '$2$1'))
  expect(compareHarvestVisits(first, reordered).zones[0]!.change).toBe('hold-to-ready')
})

test('a complete return visit still needs grower checks after a recorded cut', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-cut-'))
  try {
    const measurements = read('repeat/samples').replace('6800,50', '7300,50').trimEnd() + '\n'
      + 'r2,plot-01,500030000,4100030000,500,2026-09-03T09:05:00Z,whole-plant-wet-basis,6700,50\n'
      + 'r7,plot-04,500060000,4100060000,500,2026-09-03T09:30:00Z,whole-plant-wet-basis,6700,50\n'
      + 'r8,plot-04,500080000,4100080000,500,2026-09-03T09:35:00Z,whole-plant-wet-basis,6700,50\n'
    const decisions = read('repeat/review').replace(hash(read('repeat/samples')), hash(measurements)).trimEnd()
      + '\nplot-04,grower-a,2026-09-03T10:00:00Z,ready\n'
    const input = join(root, 'readings.csv'), reviewed = join(root, 'decisions.csv')
    writeFileSync(input, measurements)
    writeFileSync(reviewed, decisions)
    const run = () => spawnSync('./buddy', ['farming:harvest', path('repeat/plan'), input, nextTime,
      '--review', reviewed, '--previous', root, '--since', asOf], { encoding: 'utf8' })
    for (const name of ['plan', 'samples', 'review']) writeFileSync(join(root, name + '.csv'), read(name))
    expect(run().status).toBe(0)
    writeFileSync(join(root, 'outcomes.csv'), outcomes)
    expect(run().status).toBe(1)
    writeFileSync(join(root, 'independent.csv'), independent)
    const flagged = run()
    expect(flagged.status).toBe(2)
    expect(JSON.parse(flagged.stdout)).toMatchObject({ status: 'reviewed', repeat: { requiresHarvestCheck: true } })
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('Buddy retains the earlier evidence privately and keeps the blind worksheet free of decision history', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-repeat-'))
  try {
    const target = join(root, 'field')
    const run = (...extra: string[]) => spawnSync('./buddy', ['farming:harvest', path('repeat/plan'), path('repeat/samples'),
      nextTime, '--review', path('repeat/review'), '--field', target, ...extra], { encoding: 'utf8' })
    expect(run('--previous', 'examples/harvest').status).toBe(1)
    expect(run('--since', asOf).status).toBe(1)
    const accepted = run('--previous', 'examples/harvest', '--since', asOf)
    expect(accepted.status).toBe(2)
    const file = (name: string) => readFileSync(join(target, name), 'utf8')
    expect(JSON.parse(file('report.json')).repeat).toEqual(JSON.parse(accepted.stdout).repeat)
    expect(file('previous/review.csv')).toBe(review)
    expect(file('previous/outcomes.csv')).toBe(outcomes)
    expect(file('previous/independent.csv')).toBe(independent)
    expect(JSON.parse(file('zones.geojson')).features[2].properties).toMatchObject({
      reviewStatus: 'verify-harvest', previousDisposition: 'harvested', previousRecordedUtc: '2026-09-02T16:00:00Z', change: 'verify-harvest',
    })
    expect(file('blind/locations.geojson')).not.toContain('harvested')
    expect(file('blind/locations.geojson')).not.toContain('reviewStatus')
    expect(JSON.parse(file('zones.geojson')).features[1].properties.change).toBe('hold-to-ready')
    expect(file('blind/locations.geojson')).not.toContain('change')
    expect(file('blind/checks.csv')).not.toContain('hold-to-ready')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('measure unequal harvest plots without letting checked hectares fill unknown decisions', async () => {
  // Extend only the unsampled northeast plot from 50 to 450 metres wide.
  const expanded = plan.replace('500100000,4100100000', '500500000,4100100000')
  const primary = samples.replace(hash(plan), hash(expanded))
  const checks = independent.replace(hash(plan), hash(expanded))
  const signed = review.replace(hash(samples), hash(primary))
  const { report } = await harvestAssessment(expanded, primary, asOf, signed, checks)
  expect(report.areaHa).toEqual({ total: 3, ready: 0.25, hold: 0.25, unknown: 2.5 })
  expect(report.validation!.coverage.fraction).toBe(0.5)
  expect(report.validation!.areaHa).toEqual({
    comparable: 0.5, falseReady: 0.25, missedReady: 0.25, unresolved: 2.5,
  })
  const unreviewed = await harvestAssessment(expanded, primary, asOf, undefined, checks)
  expect(unreviewed.report.areaHa.unknown).toBe(3)
  expect(unreviewed.report.validation!.areaHa).toEqual({ comparable: 0, falseReady: 0, missedReady: 0, unresolved: 3 })
  const incomplete = await harvestAssessment(expanded, primary, asOf, signed, checks.replace(/^i2,.*\n/m, ''))
  expect(incomplete.report.validation!.areaHa).toEqual({ comparable: 0.25, falseReady: 0, missedReady: 0.25, unresolved: 2.75 })
})

test('Buddy rejects an earlier independent check before publishing either output and accepts the next second', () => {
  const root = mkdtempSync(join(tmpdir(), 'harvest-window-'))
  try {
    const field = join(root, 'field'), survey = join(root, 'survey.csv')
    function run(time: string) {
      const file = (name: string) => join(root, name + '.csv')
      for (const [name, text] of Object.entries(harvestRevisit(time))) writeFileSync(file(name), text)
      return spawnSync('./buddy', ['farming:harvest', file('plan'), file('samples'), '2026-09-02T14:00:00Z',
        '--review', file('review'), '--independent', file('independent'), '--previous', 'examples/harvest',
        '--since', asOf, '--field', field, '--survey', survey], { encoding: 'utf8' })
    }
    const rejected = run(asOf)
    expect(rejected.status).toBe(1)
    expect(rejected.stderr).toContain('Independent samples')
    expect(existsSync(field)).toBe(false)
    expect(existsSync(survey)).toBe(false)
    const accepted = run('2026-09-02T11:00:01Z')
    expect(accepted.status).toBe(2)
    const { repeat, validation } = JSON.parse(accepted.stdout)
    expect(repeat.currentIndependentSha256).toBe(hash(readFileSync(join(field, 'independent.csv'), 'utf8')))
    expect(repeat.previousDispositionSha256).toBe(hash(outcomes))
    expect(validation.falseReady).toEqual({ count: 0, total: 1, fraction: 0 })
    expect(readFileSync(join(field, 'blind/checks.csv'), 'utf8')).not.toContain(repeat.currentIndependentSha256)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)
