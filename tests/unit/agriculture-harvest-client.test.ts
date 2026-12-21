import { harvestRevisit } from '../../scripts/harvest-revisit-fixture'
import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { harvestArea, harvestMap, harvestRows, readHarvestVisit } from '../../resources/functions/drone/agriculture/harvest-client'
import { compareHarvestVisits } from '../../resources/functions/drone/agriculture/harvest'
import { compareScouting } from '../../resources/functions/drone/agriculture/scouting'

const at = '2026-09-02T11:00:00Z'
const file = (name: string, folder = '') => new File([readFileSync('examples/harvest/' + folder + name + '.csv')], name + '.csv')
const plan = file('plan'), samples = file('samples'), review = file('review')

test('local harvest review retains unknowns and matches the separate scouting comparison', async () => {
  const initial = await readHarvestVisit([samples, plan], at)
  expect(initial.zones.every(z => z.decision === 'unknown')).toBe(true)
  expect(harvestMap(initial, 'plot-01', false)).toMatchObject({ moisture: 'within', decision: 'unknown', range: '65% to 69%' })
  expect(harvestMap(initial, 'plot-02', true)?.moisture).toBe('above')
  expect(harvestMap(initial, 'plot-03', true)?.moisture).toBe('unknown')
  expect(initial.validation).toBeUndefined()
  const result = await readHarvestVisit([file('outcomes'), review, samples, plan, file('independent')], at)
  const rows = harvestRows(result)
  expect(rows.map(r => r.decision)).toEqual(['ready', 'hold', 'unknown', 'unknown'])
  expect(rows[2]).toMatchObject({ outcome: 'harvested', reasons: 'conflicting samples', check: 'within range' })
  expect(rows[0]!.readings).toContain('67% ± 0.5 pp')
  expect(result.validation!.comparison).toEqual(compareScouting(
    'scouting-v1,synthetic,harvest-ready,h-' + new Bun.CryptoHasher('sha256').update(JSON.stringify([
      result.planSha256, result.samplesSha256, result.reviewSha256, at,
    ])).digest('hex').slice(0, 62) + '\nsample,prediction\nplot-01,flagged\nplot-02,clear\nplot-03,unknown\nplot-04,unknown\n',
    readFileSync('examples/harvest/checks.csv', 'utf8'),
  ))
})

test('refuse ambiguous file selections and invalid bytes before displaying any decisions', async () => {
  for (const files of [
    [plan], [plan, review], [plan, samples, samples], [plan, samples, file('checks')],
    [plan, samples, file('outcomes')], [plan, file('samples', 'trial/')],
    [plan, new File([], 'samples.csv')], [plan, new File([new Uint8Array(1048577)], 'samples.csv')],
    [plan, new File([new Uint8Array([255])], 'samples.csv')], [plan, new File(['\uFEFF', samples], 'samples.csv')],
  ]) await expect(readHarvestVisit(files, at)).rejects.toThrow()
})

test('north-up overview preserves missing and contradictory evidence across selection and zoom', async () => {
  const report = await readHarvestVisit([plan, samples, review, file('independent'), file('outcomes')], at)
  const field = harvestMap(report, 'plot-01', false)!
  expect(field.plots.map(p => p.status)).toEqual(['False ready', 'Missed ready', 'Unknown', 'Unknown'])
  expect(field.plots.map(p => [p.x, p.y])).toEqual([[16, 160], [160, 160], [16, 16], [160, 16]])
  expect(field.original[0]!.x).toBeCloseTo(44.8)
  expect(field.original[0]!.y).toBeCloseTo(275.2)
  expect(field.independent[0]!.x).toBeCloseTo(102.4)
  expect(field.independent[0]!.text).toContain('2026-09-02T09:30:00Z')
  const zoom = harvestMap(report, 'plot-03', true)!
  expect(zoom.visible.map(p => p.id)).toEqual(['plot-03'])
  expect(zoom).toMatchObject({ decision: 'unknown', widthM: 50, heightM: 50, reasons: 'conflicting samples', outcome: { disposition: 'harvested' } })
  expect(zoom.independent[0]!.x).toBeCloseTo(188.8)
  expect(zoom.independent[0]!.y).toBeCloseTo(246.4)
  expect(harvestMap(report, 'plot-04', true)).toMatchObject({ original: [], independent: [], decision: 'unknown' })
  expect(harvestMap(report, 'other', false)).toBeNull()
  expect(harvestMap(null, '', false)).toBeNull()
})

test('no independent sampling leaves calls unconfirmed and equal distances use equal scales', async () => {
  const original = await readHarvestVisit([plan, samples, review], at)
  expect(harvestMap(original, '', false)!.plots.map(p => p.status)).toEqual(['Unconfirmed', 'Unconfirmed', 'Unknown', 'Unknown'])
  const trial = await readHarvestVisit(['plan', 'samples', 'review', 'independent'].map(name => file(name, 'trial/')), at)
  const map = harvestMap(trial, 'plot-02', false)!
  expect(map.focus).toMatchObject({ width: 144, height: 144, y: 88 })
  expect(map.plots.map(p => p.status)).toEqual(['Ready agreed', 'Hold agreed'])
})

test('keep a small positive harvest area distinct from zero', () => {
  expect(harvestArea(0)).toBe('0 ha')
  expect(harvestArea(1e-10)).toBe('Under 0.001 ha')
  expect(harvestArea(0.001)).toBe('0.001 ha')
  expect(harvestArea(1.2358)).toBe('1.236 ha')
})

