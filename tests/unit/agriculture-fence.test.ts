import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareFence, fenceDecisions } from '../../resources/functions/drone/agriculture/fence'
import { writeFenceReview } from '../../resources/functions/drone/agriculture/fence-export'
import { fenceMaps } from '../../resources/functions/drone/agriculture/fence-map'
import { compareScouting, scoutingWorksheet } from '../../resources/functions/drone/agriculture/scouting'

const read = (name: string) => readFileSync('examples/fence/' + name + '.json', 'utf8')
const plan = read('route'), prior = read('prior'), today = read('today'), review = read('review')
const time = 1796631300000
const digest = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
function edit(text: string, modify: (pixels: Buffer) => void) {
  const data = JSON.parse(text)
  const view = data.views[0]
  const pixels = Buffer.from(view.strip, 'base64')
  modify(pixels)
  view.strip = pixels.toString('base64')
  view.sha256 = digest(pixels)
  return JSON.stringify(data)
}

test('the 8 m strip loses columns 24 to 39, with a different masked metre and an entirely absent segment', () => {
  const { report, survey } = compareFence(plan, prior, today, time)
  expect(report.lengthMm).toBe(32000)
  expect(report.flaggedMm).toBe(2000)
  expect(report.unknownMm).toBe(9000)
  expect(report.segments.map(s => s.prediction)).toEqual(['flagged', 'clear', 'unknown', 'unknown'])
  expect(report.segments[0]!.spans[1]).toEqual({ state: 'loss', start: 24, end: 40, fromMm: 3000, toMm: 5000,
    from: { eastMm: 500003000, northMm: 4100000000 }, to: { eastMm: 500005000, northMm: 4100000000 } })
  expect(report.segments[2]!.spans[1]!.state).toBe('masked')
  expect(report.segments[3]!.spans[0]!.state).toBe('missing-current')
  const worksheet = scoutingWorksheet(survey)
  expect(worksheet.receipt.surveySha256).toBe(report.surveySha256)
  const checked = compareScouting(survey, worksheet.csv.replace('span-01,unchecked', 'span-01,present').replace('span-02,unchecked', 'span-02,absent'))
  expect(checked.flagged.present).toBe(1)
  expect(checked.clear.absent).toBe(1)
  expect(checked.unknown.unchecked).toBe(2)
})

test('mask splits losses without bridging, hiding short losses or losing known lengths', () => {
  const current = edit(today, bytes => { bytes[576 + 31] = 0 })
  const first = compareFence(plan, prior, current, time).report.segments[0]!
  expect(first.spans.map(s => s.state)).toEqual(['stable', 'short-loss', 'masked', 'loss', 'stable'])
  expect(first.flaggedMm).toBe(1000)
  expect(first.unknownMm).toBe(1000)
  expect(first.prediction).toBe('flagged')
  const saturated = edit(today, bytes => { bytes[32] = 255 })
  expect(compareFence(plan, prior, saturated, time).report.segments[0]!.spans[2]!.state).toBe('masked')
})

test('masked texture cannot turn an otherwise flat current view into damage evidence', () => {
  const current = edit(today, pixels => {
    pixels.fill(100, 0, 576)
    pixels[0] = 210
    pixels[576] = 0
  })
  const first = compareFence(plan, prior, current, time).report.segments[0]!
  expect(first.spans.map(span => span.state)).toEqual(['masked', 'flat-image'])
  expect(first.unknownMm).toBe(8000)
  expect(first.flaggedMm).toBe(0)
})

test('integer error envelopes for dark and bright rails include exact thresholds and reject weak contrasts', () => {
  // Two 3 DN pixel bounds yield 12 DN uncertainty in contrast change.
  function strip(source: string, centre: number) {
    return edit(source, pixels => {
      pixels.fill(120, 0, 576)
      pixels.fill(centre, 192, 384)
    })
  }
  for (const sign of [-1, 1]) {
    const first = (contrast: number, loss: number) => compareFence(plan, strip(prior, 120 + sign * contrast),
      strip(today, 120 + sign * (contrast - loss)), time).report.segments[0]!.spans[0]!.state
    expect(first(60, 52)).toBe('loss')
    expect(first(60, 51)).toBe('uncertain')
    expect(first(60, 27)).toBe('stable')
    expect(first(60, 28)).toBe('uncertain')
    expect(first(50, 30)).toBe('weak-reference')
  }
})

