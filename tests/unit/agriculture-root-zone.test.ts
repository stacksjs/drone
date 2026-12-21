import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { rootWalk } from '../../resources/functions/drone/agriculture/root-export'
import { compareRoots, rootPlan } from '../../resources/functions/drone/agriculture/root-zone'

const path = 'examples/roots/plan.json'
const read = (file: string) => readFileSync(file, 'utf8')
const source = read(path), plan = rootPlan(source), now = 1796641500000
const checks = () => new Map([200, 450].map(depth => [depth, read('examples/roots/checks/' + depth + '.json')]))
function changed(patch: Record<string, unknown>) {
  const data = checks(), file = JSON.parse(data.get(450)!)
  Object.assign(file.readings[0], patch)
  data.set(450, JSON.stringify(file))
  return data
}

test('University of Minnesota Extension three-foot soil profile table in millimetres', () => {
  const layers = [150, 450, 750].map((depthMm, i) => ({
    depthMm, thicknessMm: 304.8, fieldCapacityPpm: [160000, 150000, 110000][i], wiltingPpm: [60000, 60000, 40000][i],
  }))
  const profile = rootPlan(JSON.stringify({ ...JSON.parse(source), indices: [0], layers }))
  const base = JSON.parse(checks().get(200)!).readings[0]
  const data = new Map<number, string>()
  for (const [i, { sheet }] of profile.layers.entries()) {
    const { planSha256, visitSha256, depthMm } = sheet
    const reading = { ...base, depthMm, readingId: 'probe-' + i, waterPpm: i ? 100000 : 130000, errorPpm: 0 }
    data.set(depthMm, JSON.stringify({ version: 1, planSha256, visitSha256, readings: [reading] }))
  }
  const result = compareRoots(profile, data, now)
  expect(result.availableCapacityMm).toBe(79.248)
  expect(result.triggerMm).toBe(39.624)
  expect(result.sites[0]?.interval).toEqual({ lowMm: 27.432, highMm: 27.432 })
  expect(result.sites[0]?.decision).toBe('below-trigger')
})

test('unknown layers stay unknown and uncertainty crosses the grower trigger', () => {
  const result = compareRoots(plan, checks(), now)
  expect(result.sites.map(s => s.decision)).toEqual(['review-irrigation', 'below-trigger', 'recheck', 'unavailable'])
  expect(result.sites[3]?.missingDepthsMm).toEqual([450])
  expect(result.sites[2]?.interval).toEqual({ lowMm: 48, highMm: 60 })
  expect(compareRoots(plan, new Map(), now).sites.every(s => !s.interval && s.decision === 'unavailable')).toBe(true)
  expect(result.prescriptionCreated).toBe(false)
  expect(result.irrigationNeedVerified).toBe(false)
})

test('inclusive comparison uses exact ppm and clips each layer before summation', () => {
  const first = (waterPpm: number) => compareRoots(plan, changed({ waterPpm, errorPpm: 0 }), now).sites[0]!
  expect(first(244999).decision).toBe('review-irrigation')
  expect(first(245000).decision).toBe('recheck')
  expect(first(264999).decision).toBe('recheck')
  expect(first(265000).decision).toBe('below-trigger')
  expect(first(800000).interval?.lowMm).toBe(43.4997)
  expect(first(0).interval?.lowMm).toBe(91.4997)
})

test('time and location bounds include instrument uncertainty', () => {
  for (const [reason, patch] of Object.entries({
    future: { measuredAtMs: now }, stale: { measuredAtMs: now - 3600000 },
    'time-skew': { measuredAtMs: 1796641210000 - 600000 }, registration: { eastM: 500001.26 },
  })) {
    const site = compareRoots(plan, changed(patch), now).sites[0]!
    expect(site.reasons).toContain(reason)
    expect(site.interval).toBeNull()
    expect(site.contributions).toBeNull()
  }
})

test('rejects foreign, duplicate and mislabelled inputs', () => {
  for (const patch of [{ depthMm: 200 }, { readingId: 'r-200-0' }, { index: 1 }, { index: 9 }, { waterPpm: -1 }])
    expect(() => compareRoots(plan, changed(patch), now)).toThrow()
  expect(() => compareRoots(rootPlan(source + ' '), checks(), now)).toThrow()
  expect(() => compareRoots(plan, checks().set(450, checks().get(200)!), now)).toThrow()
  expect(() => compareRoots(plan, checks().set(100, '{}'), now)).toThrow()
  for (const [from, to] of [['450', '300'], ['500000,\n  "layers"', '0,\n  "layers"'], ['100000 }', '300000 }'], ['[0, 1', '[0, 0']])
    expect(() => rootPlan(source.replace(from!, to!))).toThrow()
})

