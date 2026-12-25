import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeCanopy } from '../../resources/functions/drone/agriculture/canopy'
import { canopyMap } from '../../resources/functions/drone/agriculture/canopy-map'
import { writeCanopyWalk } from '../../resources/functions/drone/agriculture/canopy-walk'

const first = 'examples/canopy/visit-1.json', second = 'examples/canopy/visit-2.json'
const prior = readFileSync(first, 'utf8'), current = readFileSync(second, 'utf8')
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function tile(dn: number[], mask: number[]) {
  const base = JSON.parse(current)
  const bytes = Buffer.alloc(2 * dn.length)
  dn.forEach((sample, i) => bytes.writeUInt16LE(sample, i * 2))
  return JSON.stringify({ ...base, rawDn: dn, canopyMask: mask, rawSha256: digest(bytes), maskSha256: digest(Uint8Array.from(mask)) })
}

test('fixed Planck signals retain independent temperature, reference extrema and unclipped CWSI', () => {
  const result = analyzeCanopy(current, prior)
  // 300 K gives 10000 signal units. Background contributes 2800.
  // 11080, 11440 and 8920 therefore give 11500, 12000 and 8500
  // object signals. Values below were calculated with 45-digit decimal arithmetic.
  expect(result.cells[0]!.temperatureK).toBeCloseTo(309.2662110756357, 10)
  expect(result.cells[1]!.temperatureK).toBeCloseTo(312.1997098374705, 10)
  expect(result.cells[3]!.temperatureK).toBeCloseTo(289.8852065342583, 10)
  expect(result.cells[0]!.cwsi).toBeCloseTo(0.9633105537817858, 12)
  expect(result.cells[1]!.cwsi).toBeCloseTo(1.109985491873525, 12)
  expect(result.cells[3]!.cwsi).toBeCloseTo(-0.0057396732870858, 12)
  expect(result.cells[1]!.upper).toBeCloseTo((312.1997098374705 + 0.25 - 290.25) / 19.5, 12)
  expect(result.cells[4]!.lower).toBeCloseTo(0.475, 12)
  expect(result.cells[4]!.upper).toBeCloseTo(0.525, 12)
  expect(result.cells[2]).toBeNull()
  expect(result.status).toBe('partial')
  expect(result.outsideReferences).toBe(3)
  expect(result.inspectionPoints).toEqual([
    { label: 'warm', cells: 3, areaM2: 12, peakIndex: 1, eastM: 500003, northM: 4100005 },
    { label: 'cool', cells: 2, areaM2: 8, peakIndex: 3, eastM: 500007, northM: 4100005 },
  ])
  expect(result.repeat!.comparable).toBe(10)
  expect(result.repeat!.delta[0]!.lower).toBeCloseTo(0.938310553781786 - 0.525, 12)
  expect(result.repeat!.delta[2]).toBeNull()
  expect(result.repeat!.previous.sourceSha256).toBe(digest(Buffer.from(prior)))
  expect(result.prescriptionCreated || result.physicalRadiometryVerified || result.repairVerified).toBe(false)
  expect(analyzeCanopy(prior).status).toBe('computed')
})

test('time span includes clock bounds and rejects skew across opposite sides of an exposure', () => {
  const v = JSON.parse(current)
  v.weather.measuredAtMs = v.capturedAtMs - 490
  v.registration.maskAtMs = v.capturedAtMs + 490
  expect(analyzeCanopy(JSON.stringify(v)).supported).toBe(10)
  v.registration.maskAtMs++
  const result = analyzeCanopy(JSON.stringify(v))
  expect(result.visit.reason).toBe('time-skew')
  expect(result.supported).toBe(0)
  expect(result.inspectionPoints).toHaveLength(0)
  expect(() => canopyMap(result)).toThrow()
})

test('unreliable registration, wind and reference separation do not produce canopy values', () => {
  const v = JSON.parse(current)
  for (const change of [
    { registration: { ...v.registration, errorBoundM: 1 } },
    { weather: { ...v.weather, windMps: 4 } },
    { wet: { ...v.wet, temperatureK: 309.5 } },
    { dry: { ...v.dry, temperatureK: 290 } },
    { dry: { ...v.dry, temperatureK: 289 } },
  ]) {
    const result = analyzeCanopy(JSON.stringify({ ...v, ...change }))
    expect(result.status).toBe('unavailable')
    expect(result.cells.every(cell => cell === null)).toBe(true)
    expect(result.inspectionPoints).toHaveLength(0)
  }
  const uncertain = analyzeCanopy(JSON.stringify({ ...v, calibration: { ...v.calibration, correctedBoundK: 25 } }))
  expect(uncertain.counts.uncertain).toBe(10)
  expect(uncertain.inspectionPoints).toHaveLength(0)
})