test('missing, stale, future, reversed and misregistered observations cannot establish a clear fence', () => {
  const state = (a: string, b: string) => compareFence(plan, a, b, time).report.segments[0]!.spans[0]!.state
  const blank = JSON.parse(prior)
  blank.views = []
  expect(state(JSON.stringify(blank), today)).toBe('missing-reference')
  expect(state(prior.replace('1796544801000', '1'), today)).toBe('stale-reference')
  expect(state(prior, today.replace('1796631201000', '1796600000000'))).toBe('stale-current')
  expect(state(prior, today.replace('1796631201000', String(time + 1)))).toBe('invalid-time')
  expect(state(prior, today.replace('cal-a', 'cal-b'))).toBe('calibration')
  expect(state(prior, edit(today, p => { p.fill(100, 0, 576) }))).toBe('flat-image')
  expect(state(today, prior)).toBe('invalid-time')
  expect(state(prior, today.replace('MilliPx": 100', 'MilliPx": 400'))).toBe('alignment')
})

test('refuse changed routes, mask values, byte counts, duplicated segments, cross-visit capture reuse and unbound decisions', () => {
  expect(() => compareFence(plan.replace('rev-01', 'rev-02'), prior, today, time)).toThrow()
  for (const bad of [
    today.replace('span-01', 'span-02'), today.replace('today-1', 'prior-1'), today.replace('today-1', 'today-2'),
    today.replace('sha256": "', 'sha256": "0'), today.replace('strip": "', 'strip": "AAAA'),
    today.replace('"today"', '"prior"'), edit(today, b => { b[576] = 2 }),
  ]) expect(() => compareFence(plan, prior, bad, time)).toThrow()
  const { report } = compareFence(plan, prior, today, time)
  expect(fenceDecisions(review, report)).toHaveLength(3)
  for (const bad of [review.replace('span-03', 'span-01'), review.replace('visit', 'confirmed'), review.replace('1796631500000', '1')])
    expect(() => fenceDecisions(bad, report)).toThrow()
  expect(() => fenceDecisions(review, compareFence(plan, prior, today, time + 1).report)).toThrow()
})

test('exclusive bundle binds exact source bytes, visible image pairs, reviewer records and every output file', async () => {
  const parent = mkdtempSync(join(tmpdir(), 'fence-')), path = join(parent, 'review')
  try {
    const result = await writeFenceReview(path, plan, prior, today, time, review)
    const file = (name: string) => readFileSync(join(path, name))
    expect(statSync(path).mode & 0o777).toBe(0o700)
    expect(digest(file('manifest.json'))).toBe(result.manifestSha256)
    const manifest = JSON.parse(file('manifest.json').toString())
    expect(manifest.files).toHaveLength(10)
    const intervals = JSON.parse(file('intervals.geojson').toString())
    expect(intervals.surveySha256).toBe(result.surveySha256)
    expect(intervals.damageVerified).toBe(false)
    expect(intervals.features).toHaveLength(6)
    const loss = intervals.features[1]
    expect(intervals.features[0].properties).toMatchObject({ runs: 2, state: 'stable', lengthMm: 6000, fromMm: null, toMm: null })
    expect(intervals.features[0].geometry.type).toBe('MultiLineString')
    expect(intervals.features[0].geometry.coordinates[1][0]).toEqual(loss.geometry.coordinates[1])
    expect(loss.properties).toMatchObject({ segment: 'span-01', coverage: 'flagged', state: 'loss', fromMm: 3000, toMm: 5000, segmentDecision: 'visit' })
    // Independent Proj4js 2.23.0 coordinates for EPSG:32611.
    expect(loss.geometry.coordinates).toEqual([[-116.999966263, 37.046222476], [-116.999943771, 37.046222476]])
    expect(intervals.features[0].geometry.coordinates[0].at(-1)).toEqual(loss.geometry.coordinates[0])
    expect(intervals.features[4].properties).toMatchObject({ coverage: 'unknown', state: 'masked', segmentDecision: 'recapture' })
    expect(intervals.features[5].properties).toMatchObject({ coverage: 'unknown', state: 'missing-current', segmentDecision: 'recapture' })
    const key = file('blind/locations.geojson').toString()
    expect(key).not.toMatch(/loss|flagged|clear|unknown|decision|masked|capture|review/i)
    const blind = JSON.parse(key).features
    expect(blind).toHaveLength(4)
    for (const [i, feature] of blind.entries()) {
      expect(feature.geometry.coordinates).toHaveLength(2)
      expect(feature.properties).toEqual({ sample: 'span-0' + (i + 1), source: 'synthetic', surveySha256: result.surveySha256, lengthMm: 8000 })
    }
    expect(file('blind/checks.csv').toString()).toBe(scoutingWorksheet(file('survey.csv').toString()).csv)
    for (const entry of manifest.files) {
      expect(entry.sha256).toBe(digest(file(entry.path)))
      expect(entry.bytes).toBe(file(entry.path).length)
    }
    expect(file('reference.json').toString()).toBe(prior)
    expect(file('current.json').toString()).toBe(today)
    expect(file('inspection.svg').toString().match(/data:image\/png/g)).toHaveLength(7)
    expect(JSON.parse(file('report.json').toString()).reviewerAuthenticated).toBe(false)
    await expect(writeFenceReview(path, plan, prior, today, time)).rejects.toThrow()
  }
  finally { rmSync(parent, { recursive: true, force: true }) }
})

