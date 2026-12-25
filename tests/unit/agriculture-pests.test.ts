import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { greenSample } from '../../resources/functions/drone/agriculture/green'
import { analyzePests, pestReviews } from '../../resources/functions/drone/agriculture/pests'
import { compareScouting, scoutingWorksheet } from '../../resources/functions/drone/agriculture/scouting'

const base = 'examples/pests/'
// A hand-packed 16-bit truecolour row checks the installed decoder and threshold, not a camera.
test('16-bit PNG decoding preserves green, below-threshold and clipped samples', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAMAAAABEAIAAADEEl+gAAAAGElEQVR4nGNISamoyMxMSSkvz8xkYACxAUPVBtWiGM3DAAAAAElFTkSuQmCC'
  const { data } = await decode(Buffer.from(png, 'base64'))
  // Each source channel is 257 times the corresponding 8-bit value.
  expect(Array.from(data)).toEqual([100, 120, 105, 255, 100, 119, 105, 255, 0, 120, 105, 255])
  expect([0, 4, 8].map(i => greenSample(data[i]!, data[i + 1]!, data[i + 2]!, 35))).toEqual([1, 0, -1])
})

const read = (name: string) => readFileSync(base + name + '.json', 'utf8')
const plan = read('route'), history = read('history'), review = read('review')
const hash = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
const now = 1796518500000
// Independent masks. Every flagged square has nine brown pixels, every other square nine green.
function series(masks: number[][], options: { plan?: string, masked?: number, gap?: boolean } = {}) {
  const route = options.plan ?? plan, routeSha256 = hash(route)
  const visits = [[], ...masks].map((mask, i) => {
    const data = Buffer.alloc(36 * 24 * 4)
    for (let cell = 0; cell < 96; cell++) {
      const x = cell % 12 * 3, y = Math.floor(cell / 12) * 3
      const valid = options.masked === cell && i === masks.length ? 0 : 1
      for (let v = y; v < y + 3; v++) {
        for (let u = x; u < x + 3; u++) data.set(mask.includes(cell) ? [120, 70, 20, valid] : [20, 120, 60, valid], 4 * (v * 36 + u))
      }
    }
    const sequence = options.gap && i === masks.length ? i + 1 : i
    const meta = { sequence, visitId: 'v-' + i, captureId: 'c-' + i, capturedAtMs: now + i * 1000, calibrationId: 'cal', registrationId: 'reg-' + i, errorMm: 10 }
    const sha256 = hash(JSON.stringify([routeSha256, ...Object.values(meta), hash(data)]))
    return { ...meta, sha256, data: data.toString('base64') }
  })
  return analyzePests(route, JSON.stringify({ routeSha256, visits }), now + masks.length * 1000)
}
const small = [13, 14, 15], large = [...small, 25, 26, 27]

test('fixed RGB captures preserve the two distinct tracks and bind one 3 to 8 square metre crossing', () => {
  const { report, survey } = analyzePests(plan, history, now)
  expect(report.timeline.map(t => t.patches.map(p => p.areaM2))).toEqual([[3, 1], [8, 2]])
  const patch = report.timeline[1]!.patches[0]!
  expect(patch.trackId).toBe(report.timeline[0]!.patches[0]!.trackId)
  expect(patch.inspection).toEqual({ cell: 39, eastMm: 500003500, northMm: 4099996500 })
  expect(patch.rings[0]).toEqual([[500002000, 4099998000], [500002000, 4099997000], [500005000, 4099997000], [500005000, 4099998000], [500002000, 4099998000]])
  expect(report.alerts).toHaveLength(1)
  expect(report.alerts[0]!.afterCells).toBe(8)
  expect(pestReviews(report, review)[0]!.decision).toBe('inspect')
  expect(report.pestVerified).toBe(false)
  expect(report.treatmentAuthorized).toBe(false)
  const checks = scoutingWorksheet(survey).csv.replace('cell-39,unchecked', 'cell-39,absent').replace('cell-1,unchecked', 'cell-1,present')
  const result = compareScouting(survey, checks)
  expect(result.falseAlarms).toBe(1)
  expect(result.misses).toBe(1)
})

test('crossing persists once, recovery clears it, recrossing has a distinct identity', () => {
  const first = series([small, large]).report
  expect(first.currentAlerts).toBe(1)
  const still = series([small, large, large]).report
  expect(still.alerts).toEqual(first.alerts)
  expect(still.historicalCrossings).toBe(1)
  expect(series([small, large, small]).report.currentAlerts).toBe(0)
  const again = series([small, large, small, large]).report
  expect(again.historicalCrossings).toBe(2)
  expect(again.currentAlerts).toBe(1)
  expect(again.alerts[0]!.alertId).not.toBe(first.alerts[0]!.alertId)
  expect(series([large, large]).report.currentAlerts).toBe(0)
})

test('split, merge, weak overlap, distance and gaps break continuity without invented alerts', () => {
  for (const [a, b, expected] of [
    [[13, 14, 15, 16, 17], [13, 14, 16, 17], 'split'],
    [[13, 15], large, 'merge'],
    [[13], large, 'weak-overlap'],
  ] as const) {
    const report = series([[...a], [...b]]).report
    expect(report.timeline[1]!.patches.every(p => p.association === expected)).toBe(true)
    expect(report.currentAlerts).toBe(0)
    expect(report.status).toBe('partial')
  }
  expect(series([small, large], { plan: plan.replace('2500,\n  "alertCells', '499,\n  "alertCells') }).report.currentAlerts).toBe(0)
  expect(series([small, large], { gap: true }).report.timeline[1]!.patches[0]!.association).toBe('gap')
  expect(series([small, large], { plan: plan.replace('345600000', '999') }).report.currentAlerts).toBe(0)
  expect(series([small, large], { plan: plan.replace('2592000000', '1999') }).report.unknownCells).toBe(96)
})