test('write-once private output separates the blind sheets and rejects unexpected files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'root-survey-'))
  try {
    const out = join(dir, 'out'), empty = join(dir, 'empty'), link = join(dir, 'link')
    await rootWalk(path, out)
    for (const file of ['200/soil-walk.json', '450/soil-walk.json', 'locations.geojson'])
      expect(read(join(out, 'blind', file))).not.toMatch(/grower|depletion|fieldCapacity|wilting|contributions|excess|returnVisit|collectDepthsMm|latestUpperBoundMs/)
    await expect(rootWalk(path, out)).rejects.toThrow()
    mkdirSync(empty)
    symlinkSync(empty, link)
    await expect(rootWalk(path, join(dir, 'review'), link, String(now))).rejects.toThrow()
    const result = await rootWalk(path, join(dir, 'partial'), empty, String(now))
    expect(result.unresolved).toBe(4)
    const map = JSON.parse(read(join(dir, 'partial', 'review.geojson')))
    expect(map.features[0].properties).toMatchObject({
      recheckDepthsMm: '200,450', collectDepthsMm: '200,450', additionalDepthsMm: '', latestUpperBoundMs: null,
    })
    await rootWalk(path, join(dir, 'later'), 'examples/roots/checks', '1796644809801')
    const later = JSON.parse(read(join(dir, 'later', 'review.geojson')))
    expect(later.features[0].properties).toMatchObject({
      recheckDepthsMm: '200', collectDepthsMm: '200,450', additionalDepthsMm: '450', latestUpperBoundMs: null,
    })
    writeFileSync(join(empty, 'unknown.json'), '{}')
    await expect(rootWalk(path, join(dir, 'review'), empty, String(now))).rejects.toThrow()
  }
  finally { rmSync(dir, { recursive: true, force: true }) }
})

import { irrigationReview } from '../../resources/functions/drone/agriculture/irrigation-client'

const utc = '2026-12-07T11:05:00Z'
const planFile = new File([source], 'plan.json')
const depthFile = (depth: number) => new File([checks().get(depth)!], depth + '.json')

test('offline map matches native review and preserves north-up sample centres, uncertainty and missing depths', async () => {
  const report = await irrigationReview([depthFile(450), planFile, depthFile(200)], utc)
  expect(report.unresolved).toEqual([2, 3])
  expect(report.sites[3]?.layers.map(layer => layer.followUp)).toEqual(['', 'Collect the missing reading.'])
  expect(report.comparison).toEqual(compareRoots(plan, checks(), now))
  expect(report.sites.map(s => s.label)).toEqual(['Review irrigation', 'Below threshold', 'Recheck', 'Unavailable'])
  expect(report.sites.map(s => [s.x, s.y])).toEqual([[16, 52], [88, 52], [160, 52], [232, 52]])
  expect(report.sites[2]?.range).toBe('48 to 60 mm')
  expect(report.sites[3]?.layers[1]).toMatchObject({ depth: 450, value: 'Missing', location: '', time: '' })
  expect(report.sites[0]?.layers[1]?.time).toContain('2026-12-07T11:00:40.000Z')
  for (const files of [[planFile], [planFile, depthFile(200)]]) {
    const incomplete = await irrigationReview(files, utc)
    expect(incomplete.sites.every(s => s.range === 'Unavailable' && s.missingDepthsMm.includes(450))).toBe(true)
  }
  const stale = await irrigationReview([planFile, depthFile(200), depthFile(450)], '2026-12-07T13:05:00Z')
  expect(stale.sites.every(site => site.interval === null && site.reasons.includes('stale'))).toBe(true)
})

test('profile timing includes both clock bounds and expires at the first limiting depth', async () => {
  const review = async (utc: string, data = checks()) =>
    (await irrigationReview([planFile, ...Array.from(data, ([depth, json]) => new File([json], depth + '.json'))], utc)).sites[0]!
  const first = '2026-12-07T11:00:40.200Z', last = '2026-12-07T12:00:09.800Z'
  expect((await review(first)).timing).toContain(first + ' through ' + last + ' inclusive. First to expire · 200 mm.')
  for (const time of [first, last]) expect((await review(time)).decision).toBe('review-irrigation')
  expect((await review('2026-12-07T11:00:40.199Z')).reasons).toEqual(['future'])
  const expired = await review('2026-12-07T12:00:09.801Z')
  expect(expired.interval).toBeNull()
  expect(expired.rechecks).toEqual([{ depthMm: 200, reasons: ['stale'] }])
  expect((await review(utc, changed({ measuredAtMs: 1796641210000 }))).timing).toContain('200, 450 mm')
  expect((await review(utc, changed({ measuredAtMs: 1796640610000 }))).timing).toContain('too far apart')
  expect((await review(utc, new Map())).timing).toContain('unavailable')
})