test('mask holes and invalid signals stay unmeasured, with no diagonal or row-wrap patch joins', () => {
  const dn = [0, 10000, 10000, 11080, 11080, 10000, 11080, 10000, 10000, 65535, 10000, 10000]
  const mask = [1, 2, 0, 1, 1, 1, 1, 1, 1, 1, 1, 1]
  const report = analyzeCanopy(tile(dn, mask), prior)
  expect(report.counts.invalidSignal).toBe(2)
  expect(report.counts.missingMask).toBe(1)
  expect(report.counts.excluded).toBe(1)
  expect(report.inspectionPoints.map(p => p.cells)).toEqual([1, 1, 1])
  expect(report.repeat!.comparable).toBe(7)
  expect(analyzeCanopy(tile(dn, Array(12).fill(0))).status).toBe('unavailable')
})

test('reject mismatched bytes, identity, calibration and incompatible or reversed visits', () => {
  const v = JSON.parse(current)
  for (const change of [
    { rawDn: Array(12).fill(10000) }, { canopyMask: Array(12).fill(1) }, { rawSha256: v.maskSha256 },
    { calibration: { ...v.calibration, emissivity: 0 } }, { calibration: { ...v.calibration, transmission: 2 } },
    { calibration: { ...v.calibration, captureId: 'other' } }, { registration: { ...v.registration, captureId: 'other' } },
    { grid: { ...v.grid, rowOrder: 'south-to-north' } }, { weather: null }, { wet: null }, { canopyMask: null },
    { profile: 'palette' }, { added: true }, { dry: { ...v.dry, probeId: v.wet.probeId } },
  ]) expect(() => analyzeCanopy(JSON.stringify({ ...v, ...change }))).toThrow()
  expect(() => analyzeCanopy(prior, current)).toThrow()
  for (const change of [
    { grid: { ...v.grid, westM: 500001 } }, { visitId: 'example-1' }, { evidence: 'operator-imported' },
    { review: { ...v.review, coolBelow: 0.1 } }, { captureId: 'thermal-1' },
  ]) expect(() => analyzeCanopy(JSON.stringify({ ...v, ...change }), prior)).toThrow()
  v.registration.errorBoundM = 0.95
  const repeat = analyzeCanopy(JSON.stringify(v), prior).repeat!
  expect(repeat.aligned).toBe(false)
  expect(repeat.comparable).toBe(0)
  expect(repeat.delta.every(value => value === null)).toBe(true)
})