test('changing support, uniform loss, clipped registration and stale assessments remain unknown', () => {
  expect(series([small, large], { masked: 80 }).report.currentAlerts).toBe(0)
  expect(series([small, large], { masked: 26 }).report.unknownCells).toBe(1)
  expect(series([[]]).report.unknownCells).toBe(96)
  expect(series([small, large], { plan: plan.replace('cellMm": 1000', 'cellMm": 40') }).report.unknownCells).toBe(96)
  const result = analyzePests(plan, history, now + 86400000)
  expect(result.report.historicalCrossings).toBe(1)
  expect(result.report.currentAlerts).toBe(0)
  expect(result.survey.match(/,unknown/g)).toHaveLength(96)
})

test('an expanding loss that stops standing out stays unknown through blind review', () => {
  const block = (size: number) => Array.from({ length: size }, (_, i) => i)
  // With 96 cells and a 1.5 z threshold, 29 equal losses stand out but 30 do not.
  const { report, survey } = series([block(5), block(10), block(18), block(29), block(30)])
  expect(report.timeline.at(-2)!.grid.filter(n => n === 1)).toHaveLength(29)
  expect(report.historicalCrossings).toBe(1)
  expect(report.currentAlerts).toBe(0)
  expect(report.status).toBe('partial')
  expect(report.timeline.at(-1)!.belowRelativeThreshold).toEqual(block(30))
  expect(report.unknownCells).toBe(30)
  expect(survey.match(/,clear/g)).toHaveLength(66)
  const worksheet = scoutingWorksheet(survey).csv
  expect(worksheet).not.toMatch(/flagged|clear|unknown/)
  const comparison = compareScouting(survey, worksheet.replace('cell-0,unchecked', 'cell-0,present'))
  expect(comparison.unknownCoverage).toBe(30)
  expect(comparison.unknown.present).toBe(1)
  expect(comparison.misses).toBe(0)
  expect(report.treatmentAuthorized).toBe(false)
})

test('duplicate deliveries are idempotent and changed sources, late order or wrong review cannot carry forward', () => {
  const input = JSON.parse(history)
  input.visits.push(input.visits[1], input.visits[2])
  expect(analyzePests(plan, JSON.stringify(input), now)).toEqual(analyzePests(plan, history, now))
  input.visits = [input.visits[0], input.visits[2], input.visits[1]]
  expect(() => analyzePests(plan, JSON.stringify(input), now)).toThrow()
  for (const invalid of [history.replace('cal-a', 'cal-b'), history.replace('rgb-1', 'rgb-0'), history.replace('data": "', 'data": "AAAA')])
    expect(() => analyzePests(plan, invalid, now)).toThrow()
  expect(() => analyzePests(plan.replace('rev-03', 'rev-04'), history, now)).toThrow()
  expect(() => analyzePests(plan, history, now - 100001)).toThrow()
  const { report } = analyzePests(plan, history, now)
  for (const invalid of [review.replace('inspect', 'treat'), review.replace('1796518490000', '1'), review.replace('alertId": "', 'alertId": "f')])
    expect(() => pestReviews(report, invalid)).toThrow()
})

test('choose an actual observation inside a ring, keep its four rectangular strips and exclude the centre', () => {
  const ring = [13, 14, 15, 25, 27, 37, 38, 39]
  const p = series([ring]).report.timeline[0]!.patches[0]!
  expect(p.rings.length).toBe(4)
  expect(p.areaM2).toBe(8)
  expect(p.inspection.cell).toBe(14)
  expect(ring.includes(p.inspection.cell)).toBe(true)
})

test('Buddy publishes a private survey and keeps a rejected review from creating a destination', () => {
  const root = mkdtempSync(join(tmpdir(), 'pest-')), out = join(root, 'trial')
  try {
    const run = (...args: string[]) => spawnSync('./buddy', ['farming:pests', base + 'route.json', base + 'history.json', String(now), out, ...args], { encoding: 'utf8' })
    const bad = run('--review', base + 'route.json')
    expect(bad.status).toBe(1)
    expect(bad.stderr).not.toContain(root)
    expect(existsSync(out)).toBe(false)
    const result = run()
    expect(result.status).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({ pending: 1, samplingSupport: 'not-checked-without-images' })
    expect(JSON.parse(readFileSync(join(out, 'report.json'), 'utf8')).samplingSupport).toBe('not-checked-without-images')
    const map = readFileSync(join(out, 'inspection.svg'), 'utf8')
    expect(map).toContain('Green cover loss between surveys')
    expect(map).toContain('Check crops and weeds separately on foot')
    expect(map).toContain('Narrow losses between samples were not checked for.')
    // Every cell is outlined, so distances can be counted in both directions.
    const cells = map.match(/M\d+ \d+h1v1h-1z/g) ?? []
    expect(cells.length).toBeGreaterThan(0)
    expect(map.match(/M\d+ \d+h/g)).toHaveLength(cells.length)
    expect(statSync(out).mode & 0o777).toBe(0o700)
    expect(readFileSync(join(out, 'history.json'), 'utf8')).toBe(history)
    expect(run().status).toBe(1)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('scouting counts threshold equality and excludes clipped RGB samples even when green', () => {
  expect(greenSample(51, 68, 50, 35)).toBe(1)
  expect(greenSample(52, 68, 50, 35)).toBe(0)
  expect(greenSample(0, 68, 50, 35)).toBe(-1)
  expect(greenSample(51, 255, 50, 35)).toBe(-1)
  expect(greenSample(51, 68, 255, 35)).toBe(-1)
})
