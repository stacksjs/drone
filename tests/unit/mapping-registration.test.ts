import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { reviewGround } from '../../resources/functions/drone/agriculture/ground-review'
import { analyzePests, pestRoute } from '../../resources/functions/drone/agriculture/pests'
import { scoutRegisteredMaps } from '../../resources/functions/drone/agriculture/pests-export'
import { landmarkReach } from '../../resources/functions/drone/mapping/landmark-reach'
import { registerRgbCampaign, verifyRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'
import { campaignCheckpoints, measurePlanarOffsets, registerPlane } from '../../resources/functions/drone/mapping/registration'
import { writePixelTrace } from '../../resources/functions/drone/mapping/trace'

const route = 'examples/pests/route.json', dir = 'examples/registration', campaign = join(dir, 'campaign.json')
const read = (path: string) => readFileSync(path, 'utf8')
const fresh = () => JSON.parse(read(campaign))
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const temp = () => mkdtempSync(join(tmpdir(), 'registration-test-'))

function checkGeoTiff(file: Buffer, pixels: Uint8Array | Uint8ClampedArray) {
  expect(file.readUInt32LE(0)).toBe(0x002a4949)
  const directory = file.readUInt32LE(4)
  const fields = new Map<number, number>()
  for (let i = 0; i < file.readUInt16LE(directory); i++) {
    const entry = directory + 2 + 12 * i
    fields.set(file.readUInt16LE(entry), file.readUInt32LE(entry + 8))
  }
  expect([fields.get(256), fields.get(257), fields.get(277), fields.get(338)]).toEqual([36, 24, 4, 2])
  const keys = fields.get(34735)!
  expect(Array.from({ length: 16 }, (_, i) => file.readUInt16LE(keys + i * 2))).toEqual([
    1, 1, 1, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, 32611,
  ])
  const tie = fields.get(33922)!, scale = fields.get(33550)!
  expect(Array.from({ length: 6 }, (_, i) => file.readDoubleLE(tie + i * 8))).toEqual([0, 0, 0, 500000, 4100000, 0])
  const dx = file.readDoubleLE(scale), dy = file.readDoubleLE(scale + 8)
  expect([36 * dx, 24 * dy]).toEqual([12, 8])
  const strip = fields.get(273)!
  expect(file.subarray(strip, strip + fields.get(279)!)).toEqual(Buffer.from(pixels))
}

test('known oblique camera agrees at 441 independent points, including both ground bounds', () => {
  const { sample } = registerPlane(fresh().visits[0].images[0].registration, 120, 120, 20)
  for (let i = 0; i <= 20; i++) for (let j = 0; j <= 20; j++) {
    const x = i * 0.4, y = j * 0.4
    const expectedX = 10 + 12 * x / (1 + y / 32), expectedY = 10 + 12 * y / (1 + y / 32)
    const result = sample(500000000 + i * 400, 4100000000 - j * 400)!
    // At exact pixel edges both adjacent choices are bounded by one pixel.
    expect(result.x).toBeGreaterThanOrEqual(expectedX - 1.000001)
    expect(result.x).toBeLessThanOrEqual(expectedX + 0.000001)
    expect(result.y).toBeGreaterThanOrEqual(expectedY - 1.000001)
    expect(result.y).toBeLessThanOrEqual(expectedY + 0.000001)
  }
  expect(sample(499999999, 4100000000)).toBeNull()
  expect(sample(500000000, 4099991999)).toBeNull()
})

test('checks are held out, spatially distinct and subject to the declared total tolerance', () => {
  const get = () => fresh().visits[0].images[0].registration
  const value = get()
  value.checks[0].eastMm += 10
  expect(registerPlane(value, 120, 120, 20).residuals[0]!.errorMm).toBeCloseTo(10, 5)
  value.checks[0].eastMm += 7
  expect(() => registerPlane(value, 120, 120, 20)).toThrow()
  const crossed = get()
  crossed.control.splice(1, 2, crossed.control[2], crossed.control[1])
  const duplicate = get()
  duplicate.checks[0] = { ...duplicate.control[0], id: 'different-id' }
  const line = get()
  line.checks.forEach((point: { northMm: number }) => { point.northMm = 4099996000 })
  const reversed = get()
  for (const p of reversed.control) p.x = 120 - p.x
  for (const bad of [crossed, duplicate, line, reversed]) expect(() => registerPlane(bad, 120, 120, 20)).toThrow()
})

test('overlapping images in one visit cannot establish repeat alignment', () => {
  const checks = campaignCheckpoints(20)
  const plane = registerPlane(fresh().visits[0].images[0].registration, 120, 120, 20)
  checks.add(plane, 0, 0)
  checks.add(plane, 0, 1)
  expect(checks.report()).toMatchObject({ observations: 6, locations: 3, repeatedLocations: 0, pairs: 0, largestShift: null })
})

test('opposite marking errors at one site reveal a 30 mm shift despite both fitting the 20 mm budget', async () => {
  const root = temp(), maps = join(root, 'maps'), path = join(root, 'campaign.json')
  try {
    const data = fresh()
    for (const visit of data.visits) {
      for (const image of visit.images) {
        const name = image.captureId + '.png'
        copyFileSync(join(dir, name), join(root, name))
      }
    }
    // Independently project a 9 mm east, 12 mm north offset and its opposite.
    for (const sign of [1, -1]) {
      const point = data.visits[sign === 1 ? 0 : 2].images[0].registration.checks[0]
      const east = 1 + sign * 0.009, south = 2 - sign * 0.012
      point.x = 10 + 12 * east / (1 + south / 32)
      point.y = 10 + 12 * south / (1 + south / 32)
      if (sign === -1) point.id = 'renamed'
    }
    writeFileSync(path, JSON.stringify(data))
    const { checkpoints, manifestSha256 } = await registerRgbCampaign(route, path, maps)
    expect(checkpoints).toMatchObject({ observations: 18, locations: 6, repeatedLocations: 6, pairs: 18, toleranceMm: 20 })
    expect(checkpoints.maxErrorMm).toBeCloseTo(15, 5)
    expect(checkpoints.observationRmseMm).toBeCloseTo(5, 5)
    expect(checkpoints.largestShift!.distanceMm).toBeCloseTo(30, 5)
    expect(checkpoints.largestShift!.from).toMatchObject({ visit: 0, image: 0, check: 0 })
    expect(checkpoints.largestShift!.from.northMm).toBeCloseTo(12, 5)
    expect(checkpoints.largestShift!.to.visit).toBe(2)
    expect(checkpoints.largestShift!.to.eastMm).toBeCloseTo(-9, 5)
    expect((await verifyRgbCampaign(maps, manifestSha256)).checkpoints).toEqual(checkpoints)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('six PNGs map to exact north-up cells and a single source-linked growth crossing, replay from retained files', async () => {
  const root = temp(), target = join(root, 'survey')
  try {
    const result = await registerRgbCampaign(route, campaign, target)
    expect(result.images).toBe(6)
    expect(result.unknownPixels).toBe(0)
    expect(result.terrainReconstructed).toBe(false)
    expect(result.physicalAccuracyVerified).toBe(false)
    expect(statSync(target).mode & 0o777).toBe(0o700)
    const file = (name: string) => readFileSync(join(target, name))
    expect(digest(file('manifest.json'))).toBe(result.manifestSha256)
    const manifest = JSON.parse(file('manifest.json').toString())
    expect(manifest.files).toHaveLength(21)
    for (const f of manifest.files) expect(digest(file(f.path))).toBe(f.sha256)
    const history = file('history.json').toString()
    const masks = [[], [26, 27, 38, 68], [26, 27, 28, 38, 39, 40, 50, 51, 68, 69]]
    for (const [i, mask] of masks.entries()) {
      expect(manifest.results[i].overlap).toBe(288)
      const map = await decode(file('visit-' + i + '.png'))
      checkGeoTiff(file('visit-' + i + '.tif'), map.data)
      const selected = file('visit-' + i + '.sources')
      const values = Buffer.from(JSON.parse(history).visits[i].data, 'base64')
      expect([map.width, map.height]).toEqual([36, 24])
      for (let n = 0; n < 864; n++) {
        const cell = Math.floor(n / 108) * 12 + Math.floor(n % 36 / 3)
        expect(map.data[4 * n]! > map.data[4 * n + 1]!).toBe(mask.includes(cell))
        expect(map.data[4 * n + 3]).toBe(255)
        expect(values[4 * n + 3]).toBe(1)
        expect(values[4 * n]).toBe(map.data[4 * n]!)
        if (n % 36 < 12) expect(selected[n]).toBe(1)
        if (n % 36 >= 24) expect(selected[n]).toBe(2)
        expect([1, 2]).toContain(selected[n]!)
      }
    }
    const world = file('visit-2.pgw').toString().trim().split('\n').map(Number)
    expect(world).toEqual([1 / 3, 0, 0, -1 / 3, 500000 + 1 / 6, 4100000 - 1 / 6])
    const { report } = analyzePests(read(route), history, 1796518500000)
    expect(report.alerts).toHaveLength(1)
    expect(report.alerts[0]!.beforeCells).toBe(3)
    expect(report.alerts[0]!.afterCells).toBe(8)
    const replay = await registerRgbCampaign(join(target, 'route.json'), join(target, 'images/campaign.json'), join(root, 'replay'))
    expect(replay).toEqual(result)
    await expect(registerRgbCampaign(route, campaign, target)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('missing coverage stays transparent and cannot become an observed scouting cell', async () => {
  const root = temp(), target = join(root, 'partial')
  try {
    const data = fresh()
    for (const v of data.visits) {
      v.triggers.pop()
      v.images.pop()
      const name = v.images[0].captureId + '.png'
      copyFileSync(join(dir, name), join(root, name))
    }
    const path = join(root, 'partial.json')
    writeFileSync(path, JSON.stringify(data))
    const run = spawnSync('./buddy', ['mapping:register', route, path, target], { encoding: 'utf8' })
    expect(run.status).toBe(2)
    expect(JSON.parse(run.stdout).unknownPixels).toBe(3 * 12 * 24)
    const sha = JSON.parse(run.stdout).manifestSha256
    const check = spawnSync('./buddy', ['mapping:verify', target, sha], { encoding: 'utf8' })
    expect(check.status).toBe(2)
    expect(JSON.parse(check.stdout).unknownPixels).toBe(864)
    const detailed = spawnSync('./buddy', ['mapping:verify', target, sha, '--checkpoints'], { encoding: 'utf8' })
    expect(detailed.status).toBe(2)
    expect(JSON.parse(detailed.stdout)).toEqual({ ...JSON.parse(check.stdout), checkpoints: JSON.parse(run.stdout).checkpoints })
    const missing = spawnSync('./buddy', ['mapping:trace', target, sha, 'visit-1', '35', '0', join(root, 'missing')], { encoding: 'utf8' })
    expect(missing.status).toBe(2)
    expect(JSON.parse(missing.stdout)).toMatchObject({ status: 'unknown', point: { photo: null, views: 0, sample: 'cell-11' } })
    expect(read(join(root, 'missing/trace.svg'))).toContain('No photo covers this pixel')
    const scout = spawnSync('./buddy', ['farming:scout', target, sha, '1796518500000', join(root, 'review')], { encoding: 'utf8' })
    expect(scout.status).toBe(2)
    expect(JSON.parse(read(join(root, 'review/registration.json')))).toEqual(JSON.parse(check.stdout))
    const blank = read(join(root, 'review/blind/checks.csv'))
    const key = read(join(root, 'review/blind/locations.geojson'))
    const shaSurvey = digest(readFileSync(join(root, 'review/survey.csv')))
    expect(blank.startsWith('checks-v1,' + shaSurvey + '\nsample,reference\n')).toBe(true)
    expect(key).not.toMatch(/flagged|unknown|clear|alert|prediction|patch|trackId/)
    const points = JSON.parse(key).features
    expect(points).toHaveLength(96)
    for (const [i, point] of points.entries()) {
      expect(point.id).toBe('cell-' + i)
      expect(blank).toContain('\n' + point.id + ',unchecked\n')
      expect(point.geometry.type).toBe('Point')
      expect(point.properties).toEqual({
        sample: point.id, source: 'synthetic', surveySha256: shaSurvey, cellSizeM: 1, utmCrs: 'EPSG:32611',
        eastM: 500000.5 + i % 12, northM: 4099999.5 - Math.floor(i / 12),
      })
    }
    const map = await decode(readFileSync(join(target, 'visit-1.png')))
    checkGeoTiff(readFileSync(join(target, 'visit-1.tif')), map.data)
    expect(map.data[35 * 4 + 3]).toBe(0)
    expect(analyzePests(read(route), read(join(target, 'history.json')), 1796518500000).report.unknownCells).toBe(96)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('map replay rejects altered outputs, replacement receipts, extra sidecars and linked inputs before scouting', async () => {
  const root = temp(), maps = join(root, 'maps'), review = join(root, 'review')
  try {
    const { manifestSha256 } = await registerRgbCampaign(route, campaign, maps)
    const verify = (sha = manifestSha256) => verifyRgbCampaign(maps, sha)
    expect((await verify()).receipt.verifiedFiles).toBe(21)
    await expect(verify('0'.repeat(64))).rejects.toThrow()
    const sidecar = join(maps, 'visit-1.tif.aux.xml')
    writeFileSync(sidecar, '<PAMDataset/>')
    await expect(verify()).rejects.toThrow()
    rmSync(sidecar)
    for (const name of ['visit-1.sources', 'visit-2.pgw', 'history.json', 'images/frame-1-4.png']) {
      const path = join(maps, name), bytes = readFileSync(path)
      writeFileSync(path, Buffer.alloc(bytes.length))
      await expect(verify()).rejects.toThrow()
      writeFileSync(path, bytes)
    }
    const path = join(maps, 'visit-1.tif'), bytes = readFileSync(path)
    rmSync(path)
    await expect(verify()).rejects.toThrow()
    writeFileSync(join(root, 'alias'), bytes)
    symlinkSync(join(root, 'alias'), path)
    await expect(verify()).rejects.toThrow()
    rmSync(path)
    const changed = Buffer.from(bytes)
    changed[changed.length - 1] = 0
    writeFileSync(path, changed)
    const scout = spawnSync('./buddy', ['farming:scout', maps, manifestSha256, '1796518500000', review], { encoding: 'utf8' })
    expect(scout.status).toBe(1)
    expect(scout.stdout).toBe('')
    expect(scout.stderr).not.toContain(root)
    expect(existsSync(review)).toBe(false)
    const manifest = join(maps, 'manifest.json')
    const replacement = Buffer.from(read(manifest).replace(digest(bytes), digest(changed)))
    expect(digest(replacement)).not.toBe(manifestSha256)
    writeFileSync(manifest, replacement)
    await expect(verify(digest(replacement))).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('wrong route, missing triggers, swapped timestamps, corrupt pixels and symlinks fail before publication', async () => {
  const root = temp(), output = join(root, 'failed'), path = join(root, 'campaign.json')
  try {
    const name = 'frame-0-0.png', local = join(root, name)
    const bytes = readFileSync(join(dir, name))
    for (const v of fresh().visits) for (const frame of v.images) {
      const file = frame.captureId + '.png'
      copyFileSync(join(dir, file), join(root, file))
    }
    const bad = fresh()
    bad.visits[0].triggers.pop()
    const swapped = fresh()
    swapped.visits[0].images[0].capturedAtMs++
    const changed = fresh()
    changed.routeSha256 = '0'.repeat(64)
    const fail = async (data: unknown) => {
      writeFileSync(path, JSON.stringify(data))
      await expect(registerRgbCampaign(route, path, output)).rejects.toThrow()
      expect(existsSync(output)).toBe(false)
    }
    for (const data of [bad, swapped, changed]) await fail(data)
    const reused = fresh()
    // The second camera's NW control is also on the first camera's north edge.
    // Its first-image pixel is valid in isolation but it cannot be a held-out point.
    const first = reused.visits[0].images[0].registration
    first.checks[0] = { ...reused.visits[0].images[1].registration.control[0], x: 58, id: 'reused' }
    expect(registerPlane(first, 120, 120, 20).residuals[0]!.errorMm).toBeLessThan(0.001)
    await fail(reused)
    rmSync(local)
    symlinkSync(join(process.cwd(), dir, name), local)
    await fail(fresh())
    rmSync(local)
    bytes[45] = bytes[45]! ^ 1
    writeFileSync(local, bytes)
    await fail(fresh())
    const corrupt = fresh()
    corrupt.visits[0].triggers[0].imageSha256 = digest(bytes)
    await fail(corrupt)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('verified map pixel uses the exact winning source, rejects unrelated tampering and protects the survey', async () => {
  const root = temp(), maps = join(root, 'maps'), proof = join(root, 'proof')
  try {
    const { manifestSha256 } = await registerRgbCampaign(route, campaign, maps)
    const trace = (dest: string, column = 19, row = 10, visit = 'visit-2') => writePixelTrace(maps, manifestSha256, visit, column, row, dest)
    const result = await trace(proof)
    expect(result.point).toMatchObject({
      views: 2, sample: 'cell-42', eastM: 500006.5, northM: 4099996.5,
      photo: { captureId: 'frame-2-0', triggerId: 'shutter-2-0', column: 80, row: 47 },
    })
    const preview = readFileSync(join(proof, 'trace.svg'))
    expect(digest(preview)).toBe(result.previewSha256)
    expect(digest(readFileSync(join(proof, 'manifest.json')))).toBe(result.manifestSha256)
    const photo = readFileSync(join(dir, 'frame-2-0.png'))
    expect(preview.toString()).toContain(photo.toString('base64'))
    expect(digest(photo)).toBe(result.point.photo!.imageSha256)
    const map = await decode(readFileSync(join(maps, 'visit-2.png'))), source = await decode(photo)
    const i = (10 * map.width + 19) * 4, j = (47 * source.width + 80) * (source.data.length / (source.width * source.height))
    expect([...map.data.slice(i, i + 3)]).toEqual([...source.data.slice(j, j + 3)])
    const edge = await trace(join(root, 'edge'), 35, 23)
    expect(edge.point).toMatchObject({ views: 1, sample: 'cell-95', photo: { captureId: 'frame-2-4' } })
    await expect(trace(proof)).rejects.toThrow()
    await expect(trace(join(maps, 'inside'))).rejects.toThrow()
    const bad = join(root, 'bad')
    await expect(trace(bad, 36)).rejects.toThrow()
    await expect(trace(bad, 0, -1)).rejects.toThrow()
    await expect(trace(bad, 0, 0, 'absent')).rejects.toThrow()
    writeFileSync(join(maps, 'visit-0.sources'), 'changed')
    await expect(trace(bad)).rejects.toThrow()
    expect(existsSync(bad)).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('registered scouting requires distinct landmarks against both baseline and previous visits when the route specifies repeat checks', async () => {
  const root = temp()
  try {
    const data = fresh(), path = join(root, 'campaign.json'), plan = join(root, 'route.json')
    for (const visit of data.visits) {
      for (const image of visit.images) {
        const name = image.captureId + '.png'
        copyFileSync(join(dir, name), join(root, name))
      }
    }
    async function assess(name: string, minLocations: number, maxShiftMm: number) {
      const maps = join(root, name), review = maps + '-review'
      writeFileSync(plan, JSON.stringify({ ...JSON.parse(read(route)), repeatChecks: { minLocations, maxShiftMm } }))
      data.routeSha256 = digest(readFileSync(plan))
      writeFileSync(path, JSON.stringify(data))
      const receipt = await registerRgbCampaign(plan, path, maps)
      const result = spawnSync('./buddy', ['farming:scout', maps, receipt.manifestSha256, '1796518500000', review], { encoding: 'utf8' })
      expect(result.stderr).toBe('')
      const summary = JSON.parse(result.stdout)
      const report = JSON.parse(read(join(review, 'report.json')))
      expect(report.alignment).toEqual(summary.alignment)
      return { maps, review, summary, report, exit: result.status }
    }
    const good = await assess('good', 6, 0)
    expect(good.exit).toBe(0)
    expect(good.summary).toMatchObject({ alignment: { passed: true }, currentAlerts: 1, patches: 2 })
    const replay = await verifyRgbCampaign(good.maps, good.summary.registration.manifestSha256)
    const standalone = analyzePests(replay.routeText, replay.history, 1796518500000)
    expect(standalone.summary).toMatchObject({ currentAlerts: 0, unknownCells: 96, status: 'partial' })
    expect(standalone.summary.alignment!.checks[0]!.reason).toBe('replay-required')
    expect(() => analyzePests(replay.routeText, replay.history + ' ', 1796518500000, replay)).toThrow()
    const sparse = await assess('sparse', 7, 20)
    expect(sparse.exit).toBe(2)
    expect(sparse.summary.alignment.checks[0]).toMatchObject({ locations: 6, reason: 'insufficient-landmarks' })
    // Opposite errors of 12 mm each relative to baseline. Only the adjacent pair fails.
    for (const i of [1, 2]) data.visits[i].images[0].registration.checks[0].x += (i === 1 ? 1 : -1) * 12 * 0.012 / (1 + 2 / 32)
    const shifted = await assess('shifted', 6, 20)
    expect(shifted.exit).toBe(2)
    expect(shifted.summary).toMatchObject({ status: 'partial', currentAlerts: 0, historicalCrossings: 0, patches: 0, unknownCells: 96 })
    expect(shifted.summary.alignment.checks[0].reason).toBeNull()
    expect(shifted.summary.alignment.checks[1]).toMatchObject({ from: 1, to: 2, reason: 'landmark-shift' })
    expect(shifted.summary.alignment.checks[1].maxShiftMm).toBeCloseTo(24, 5)
    expect(shifted.report.timeline[1].reason).toBe('repeat-alignment')
    expect(read(join(shifted.review, 'survey.csv')).match(/,unknown\n/g)).toHaveLength(96)
    expect(read(join(shifted.review, 'inspection.svg'))).toContain('Check landmark alignment')
    expect(read(join(shifted.review, 'blind/locations.geojson'))).not.toContain('landmark-shift')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('one reserved mark can measure a raw offset but cannot qualify a plane', () => {
  const { control, checks } = fresh().visits[0].images[0].registration
  const mark = { ...checks[0], eastMm: checks[0].eastMm + 300, northMm: checks[0].northMm - 400 }
  const [point] = measurePlanarOffsets(control, [mark])
  expect(point!.eastMm).toBeCloseTo(-300, 5)
  expect(point!.northMm).toBeCloseTo(400, 5)
  expect(point!.errorMm).toBeCloseTo(500, 5)
  expect(() => registerPlane({ control, checks: [mark] }, 120, 120, 1000)).toThrow()
  expect(() => measurePlanarOffsets(control, [control[0]])).toThrow()
  expect(() => measurePlanarOffsets(control, [{ ...mark, x: 0 }])).toThrow()
  expect(() => measurePlanarOffsets(control, [{ ...mark, northMm: 10000 }])).toThrow()
  expect(() => measurePlanarOffsets(control, [{ ...mark, x: NaN }])).toThrow()
  expect(measurePlanarOffsets(control, checks)).toEqual(registerPlane({ control, checks }, 120, 120, 20).offsets)
})

test('shared landmark reach agrees with an independent farthest-corner check in every cell', () => {
  const grid = { westMm: 700000000, northMm: 9200000000, width: 13, height: 9, cellMm: 1001 }
  const sites: [number, number][] = [[700001118, -9199999731], [700012961, -9199991410], [699999731, -9199996341]]
  for (const radiusMm of [1, 999, 1234, 2315, 7301, 10000000]) {
    const expected = Array.from({ length: grid.width * grid.height }, (_, index) => {
      const left = grid.westMm + (index % grid.width) * grid.cellMm
      const top = -grid.northMm + Math.floor(index / grid.width) * grid.cellMm
      return Number(sites.some(([x, y]) => [left, left + grid.cellMm].every(e =>
        [top, top + grid.cellMm].every(s => Math.hypot(e - x, s - y) <= radiusMm))))
    })
    expect(landmarkReach({ ...grid, radiusMm }, sites)).toBe(expected.join(''))
  }
  const one = { ...grid, width: 1, height: 1, cellMm: 3000, radiusMm: 5000 }
  const mark: [number, number] = [grid.westMm, -grid.northMm - 1000]
  expect(landmarkReach(one, [mark])).toBe('1')
  expect(landmarkReach({ ...one, radiusMm: 4999 }, [mark])).toBe('0')
  // Each corner is near one of these two sites, but neither covers the whole cell.
  expect(landmarkReach({ ...one, radiusMm: 2000 }, [
    [grid.westMm, -grid.northMm + 1500], [grid.westMm + 3000, -grid.northMm + 1500],
  ])).toBe('0')
})

test('a full photo map can still have unsupported cells across baseline and neighbouring visits', async () => {
  const root = temp()
  try {
    const data = fresh(), path = join(root, 'campaign.json'), plan = join(root, 'route.json')
    const config = (maxDistanceMm: unknown) => JSON.stringify({ ...JSON.parse(read(route)),
      repeatChecks: { minLocations: 4, maxShiftMm: 20, maxDistanceMm } })
    for (const bad of [null, false, 0, 0.5, -1, 10000001, '3500']) expect(() => pestRoute(config(bad))).toThrow()
    writeFileSync(plan, config(3500))
    data.routeSha256 = digest(readFileSync(plan))
    for (const visit of data.visits) {
      for (const image of visit.images) {
        const name = image.captureId + '.png'
        copyFileSync(join(dir, name), join(root, name))
      }
    }
    // Different surveyed locations at opposite ends on visits zero and one.
    for (const i of [0, 1]) {
      const mark = data.visits[i].images[i].registration.checks[i]
      mark.id = 'other-' + i
      mark.eastMm++
    }
    writeFileSync(path, JSON.stringify(data))
    const maps = join(root, 'maps'), review = join(root, 'review')
    const receipt = await registerRgbCampaign(plan, path, maps)
    expect(receipt.unknownPixels).toBe(0)
    const replay = await verifyRgbCampaign(maps, receipt.manifestSha256)
    expect(replay.checkpoints).toEqual(receipt.checkpoints)
    const pair = (from: number) => replay.checkpoints.comparisons.find(p => p.from === from && p.to === 2)!
    const a = pair(0).withinReach!, b = pair(1).withinReach!
    expect(a).toHaveLength(96)
    expect(a[0]! + b[0]!).toBe('01')
    expect(a[33]! + b[33]!).toBe('10')
    const result = spawnSync('./buddy', ['farming:scout', maps, receipt.manifestSha256, '1796518500000', review], { encoding: 'utf8' })
    expect(result.status).toBe(2)
    const report = JSON.parse(read(join(review, 'report.json')))
    const expected = [...a].map((v, i) => v === '1' && b[i] === '1' ? '1' : '0').join('')
    expect(report.alignment).toMatchObject({ passed: true, withinReach: expected, outsideReach: expected.split('0').length - 1 })
    expect(report.timeline[1].comparable).toBe(expected.split('1').length - 1)
    expect(report.timeline[1].reason).toBe('coverage')
    expect(report.currentAlerts).toBe(0)
    expect(read(join(review, 'survey.csv')).match(/,unknown\n/g)).toHaveLength(96)
    expect(read(join(review, 'blind/locations.geojson'))).not.toContain('withinReach')
    pair(0).withinReach = '1'
    expect(() => analyzePests(replay.routeText, replay.history, 1796518500000, replay)).toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('unchanged stripes cannot trigger a growing patch from repeated samples of the same source pixel', async () => {
  const root = temp(), maps = join(root, 'maps'), scout = join(root, 'scout')
  const stripes = 'tests/fixtures/agriculture/unchanged-stripes'
  try {
    const result = await registerRgbCampaign(join(stripes, 'route.json'), join(stripes, 'campaign.json'), maps)
    const screen = await scoutRegisteredMaps(maps, result.manifestSha256, 3000, scout)
    expect(screen.currentAlerts).toBe(0)
    expect(screen.status).toBe('partial')
    expect(screen.registration.unknownPixels).toBe(0)
    expect(screen.registration.reusedPixelCells).toBe(136)
    expect(screen.alignment?.passed).toBe(true)
    expect(screen.unknownCells).toBe(64)
    expect(read(join(scout, 'survey.csv')).match(/,unknown\n/g)).toHaveLength(64)
    expect(read(join(scout, 'blind/checks.csv')).match(/,unchecked\n/g)).toHaveLength(64)
    expect(read(join(scout, 'blind/locations.geojson'))).not.toContain('reused')
    const file = (path: string, name = path) => new File([read(join(scout, path))], name)
    const inputs = [file('manifest.json'), file('survey.csv'), file('blind/locations.geojson', 'locations.geojson'),
      file('blind/checks.csv', 'ground-checks.csv')]
    const review = await reviewGround([...inputs, file('registration.json')], screen.manifestSha256)
    const visits = JSON.parse(read(join(maps, 'manifest.json'))).results
    const affected = new Set<number>([...visits[0].reusedCells, ...visits[2].reusedCells])
    expect(review.repeatedCells).toBe(affected.size)
    for (const site of review.sites) {
      const cell = Number(site.sample.slice(5))
      expect(Boolean(site.pixelReuse)).toBe(affected.has(cell))
    }
    expect((await reviewGround(inputs, screen.manifestSha256)).repeatedCells).toBeUndefined()
    await expect(reviewGround([...inputs, new File(['{}'], 'registration.json')], screen.manifestSha256)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('a discarded coarse view cannot invalidate the distinct winning pixels in an overlap', async () => {
  const root = temp(), maps = join(root, 'maps')
  const stripes = 'tests/fixtures/agriculture/unchanged-stripes'
  try {
    const input = JSON.parse(read(join(stripes, 'campaign.json')))
    const visit = input.visits[0]
    input.visits = [visit]
    copyFileSync(join(stripes, 'source-0.png'), join(root, 'source-0.png'))
    const path = join(root, 'fine.png')
    copyFileSync(join(dir, 'frame-0-0.png'), path)
    const captureId = 'fine', triggerId = 'fine-trigger', capturedAtMs = 1000
    const registration = structuredClone(visit.images[0].registration)
    for (const p of [...registration.control, ...registration.checks]) {
      p.x = 60 + (p.eastMm - 500000600) / 25
      p.y = 60 + (4099999400 - p.northMm) / 25
    }
    visit.triggers.push({ captureId, triggerId, capturedAtMs, imageSha256: digest(readFileSync(path)) })
    visit.images.push({ captureId, triggerId, capturedAtMs, registration })
    const file = join(root, 'campaign.json')
    writeFileSync(file, JSON.stringify(input))
    const receipt = await registerRgbCampaign(join(stripes, 'route.json'), file, maps)
    expect(receipt.reusedPixelCells).toBeUndefined()
    expect(receipt.unknownPixels).toBe(0)
    expect(readFileSync(join(maps, 'v-0.sources')).every(v => v === 2)).toBe(true)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('saved map verification checks the partial final chunk and exact file length', async () => {
  const root = temp(), maps = join(root, 'maps')
  try {
    const plan = JSON.stringify({ ...JSON.parse(read(route)), samplesPerSide: 20 })
    const input = fresh()
    input.routeSha256 = pestRoute(plan).routeSha256
    const planPath = join(root, 'route.json'), path = join(root, 'campaign.json')
    writeFileSync(planPath, plan)
    writeFileSync(path, JSON.stringify(input))
    for (const visit of input.visits) {
      for (const image of visit.images) {
        const file = image.captureId + '.png'
        copyFileSync(join(dir, file), join(root, file))
      }
    }
    const { manifestSha256 } = await registerRgbCampaign(planPath, path, maps)
    const verify = () => verifyRgbCampaign(maps, manifestSha256)
    const file = join(maps, 'visit-1.tif'), original = readFileSync(file)
    expect(original.length).toBeGreaterThan(128 * 1024)
    expect((await verify()).receipt.verifiedFiles).toBe(21)
    const changed = Buffer.from(original)
    changed[changed.length - 1] = changed.at(-1)! ^ 1
    for (const bytes of [changed, original.subarray(0, -1), Buffer.concat([original, Buffer.from([0])])]) {
      writeFileSync(file, bytes)
      await expect(verify()).rejects.toThrow()
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30000)

test('a missing view on the middle visit cannot inherit a previous winner or hide its return', async () => {
  const root = temp(), maps = join(root, 'maps')
  try {
    const data = fresh()
    data.visits[1].triggers.pop()
    data.visits[1].images.pop()
    for (const visit of data.visits) {
      for (const image of visit.images) {
        const name = image.captureId + '.png'
        copyFileSync(join(dir, name), join(root, name))
      }
    }
    const input = join(root, 'campaign.json')
    writeFileSync(input, JSON.stringify(data))
    const result = await registerRgbCampaign(route, input, maps)
    expect(result.unknownPixels).toBe(12 * 24)
    const { history } = await verifyRgbCampaign(maps, result.manifestSha256)
    const visits = JSON.parse(history).visits
    for (const i of [0, 1, 2]) {
      const sources = readFileSync(join(maps, 'visit-' + i + '.sources'))
      const pixels = Buffer.from(visits[i].data, 'base64')
      const right = Array.from({ length: 24 }, (_, row) => row * 36 + 35)
      expect(right.map(index => sources[index])).toEqual(Array(24).fill(i === 1 ? 0 : 2))
      expect(right.map(index => pixels[index * 4 + 3])).toEqual(Array(24).fill(i === 1 ? 0 : 1))
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
