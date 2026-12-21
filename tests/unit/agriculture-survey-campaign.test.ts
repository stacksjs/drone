import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { syntheticSurveyPair } from '../../resources/functions/drone/drivers/synthetic-survey'
import { verifySurveyPairs } from '../../resources/functions/drone/drivers/survey-campaign'
import { observeSurveyPass } from '../../resources/functions/drone/drivers/survey-pass'
import { exportSurveyReplay } from '../../scripts/replay-survey-camera'

const recorded = () => Bun.file(new URL('../../docs/arducopter-sitl-crosshatch.json', import.meta.url)).json()

test('both travel directions on each axis require a metre-by-metre traversal at the planned offset', () => {
  for (const pair of [1, 6]) for (const lane of syntheticSurveyPair(pair)) {
    const track = observeSurveyPass(lane)
    for (let i = 0; i < lane.lengthM; i++) {
      const t = (i + 0.5) / lane.lengthM
      const north = lane.fromM[0] * (1 - t) + t * lane.toM[0]
      const east = lane.fromM[1] * (1 - t) + t * lane.toM[1]
      track.record(i + 1, i * 500, { north, east, down: -12 })
    }
    expect(track.finish().metres).toHaveLength(lane.lengthM)
    expect(track.finish().maxCrossTrackM).toBeLessThan(1e-12)
    const north = lane.fromM[0] + (lane.lengthM === 24 ? 1.1 : 0)
    const east = lane.fromM[1] + (lane.lengthM === 40 ? 1.1 : 0)
    expect(() => observeSurveyPass(lane).record(1, 0, { north, east, down: -12 })).toThrow('deviation')
  }
  for (const pair of [0, 13, 1.5, NaN]) expect(() => syntheticSurveyPair(pair)).toThrow()
})

test('incomplete, reordered, stale or low-reserve pairs cannot certify the campaign', async () => {
  const runs = await recorded()
  expect(verifySurveyPairs(runs)).toHaveLength(24)
  expect(() => verifySurveyPairs(runs.slice(0, 11))).toThrow()
  const first = runs[0]
  for (const patch of [{ pair: 2 }, { minimumBatteryPercent: 29 }, { hardwareValidated: true },
    { landed: { ...first.landed, armed: true } }, { firmware: 'unknown' }, { passes: first.passes.toReversed() }])
    expect(() => verifySurveyPairs([{ ...first, ...patch }, ...runs.slice(1)])).toThrow()
  const trace = first.passes[1].observations.trace
  trace[1][1] = trace[0][1] + 1001
  expect(() => verifySurveyPairs(runs)).toThrow('sample gap')
})