test('Buddy saves a private map only with usable evidence and refuses existing files', () => {
  const root = mkdtempSync(join(tmpdir(), 'canopy-'))
  try {
    const file = join(root, 'input.json'), map = join(root, 'review.svg')
    const run = () => spawnSync('./buddy', ['farming:canopy', file, '--map', map, '--previous', first], { encoding: 'utf8', timeout: 30000 })
    writeFileSync(file, current.replace('"windMps": 2', '"windMps": 7'))
    const rejected = run()
    expect(rejected.status).toBe(2)
    expect(JSON.parse(rejected.stdout).status).toBe('unavailable')
    expect(existsSync(map)).toBe(false)
    writeFileSync(file, current)
    const result = run()
    expect(result.status).toBe(2)
    const svg = readFileSync(map)
    expect(JSON.parse(result.stdout).mapSha256).toBe(digest(svg))
    expect(svg.toString()).toContain('3 readings outside')
    expect(svg.toString()).not.toMatch(/500003|thermal-2|<script|href=/)
    expect(statSync(map).mode & 0o077).toBe(0)
    const refused = run()
    expect(refused.status).toBe(1)
    expect(refused.stdout).toBe('')
    expect(refused.stderr).not.toContain(root)
    expect(readFileSync(map)).toEqual(svg)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 90000)

test('lost coverage stays visible even when every current measurement has a prior match', () => {
  const mask = JSON.parse(prior).canopyMask
  mask[0] = 0
  const report = analyzeCanopy(tile(Array(12).fill(10000), mask), prior)
  expect(report.repeat!.previousSupported).toBe(10)
  expect(report.repeat!.comparable).toBe(9)
  expect(report.status).toBe('partial')
  expect(report.repeat!.delta[0]).toBeNull()
})

test('distinct reflected and ambient temperatures are weighted before Planck inversion with a nonzero offset', () => {
  const visit = JSON.parse(prior)
  // Unitless signals at object, air and background: 10000, 8000, 12000.
  // With transmission 0.9 and emissivity 0.8 the detector sees 10160.
  // Its declared offset of 160 is added to the observed count of 10000.
  visit.calibration.offsetDn = 160
  visit.calibration.reflectedK = visit.calibration.bK / Math.log(1 + 1000000 / 12000)
  visit.weather.airK = visit.calibration.bK / Math.log(126)
  const result = analyzeCanopy(JSON.stringify(visit))
  expect(result.cells[0]!.temperatureK).toBeCloseTo(300, 10)
  expect(result.cells[0]!.cwsi).toBeCloseTo(0.5, 12)
})

test('published Thermimage blackbody example reproduces the independently evaluated temperature', () => {
  // https://rdrr.io/cran/Thermimage/man/raw2temp.html, zero-distance example
  const v = JSON.parse(tile(Array(12).fill(18109), Array(12).fill(1)))
  Object.assign(v.calibration, {
    r: 21106.77 / 0.012545258, bK: 1501, offsetDn: -7340,
    emissivity: 1, transmission: 1, reflectedK: 293.15, validMinDn: 7341,
  })
  v.weather.airK = 293.15
  const report = analyzeCanopy(JSON.stringify(v))
  expect(report.cells[0]!.temperatureK).toBeCloseTo(296.77432649979356, 10)
  expect(report.cells[0]!.canopyMinusAirK).toBeCloseTo(3.62432649979356, 10)
})

const beforeService = readFileSync('examples/canopy/before.json', 'utf8')
const afterService = readFileSync('examples/canopy/after.json', 'utf8')
const maintenance = readFileSync('examples/canopy/maintenance.json', 'utf8')
const reviewService = (checks: string, later = afterService) => analyzeCanopy(later, beforeService, checks)

test('follow prior anomaly peaks even when the warm patch disappears and retain pending leaks', () => {
  const report = reviewService(maintenance)
  expect(report.inspectionPoints.map(point => point.peakIndex)).toEqual([3])
  expect(report.status).toBe('partial')
  expect(report.repairVerified || report.irrigationNeedVerified || report.prescriptionCreated).toBe(false)
  const follow = report.repeat!.maintenance!
  expect(follow.sourceSha256).toBe(digest(Buffer.from(maintenance)))
  expect(follow.pendingRepairs).toBe(1)
  expect(follow.sites.map(site => [site.peakIndex, site.trend, site.review])).toEqual([[1, 'lower', 'review-with-grower'], [3, 'unresolved', 'repair-pending']])
  expect(follow.sites[0]!.change!.cwsi).toBeCloseTo(-0.4633105537817869, 10)
  expect(follow.sites[0]!.observation!.soilWaterFraction).toBe(0.15)
  const resolved = maintenance.replace('repair-pending', 'repair-reported')
  expect(reviewService(resolved).status).toBe('computed')
  expect(reviewService(resolved).repairVerified).toBe(false)
})

test('unvisited sites, lost alignment and unavailable references never imply a repair outcome', () => {
  const file = JSON.parse(maintenance)
  file.checks.pop()
  const partial = reviewService(JSON.stringify(file)).repeat!.maintenance!
  expect(partial.unchecked).toBe(1)
  expect(partial.sites[1]).toMatchObject({ observation: null, review: 'inspect', change: null, trend: 'unavailable' })
  for (const later of [afterService.replace('"errorBoundM": 0.1', '"errorBoundM": 0.8'), afterService.replace('"windMps": 2', '"windMps": 5')]) {
    expect(reviewService(maintenance, later).repeat!.maintenance!.sites[0]).toMatchObject({ review: 'repeat-measurement', current: null, change: null, trend: 'unavailable' })
  }
})

test('reject incorrect source, evidence class, duplicate or misplaced checks, ambiguous clocks and invalid actions', () => {
  expect(() => analyzeCanopy(afterService, undefined, maintenance)).toThrow()
  expect(() => analyzeCanopy(afterService, beforeService + ' ', maintenance)).toThrow()
  expect(() => reviewService(maintenance.replace('synthetic', 'operator-imported'))).toThrow()
  for (const edit of [
    { id: 'east' }, { peakIndex: 0 }, { peakIndex: 3, eastM: 500007 }, { eastM: 500003.75 },
    { checkedAtMs: 1796641200110 }, { checkedAtMs: 1796644799890 }, { soilWaterFraction: 0.01 },
    { finding: 'no-fault-seen' }, { action: 'none' }, { action: 'confirmed' }, { extra: true },
  ]) {
    const file = JSON.parse(maintenance)
    Object.assign(file.checks[0], edit)
    expect(() => reviewService(JSON.stringify(file))).toThrow()
  }
})

test('keep thermal deltas separate from out-of-reference and inconclusive maintenance checks', () => {
  const file = JSON.parse(maintenance)
  file.previousSha256 = digest(Buffer.from(current))
  const report = analyzeCanopy(afterService, current, JSON.stringify(file))
  expect(report.repeat!.delta[1]!.cwsi).toBeLessThan(0)
  expect(report.repeat!.maintenance!.sites[0]).toMatchObject({ review: 'repeat-measurement', trend: 'unavailable', change: null })
  const inconclusive = maintenance.replace('blocked', 'inconclusive').replace('repair-reported', 'none')
  expect(reviewService(inconclusive).repeat!.maintenance!.sites[0]!.review).toBe('reinspect')
})

test('Buddy refuses an unbound maintenance file before writing a map', () => {
  const dir = mkdtempSync(join(tmpdir(), 'canopy-service-'))
  try {
    const path = join(dir, 'private.svg')
    const result = spawnSync('./buddy', ['farming:canopy', 'examples/canopy/after.json', '--maintenance', 'examples/canopy/maintenance.json', '--map', path], { encoding: 'utf8' })
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).not.toContain('500003')
    expect(existsSync(path)).toBe(false)
  }
  finally { rmSync(dir, { recursive: true, force: true }) }
})

test('walk keeps earlier sites when a peak disappears, separates coincident visits and requires measured checks', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canopy-walk-'))
  try {
    const folder = join(root, 'follow')
    const report = reviewService(maintenance)
    const receipt = await writeCanopyWalk(folder, report)
    expect(receipt).toMatchObject({ currentPoints: 1, previousSites: 2, maintenanceSha256: digest(Buffer.from(maintenance)), repairVerified: false })
    const read = (name: string) => readFileSync(join(folder, name))
    expect(digest(read('manifest.json'))).toBe(receipt!.manifestSha256)
    for (const entry of JSON.parse(read('manifest.json').toString()).files) {
      expect(digest(read(entry.path))).toBe(entry.sha256)
      expect(statSync(join(folder, entry.path)).mode & 0o777).toBe(0o600)
    }
    const sites = JSON.parse(read('sites.geojson').toString()).features
    expect(sites).toHaveLength(3)
    expect(sites[0].properties).toMatchObject({ id: 'current-3', review: 'inspect', trend: null, sourceSha256: report.visit.sourceSha256 })
    expect(sites[1].properties).toMatchObject({ id: 'previous-1', review: 'review-with-grower', trend: 'lower', eastM: 500003, northM: 4100005 })
    expect(sites[2].properties).toMatchObject({ id: 'previous-3', review: 'repair-pending', trend: 'unresolved', sourceSha256: report.repeat!.previous.sourceSha256 })
    expect(sites[0].geometry).toEqual(sites[2].geometry)
    const template = JSON.parse(read('checks.template.json').toString())
    expect(template.previousSha256).toBe(report.visit.sourceSha256)
    expect(template.checks).toHaveLength(1)
    expect(template.checks[0]).toMatchObject({ peakIndex: 3, eastM: null, northM: null, soilWaterFraction: null, finding: null, action: null })
    await expect(writeCanopyWalk(folder, report)).rejects.toThrow()
    await writeCanopyWalk(join(root, 'before'), analyzeCanopy(beforeService))
    expect(() => reviewService(readFileSync(join(root, 'before/checks.template.json'), 'utf8'))).toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('walk preserves unsupported visits and outside references without fabricating field positions', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canopy-missing-'))
  try {
    const empty = join(root, 'empty')
    const windy = afterService.replace('"windMps": 2', '"windMps": 5')
    expect(await writeCanopyWalk(empty, analyzeCanopy(windy))).toBeNull()
    expect(existsSync(empty)).toBe(false)
    const later = join(root, 'later')
    const receipt = await writeCanopyWalk(later, reviewService(maintenance, windy))
    expect(receipt).toMatchObject({ status: 'unavailable', currentPoints: 0, previousSites: 2 })
    expect(existsSync(join(later, 'checks.template.json'))).toBe(false)
    const previous = JSON.parse(readFileSync(join(later, 'sites.geojson'), 'utf8')).features
    expect(previous[0].properties).toMatchObject({ phase: 'previous', trend: 'unavailable', review: 'repeat-measurement' })
    const outside = join(root, 'outside')
    await writeCanopyWalk(outside, analyzeCanopy(current))
    const sites = JSON.parse(readFileSync(join(outside, 'sites.geojson'), 'utf8')).features
    expect(sites[0].properties).toMatchObject({ outsideReferences: true, review: 'check-references' })
    const local = JSON.parse(beforeService)
    Object.assign(local.grid.reference.horizontalCrs, { kind: 'engineering', id: 'LOCAL:plot' })
    await expect(writeCanopyWalk(empty, analyzeCanopy(JSON.stringify(local)))).rejects.toThrow()
    expect(existsSync(empty)).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