test('offline review rejects mixed plans, misnamed returns, duplicates, malformed files and normalized calendar dates', async () => {
  for (const files of [[], [depthFile(200)], [planFile, planFile], [planFile, depthFile(200), depthFile(200)],
    [planFile, new File([depthFile(200)], '450.json')], [planFile, new File([depthFile(450)], 'other.json')],
    [new File([source + ' '], 'plan.json'), depthFile(200)], [new File(['\uFEFF', source], 'plan.json')],
    [planFile, new File([new Uint8Array([255])], '200.json')]]) {
    await expect(irrigationReview(files, utc)).rejects.toThrow()
  }
  for (const time of ['2027-02-29T11:05:00Z', '2026-12-07T11:05:00', '', '2026-12-07T09:00:00Z'])
    await expect(irrigationReview([planFile], time)).rejects.toThrow()
})

test('rechecks isolate bad depths and preserve profile-wide conflicts', () => {
  const baseline = compareRoots(plan, checks(), now)
  expect(baseline.sites.map(site => site.rechecks)).toEqual([
    [], [], [{ depthMm: 200, reasons: ['threshold-overlap'] }, { depthMm: 450, reasons: ['threshold-overlap'] }],
    [{ depthMm: 450, reasons: ['missing'] }],
  ])
  const first = (patch: Record<string, unknown>) => compareRoots(plan, changed(patch), now).sites[0]!
  expect(first({ eastM: 500001.26, measuredAtMs: now }).rechecks)
    .toEqual([{ depthMm: 450, reasons: ['registration', 'future'] }])
  expect(first({ measuredAtMs: now - 3600000 }).rechecks).toEqual([
    { depthMm: 200, reasons: ['time-skew'] }, { depthMm: 450, reasons: ['stale', 'time-skew'] },
  ])
  expect(compareRoots(plan, new Map(), now).sites[0]?.rechecks).toEqual([
    { depthMm: 200, reasons: ['missing'] }, { depthMm: 450, reasons: ['missing'] },
  ])
})

test('Colorado profile keeps excess in two wet layers separate from depletion below', async () => {
  const dir = 'examples/roots/colorado/'
  const text = read(dir + 'plan.json')
  const profile = rootPlan(text)
  const data = new Map([75, 300, 600, 900].map(depth => [depth, read(dir + 'checks/' + depth + '.json')]))
  const review = () => compareRoots(profile, data, 1343131200000)
  const files = [new File([text], 'plan.json'), ...Array.from(data, ([depth, json]) => new File([json], depth + '.json'))]
  const app = await irrigationReview(files, '2012-07-24T12:00:00Z')
  expect(app.comparison).toEqual(review())
  expect(app.sites[0]?.range).toBe('24.9 mm')
  expect(app.sites[0]?.layers[0]?.excess).toBe('Above field capacity by 2.55 mm.')
  const site = review().sites[0]!
  expect(site.interval).toEqual({ lowMm: 24.9, highMm: 24.9 })
  expect(site.contributions?.map(l => [l.depthMm, l.depletion.lowMm, l.excess.lowMm])).toEqual([
    [75, 0, 2.55], [300, 0, 3.6], [600, 7.8, 0], [900, 17.1, 0],
  ])
  for (const [depth, raw] of data) {
    const sheet = JSON.parse(raw)
    sheet.readings[0].errorPpm = 10000
    data.set(depth, JSON.stringify(sheet))
  }
  const uncertain = review().sites[0]!
  expect(uncertain.interval).toEqual({ lowMm: 18.9, highMm: 30.9 })
  expect(uncertain.contributions?.[0]?.excess).toEqual({ lowMm: 1.05, highMm: 4.05 })
  expect(uncertain.contributions?.[3]?.depletion).toEqual({ lowMm: 14.1, highMm: 20.1 })
  data.delete(900)
  expect(review().sites[0]).toMatchObject({ interval: null, contributions: null, missingDepthsMm: [900] })
})