test('campaign mosaic preserves the independent source frames and shuts down every simulated flight', async () => {
  const root = await mkdtemp(join(tmpdir(), 'crosshatch-'))
  try {
    const result = await exportSurveyReplay(join(root, 'output'), true)
    const manifest = JSON.parse(await readFile(result.manifest, 'utf8'))
    const runs = await recorded()
    expect(result.images).toBe(336)
    expect(manifest.simulationRuns).toBe(12)
    expect(manifest.hardwareValidated).toBe(false)
    expect(manifest.lanes).toHaveLength(24)
    expect(new Set(manifest.images.map((p: { reference: string }) => p.reference)).size).toBe(24)
    const sources = new Set()
    for (const [index, photo] of manifest.images.entries()) {
      const pair = runs[photo.pair - 1]
      expect(pair.landed.armed).toBe(false)
      expect(pair.photosCaptured).toBe(0)
      const pass = pair.passes.find((p: { lane: { id: string } }) => p.lane.id === photo.reference)
      const event = pass.observations.trace.find((row: number[]) => row[0] === photo.frame)
      expect(event.slice(1)).toEqual([photo.capturedAtMs, ...photo.positionM])
      expect(photo.stationM).toBeCloseTo((photo.shutterSequence - 1) * 2.1942478969922883, 7)
      expect(photo.progressM).toBeGreaterThanOrEqual(photo.stationM)
      expect(photo.progressM - photo.stationM).toBeLessThan(.123)
      expect(photo.sequence).toBe(index + 1)
      expect(photo.sessionId).toBe('synthetic-crosshatch-' + photo.reference)
      sources.add([photo.pair, photo.frame].join('/'))
      expect(createHash('sha256').update(await readFile(join(result.directory, photo.path))).digest('hex')).toBe(photo.sha256)
    }
    expect(sources.size).toBe(result.images)
    const image = await decode(await readFile(join(result.directory, 'field.png')))
    expect([image.width, image.height]).toEqual([96, 160])
    expect(image.data.every((value, i) => i % 4 !== 3 || value === 255)).toBe(true)
    const gaps = JSON.parse(await readFile(join(result.directory, 'gaps.geojson'), 'utf8'))
    expect(gaps.features).toEqual([])
    for (const parcel of manifest.map.parcels)
      expect([parcel.coveredM2, parcel.multipleViewsM2, parcel.bothAxesM2, parcel.missingM2]).toEqual([480, 480, 480, 0])
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 30000)

import { command } from '@stacksjs/testing'
import { retainedSurveyTiming } from '../../resources/functions/drone/drivers/survey-campaign'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'

test('recorded positions drive the exposure schedule and recorded pass durations constrain the pack split', async () => {
  const path = 'docs/arducopter-sitl-crosshatch.json'
  const result = await command(['mapping:plan', '--sorties', '--config', 'examples/survey-74wh.json', '--series', 'examples/survey-series.json',
    '--packs', 'examples/survey-packs.json', '--sitl-timing', path]).withTimeout(60000)
  expect(result.exitCode).toBe(0)
  const report = JSON.parse(result.stdout)
  const runs = await recorded()
  expect(report.replay.sourceSha256).toBe(createHash('sha256').update(await readFile(path)).digest('hex'))
  expect(report.replay.physicalTimingVerified).toBe(false)
  expect(report.physicalFlightEnabled).toBe(false)
  expect(report.replay.passes).toHaveLength(24)
  expect(report.replay.minIntervalMs).toBeCloseTo(3421.829208, 5)
  expect(report.replay.maxOvershootM).toBeCloseTo(.122309, 5)
  expect(report.coverage.coveredSamples).toBe(4096)
  expect(report.coverage.overlappingSamples).toBe(4096)
  const passes = runs.flatMap((run: { passes: unknown[] }) => run.passes)
  for (const [i, selected] of report.replay.passes.entries()) {
    const { lane, observations, pass } = passes[i]
    expect(selected.elapsedMs).toBe(pass.elapsedMs)
    expect(selected.lane).toBe(lane.id)
    expect(selected.pair).toBe(1 + Math.floor(i / 2))
    expect(selected.frames).toHaveLength(i < 9 ? 19 : 11)
    const axis = i < 9 ? 0 : 1
    const sign = Math.sign(lane.toM[axis] - lane.fromM[axis])
    for (const [index, frame] of selected.frames.entries()) {
      const first = observations.trace.find((row: number[]) =>
        sign * (row[axis + 2]! - lane.fromM[axis]) >= index * 2.1942478969922883)
      expect(frame).toBe(first[0])
    }
  }
  const config = await Bun.file('examples/survey-74wh.json').json()
  const storage = await Bun.file('examples/survey-series.json').json()
  const oldMiddle = createSurveyCampaign(config, storage).flights[1]!
  const extra = passes.map((item: { pass: { elapsedMs: number }, lane: { lengthM: number } }) =>
    Math.max(0, item.pass.elapsedMs / 1000 - item.lane.lengthM / .6))
  const seconds = (a: number, b: number) => extra.slice(a, b).reduce((sum: number, s: number) => sum + s, 0)
  expect(oldMiddle.requiredWh + seconds(6, 17) * 240 / 3600).toBeGreaterThan(51.8)
  expect(report.flights).toHaveLength(3)
  for (const [i, [a, b, photos]] of ([[0, 6, 114], [6, 16, 134], [16, 24, 88]] as const).entries()) {
    const f = report.flights[i]
    expect([f.firstLane, f.lastLane, f.estimatedPhotos]).toEqual(['lane-' + (a + 1), 'lane-' + b, photos])
    expect(f.estimatedSeconds).toBeCloseTo(f.distanceM / .6 + 16 + (b - a) * 4 + seconds(a, b), 7)
    expect(f.requiredWh).toBeLessThanOrEqual(51.8)
    expect(f.marginAboveReserveWh).toBeCloseTo(51.8 - f.requiredWh, 8)
  }
  expect(report.packBudget.selected.totalCents).toBe(34809)
}, 65000)

test('recorded timing rejects altered traces, geometry, speed and late cameras despite nominal spacing', async () => {
  const text = await Bun.file('docs/arducopter-sitl-crosshatch.json').text()
  const timing = retainedSurveyTiming(text)
  const config = await Bun.file('examples/survey-74wh.json').json()
  const storage = await Bun.file('examples/survey-series.json').json()
  expect(() => retainedSurveyTiming(text + ' ')).toThrow('retained')
  expect(() => createSurveyCampaign({ ...config, speedMps: .5 }, storage, timing)).toThrow('lane')
  expect(() => createSurveyCampaign({ ...config, origin: { ...config.origin, latitudeDeg: 0 } }, storage, timing)).toThrow('geometry')
  const slow = { ...storage, maxCycleMs: 3422 }
  expect(createSurveyCampaign(config, slow).estimatedPhotos).toBe(336)
  expect(() => createSurveyCampaign(config, slow, timing)).toThrow('recorded trigger interval')
})

test('paired flight receipts require numeric landing, reserve, cadence and trace evidence', async () => {
  const runs = await recorded()
  for (const fault of ['landing', 'back', 'approach', 'altitude', 'leg-time', 'charge', 'fraction', 'duration', 'gap', 'rate', 'frames', 'width', 'cross-track']) {
    const first = structuredClone(runs[0])
    if (fault === 'landing') first.landed.position.north = null
    if (fault === 'back') first.back.end.east = null
    if (fault === 'approach') first.passes[0].approach.maxCrossTrackM = false
    if (fault === 'altitude') first.passes[1].pass.maxAltitudeErrorM = null
    if (fault === 'leg-time') first.back.elapsedMs = String(first.back.elapsedMs)
    if (fault === 'charge') {
      first.minimumBatteryPercent = '30'
      first.landed.batteryPercent = '5'
    }
    if (fault === 'fraction') first.minimumBatteryPercent = 30.5
    if (fault === 'duration') first.cadence.elapsedMs = String(first.cadence.elapsedMs)
    if (fault === 'gap') first.cadence.systemStatus.maxGapMs = true
    if (fault === 'rate') first.cadence.heartbeat.hz = 0
    if (fault === 'frames') first.cadence.localPosition.frames = 2.5
    if (fault === 'width') first.passes[0].observations.trace[0].push(null)
    if (fault === 'cross-track') first.passes[1].observations.maxCrossTrackM = String(first.passes[1].observations.maxCrossTrackM)
    expect(() => verifySurveyPairs([first, ...runs.slice(1)])).toThrow()
  }
})

test('a bad reserve in the final pair stops export before any map or photo is written', async () => {
  const root = await mkdtemp(join(tmpdir(), 'crosshatch-reserve-'))
  try {
    const runs = await recorded()
    runs[11].minimumBatteryPercent = '30'
    runs[11].landed.batteryPercent = '5'
    for (const run of runs) await Bun.write(join(root, 'pair-' + run.pair + '.json'), JSON.stringify(run))
    const target = join(root, 'result')
    await expect(exportSurveyReplay(target, true, root)).rejects.toThrow('Invalid survey battery readings')
    expect(await readdir(root)).toHaveLength(12)
  }
  finally { await rm(root, { recursive: true, force: true }) }
})