test('a patrol cannot double-count retraced lengths', () => {
  for (const x of [500000000, 500005000]) {
    const route = JSON.parse(plan)
    route.segments.length = 2
    route.segments[1].to[0] = x
    const text = JSON.stringify(route), routeSha256 = digest(Buffer.from(text))
    const blank = (visitId: string) => JSON.stringify({ visitId, routeSha256, views: [] })
    expect(() => compareFence(text, blank('earlier'), blank('later'), time)).toThrow()
  }
})

test('native patrol exit status distinguishes complete support with a flag from rejected inputs', () => {
  const root = mkdtempSync(join(tmpdir(), 'fence-command-'))
  try {
    const file = join(root, 'complete.json'), output = join(root, 'out')
    const complete = JSON.parse(today)
    const actual = Buffer.from(complete.views[2].strip, 'base64')
    actual.fill(1, 576)
    complete.views[2].strip = actual.toString('base64')
    complete.views[2].sha256 = digest(actual)
    complete.views.push({ ...complete.views[1], segment: 'span-04', captureId: 'today-4', alignmentId: 'alignment-today-4' })
    writeFileSync(file, JSON.stringify(complete))
    const run = (...extra: string[]) => spawnSync('./buddy', ['farming:fence', 'examples/fence/route.json', 'examples/fence/prior.json',
      file, String(time), output, ...extra], { encoding: 'utf8' })
    const rejected = run('--review', 'examples/fence/review.json')
    expect(rejected.status).toBe(1)
    expect(rejected.stdout).toBe('')
    expect(rejected.stderr).not.toContain(root)
    expect(existsSync(output)).toBe(false)
    const inspected = run()
    expect(inspected.status).toBe(0)
    const summary = JSON.parse(inspected.stdout)
    expect(summary.flaggedMm).toBe(2000)
    expect(summary.unknownMm).toBe(0)
    expect(summary.damageVerified).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('mixed loss retains separate unknown metres without revealing subsegments on the blind route', () => {
  const inspection = compareFence(plan, prior, edit(today, pixels => { pixels[576 + 31] = 0 }), time)
  const maps = fenceMaps(inspection, [])
  const lines = JSON.parse(maps.find(file => file.path === 'intervals.geojson')!.contents).features
  const totals = new Map<string, number>()
  for (const { properties } of lines) {
    const { coverage, lengthMm } = properties
    totals.set(coverage, (totals.get(coverage) ?? 0) + lengthMm)
    expect(properties.segmentDecision).toBeNull()
  }
  expect(totals.get('unknown')).toBe(10000)
  expect(totals.get('flagged')).toBe(1000)
  expect(totals.get('clear')).toBe(21000)
  expect(lines[1].properties.state).toBe('short-loss')
  expect(lines[2].properties.state).toBe('masked')
  expect(lines[3].properties.state).toBe('loss')
  const blind = JSON.parse(maps.find(file => file.path === 'blind/locations.geojson')!.contents)
  expect(blind.features[0].geometry.coordinates).toEqual([lines[0].geometry.coordinates[0][0], lines[0].geometry.coordinates[1].at(-1)])
})

test('directed fence paths split at the date line and never connect unrelated sides of the world', () => {
  const route = JSON.parse(plan)
  route.crs = 'EPSG:32660'
  route.segments.length = 1
  for (const reverse of [false, true]) {
    const a = [833970000, 0], b = [833990000, 0]
    Object.assign(route.segments[0], { from: reverse ? b : a, to: reverse ? a : b })
    const text = JSON.stringify(route), routeSha256 = digest(Buffer.from(text))
    const blank = (visitId: string) => JSON.stringify({ visitId, routeSha256, views: [] })
    const patrol = compareFence(text, blank('a'), blank('b'), time)
    const maps = fenceMaps(patrol, [])
    for (const file of maps.filter(item => item.path.endsWith('.geojson'))) {
      const line = JSON.parse(file.contents).features[0].geometry
      expect(line.type).toBe('MultiLineString')
      expect(line.coordinates).toHaveLength(2)
      expect(line.coordinates[0][1]).toEqual([reverse ? -180 : 180, 0])
      expect(line.coordinates[1][0]).toEqual([reverse ? 180 : -180, 0])
      for (const part of line.coordinates) expect(Math.abs(part[0][0] - part[1][0])).toBeLessThan(0.001)
    }
  }
})