test('uncertainty at capacity and wilting point is clipped per layer before summation', () => {
  const layer = (waterPpm: number) => compareRoots(plan, changed({ waterPpm, errorPpm: 10000 }), now).sites[0]?.contributions?.[1]
  expect(layer(280000)).toMatchObject({ depletion: { lowMm: 0, highMm: 3 }, excess: { lowMm: 0, highMm: 3 } })
  expect(layer(120000)).toMatchObject({ depletion: { lowMm: 45, highMm: 48 }, excess: { lowMm: 0, highMm: 0 } })
  expect(layer(270000)?.excess).toEqual({ lowMm: 0, highMm: 0 })
  expect(layer(290000)?.depletion).toEqual({ lowMm: 0, highMm: 0 })
})

test('the operator sees possible excess separately from confirmed excess', async () => {
  const data = changed({ waterPpm: 280000, errorPpm: 10000 })
  const file = new File([data.get(450)!], '450.json')
  const report = await irrigationReview([planFile, depthFile(200), file], utc)
  expect(report.sites[0]?.layers[1]).toMatchObject({
    depletion: '0 to 3 mm', excess: 'May exceed field capacity by up to 3 mm.',
  })
  const partial = await irrigationReview([planFile, file], utc)
  expect(partial.sites[0]?.layers[1]).toMatchObject({ depletion: '', excess: '' })
})

test('root registration includes the exact radial limit and rejects any excess after receiver uncertainty', () => {
  const site = (patch: Record<string, unknown>) => compareRoots(plan, changed(patch), now).sites[0]!
  for (const eastM of [500001.2, 500000.8]) {
    expect(site({ eastM, positionBoundM: 0.2 }).decision).toBe('review-irrigation')
    expect(site({ eastM, positionBoundM: 0.200000001 }).decision).toBe('unavailable')
  }
  // A 15 cm by 20 cm displacement is exactly 25 cm from the centre.
  expect(site({ eastM: 500001.15, northM: 4100005.2, positionBoundM: 0.15 }).decision).toBe('review-irrigation')
  for (const patch of [{ eastM: 500001.1, positionBoundM: 0.30000000001 },
    { northM: 4100005.2, eastM: 500001.15, positionBoundM: 0.150000001 },
    { positionBoundM: 0.400000001 }]) {
    expect(site(patch)).toMatchObject({ decision: 'unavailable', contributions: null, interval: null,
      rechecks: [{ depthMm: 450, reasons: ['registration'] }] })
  }
})

test('a missing depth has an inclusive replacement deadline distinct from the old reading age limit', () => {
  const deadline = 1796641390000 - 200 + 600000
  const review = (cutoff: number) => compareRoots(plan, checks(), cutoff).sites[3]!
  expect(review(deadline - 1).returnVisit).toEqual({
    collectDepthsMm: [450], additionalDepthsMm: [], latestUpperBoundMs: deadline,
  })
  expect(review(deadline).returnVisit).toEqual({
    collectDepthsMm: [200, 450], additionalDepthsMm: [200], latestUpperBoundMs: null,
  })
  expect(review(deadline).rechecks).toEqual([{ depthMm: 450, reasons: ['missing'] }])
  const returned = (upper: number) => {
    const data = checks(), deep = JSON.parse(data.get(450)!), shallow = JSON.parse(data.get(200)!)
    deep.readings.push({ ...shallow.readings[3], depthMm: 450, readingId: 'deep-return', measuredAtMs: upper - 200 })
    data.set(450, JSON.stringify(deep))
    return compareRoots(plan, data, upper).sites[3]!
  }
  expect(returned(deadline).interval).not.toBeNull()
  expect(returned(deadline + 1).reasons).toEqual(['time-skew'])
  expect(returned(deadline + 1).interval).toBeNull()
})

test('replacement plans separate stale readings from additional repeats and withhold advice on future clocks', async () => {
  const baseline = compareRoots(plan, checks(), now)
  expect(baseline.sites[0]!.returnVisit).toBeNull()
  expect(baseline.sites[1]!.returnVisit).toBeNull()
  expect(baseline.sites[2]!.returnVisit).toEqual({ collectDepthsMm: [200, 450], additionalDepthsMm: [], latestUpperBoundMs: null })
  expect(compareRoots(plan, changed({ measuredAtMs: now }), now).sites[0]!.returnVisit).toBeNull()
  const result = await irrigationReview([planFile, ...Array.from(checks(), ([depth, json]) => new File([json], depth + '.json'))],
    '2026-12-07T12:00:09.801Z')
  expect(result.sites[0]!.rechecks).toEqual([{ depthMm: 200, reasons: ['stale'] }])
  expect(result.sites[0]!.returnVisit).toEqual({ collectDepthsMm: [200, 450], additionalDepthsMm: [450], latestUpperBoundMs: null })
  expect(result.comparison.prescriptionCreated).toBe(false)
})
