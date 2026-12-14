import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { syntheticSurveyPair } from '../../resources/functions/drone/drivers/arducopter-survey'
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