test('site ages use the frozen cutoff and expire separately even in the same zone', async () => {
  const inspect = async (time: string) => harvestMap(await readHarvestVisit([plan, samples, review], '2026-09-02T' + time + 'Z'), 'plot-01', true)!
  const boundary = await inspect('15:00:00')
  expect(boundary.decision).toBe('ready')
  expect(boundary.original[0]!.evidence).toBe('66.5% to 67.5% · within range · Within age limit at cutoff · Last included time 2026-09-02T15:00:00Z')
  const expired = await inspect('15:00:01')
  expect(expired.decision).toBe('unknown')
  expect(expired.original[0]!.evidence).toContain('Stale at cutoff')
  expect(expired.original[1]!.evidence).toContain('Within age limit at cutoff')
})

test('site intervals distinguish exact limits, partial overlap and wholly dry samples', async () => {
  for (const [reading, label] of [['6550', 'within range'], ['6450', 'overlaps a limit'], ['6449', 'below range']] as const) {
    const changed = new File([(await samples.text()).replace('6700,50', reading + ',50')], 'samples.csv')
    const zone = harvestMap(await readHarvestVisit([plan, changed], at), 'plot-01', false)!
    expect(zone.original[0]!.evidence).toContain(label)
    expect(zone.decision).toBe('unknown')
  }
})

test('a prior harvest takes priority on the map even for a newly ready zone', async () => {
  const cut = (await file('outcomes').text()).replace('14:00:00Z,held', '14:00:00Z,harvested')
  const earlier = await readHarvestVisit([plan, samples, review, file('independent'), new File([cut], 'outcomes.csv')], at)
  const current = await readHarvestVisit(['plan', 'samples', 'review'].map(name => file(name, 'repeat/')), '2026-09-03T11:00:00Z')
  const repeat = compareHarvestVisits(earlier, current)
  const map = harvestMap(current, 'plot-02', true, repeat)!
  expect(map.visible).toHaveLength(1)
  expect(map.focus).toMatchObject({
    status: 'Verify harvest', assessment: 'Unconfirmed', verifyRecordedUtc: '2026-09-02T14:00:00Z',
  })
  expect(map.decision).toBe('ready')
  expect(map.verify).toEqual({ count: 2, next: 'plot-03' })
  expect(map.ready).toMatchObject({ count: 0, min: 0, max: 0 })
  expect(map.hold).toMatchObject({ count: 0, min: 0, max: 0 })
  expect(harvestRows(current, repeat)[1]).toMatchObject({ decision: 'ready', verifyRecordedUtc: '2026-09-02T14:00:00Z' })
  expect(harvestMap(current, 'plot-02', true)?.focus.status).toBe('Unconfirmed')
  expect(harvestMap(current, 'plot-04', true, repeat)?.focus.status).toBe('Unknown')
  expect(() => harvestMap(earlier, '', false, repeat)).toThrow()
  expect(() => harvestRows(earlier, repeat)).toThrow()
})

test('harvest rechecks cycle by decision and distinguish unresolved references from unknown decisions', async () => {
  const missing = await readHarvestVisit([plan, samples, review], at)
  const start = harvestMap(missing, 'plot-04', true)!
  expect(start.ready).toEqual({ count: 1, next: 'plot-01', min: 0, max: 1 })
  expect(start.hold).toEqual({ count: 1, next: 'plot-02', min: 0, max: 1 })
  expect(start.unknowns).toEqual({ count: 2, next: 'plot-03' })
  expect(harvestMap(missing, 'plot-03', true)?.unknowns.next).toBe('plot-04')
  const partial = new File([(await file('independent').text()).replace('7200', '6900')], 'independent.csv')
  const visit = await readHarvestVisit([plan, samples, review, partial], at)
  const map = harvestMap(visit, 'plot-02', false)!
  expect(map.ready).toEqual(start.ready)
  expect(map.hold).toEqual({ count: 0, next: undefined, min: 1, max: 1 })
  expect(map.unknowns).toEqual(start.unknowns)
  expect(visit.validation!.comparison.errorBounds.falseAlarms).toMatchObject({ min: map.ready.min, max: map.ready.max })
  expect(visit.validation!.comparison.errorBounds.misses).toMatchObject({ min: map.hold.min, max: map.hold.max })
})

test('same-day returns require new independent checks even if earlier readings still meet the age limit', async () => {
  const previous = await readHarvestVisit([plan, samples, review, file('independent')], at)
  const revisit = (utc: string) => readHarvestVisit(Object.entries(harvestRevisit(utc))
    .map(([name, text]) => new File([text], name + '.csv')), '2026-09-02T14:00:00Z')
  for (const time of ['2026-09-02T09:40:00Z', '2026-09-02T10:59:59Z', at]) {
    const current = await revisit(time)
    expect(current.validation?.zones[1]?.check).toBe('present')
    expect(() => compareHarvestVisits(previous, current)).toThrow('Independent samples')
  }
  const current = await revisit('2026-09-02T11:00:01Z')
  const repeat = compareHarvestVisits(previous, current)
  expect(repeat.zones[1]?.change).toBe('hold-to-ready')
  expect(repeat.currentIndependentSha256).toBe(current.validation!.independentSha256)
  expect(repeat.previousIndependentSha256).toBe(previous.validation!.independentSha256)
  const swapped = await revisit(at)
  expect(swapped.surveySha256).toBe(current.surveySha256)
  expect(() => harvestMap(swapped, '', false, repeat)).toThrow()
  expect(() => harvestRows(swapped, repeat)).toThrow()
})
