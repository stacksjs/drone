import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reviewHarvest } from '../../resources/functions/drone/agriculture/harvest'
import { compareScouting, scoutingWorksheet } from '../../resources/functions/drone/agriculture/scouting'

const path = (name: string) => `examples/harvest/${name}.csv`
const read = (name: string) => readFileSync(path(name), 'utf8')
const plan = read('plan'), samples = read('samples'), review = read('review')
const asOf = '2026-09-02T11:00:00Z'
const hash = (data: string) => createHash('sha256').update(data).digest('hex')
function withSamples(text: string) {
  return reviewHarvest(plan, text, asOf, review.replace(hash(samples), hash(text)))
}

test('review every declared zone and retain source measurements even when the grower reports hold', () => {
  const result = reviewHarvest(plan, samples, asOf, review)
  expect(result.zones.map(z => z.decision)).toEqual(['ready', 'hold', 'unknown', 'unknown'])
  expect(result.zones[2]!.reasons).toEqual(['conflicting-samples'])
  expect(result.zones[3]!.reasons).toContain('unsampled')
  expect(result.zones[2]!.samples.map(s => s.valueBp)).toEqual([6800, 7300])
  expect(result.harvestAuthorized).toBe(false)
  expect(result.status).toBe('partial')
  expect(reviewHarvest(plan, samples, asOf).zones.every(z => z.decision === 'unknown')).toBe(true)
  expect(reviewHarvest(plan, samples, asOf, review.replace(',ready', ',hold')).zones[0]!.reasons).toEqual(['review-disagreement'])
  expect(reviewHarvest(plan, samples, asOf, review.replace(',ready', ',defer')).zones[0]!.reasons).toEqual(['deferred'])
})

test('require the entire error interval inside the agreed band and every site within the age limit', () => {
  expect(withSamples(samples.replace('6700', '6550')).zones[0]!.decision).toBe('ready')
  expect(withSamples(samples.replace('6700', '6549')).zones[0]!.reasons).toContain('threshold-overlap')
  expect(withSamples(samples.replace('6800', '6851')).zones[0]!.decision).toBe('unknown')
  expect(withSamples(samples.replace(/^s2,.*\n/m, '')).zones[0]!.reasons).toContain('insufficient-sites')
  expect(reviewHarvest(plan, samples, '2026-09-02T15:00:00Z', review).zones[0]!.decision).toBe('ready')
  expect(reviewHarvest(plan, samples, '2026-09-02T15:00:01Z', review).zones[0]!.reasons).toEqual(['stale'])
  expect(withSamples(samples.replace('7200', '6400')).zones[1]!.reasons).toContain('conflicting-samples')
})

test('refuse mismatched plans, impossible dates, unverifiable site membership and duplicate evidence', () => {
  for (const bad of [
    samples.replace('s2,', 's1,'), samples.replace('plot-01', 'plot-02'), samples.replace('plot-01', 'plot-77'),
    samples.replace('500010000', '500000500'), samples.replace('500010000,4100010000', '500031000,4100031000'),
    samples.replace('whole-plant', 'kernel'), samples.replace('6700,50', '9900,101'),
    samples.replace('2026-09-02', '2026-08-31'), samples.replace('2026-09-02', '2026-09-31'),
    samples.replace('09:00:00', '11:00:01'), samples.replace('6700', '6.7e3'),
  ]) expect(() => withSamples(bad)).toThrow()
  for (const bad of [plan.replace('field-a', 'field-b'), plan.replace('rev-03', 'rev-04'), plan.replace('6500', '6400')])
    expect(() => reviewHarvest(bad, samples, asOf, review)).toThrow()
  for (const bad of [plan.replace('32611', '4326'), plan.replace('plot-02', 'plot-01'), plan.replace('500050000', '500050001'), plan.replace('6500', '6900')])
    expect(() => reviewHarvest(bad, samples.replace(hash(plan), hash(bad)), asOf)).toThrow()
  for (const bad of [review.replace('plot-02', 'plot-01'), review.replace('grower-a', 'grower-b'), review.replace('10:00:00', '09:24:59'), review.replace('10:00:00', '11:00:01')])
    expect(() => reviewHarvest(plan, samples, asOf, bad)).toThrow()
  expect(() => reviewHarvest(plan, samples.replace('6700', '6701'), asOf, review)).toThrow()
})

test('blind ground checks cannot transfer between evidence sets with identical readiness labels', () => {
  const first = withSamples(samples), next = withSamples(samples.replace('6700', '6701'))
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

test('a fully reviewed visit can include both outcomes and empty evidence never establishes readiness', () => {
  const subset = plan.split('plot-03,')[0]!
  const observed = samples.split('s5,')[0]!.replace(hash(plan), hash(subset))
  const decisions = review.split('plot-03,')[0]!.replace(hash(samples), hash(observed))
  const complete = reviewHarvest(subset, observed, asOf, decisions)
  expect(complete.status).toBe('reviewed')
  expect(complete.zones.map(z => z.decision)).toEqual(['ready', 'hold'])
  const blank = samples.split('s1,')[0]!
  const empty = reviewHarvest(plan, blank, asOf, review.replace(hash(samples), hash(blank)))
  expect(empty.zones.every(z => z.decision === 'unknown' && z.reasons.includes('unsampled'))).toBe(true)
})
