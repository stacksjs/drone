import { defaultLimits } from '../safety'
import { finiteVector } from '../geometry'
import { validSurveyCadence, type CadenceReport } from './cadence'
import { createHash } from 'node:crypto'
import { stationSpacing, type SurveyTiming } from '../mapping/stations'
import assert from 'node:assert/strict'
import type { Vector3 } from '../types'
import { syntheticFarmPlan, syntheticSurveyPair } from './synthetic-survey'
import { observeSurveyPass } from './survey-pass'
import { replaySurveyCamera } from './survey-replay'

type Observations = ReturnType<ReturnType<typeof observeSurveyPass>['finish']>
interface Leg { end: Vector3, elapsedMs: number, maxAltitudeErrorM: number, maxCrossTrackM: number }
interface Pair {
  evidence: string
  pair: number
  firmware: string
  defaults: string
  cadence: CadenceReport
  minimumBatteryPercent: number
  photosCaptured: number
  hardwareValidated: boolean
  back: Leg
  landed: { positionHealthy: boolean, armed: boolean, mode: string, position: Vector3, batteryPercent: number }
  passes: { lane: ReturnType<typeof syntheticSurveyPair>[number], observations: Observations, approach: Leg, pass: Leg }[]
}

function legEnd(leg: Leg, expected: number[], deadline: number) {
  assert(finiteVector(leg.end) && [leg.elapsedMs, leg.maxAltitudeErrorM, leg.maxCrossTrackM].every(Number.isFinite))
  assert(leg.elapsedMs > 0 && leg.elapsedMs <= deadline)
  assert(leg.maxAltitudeErrorM >= 0 && leg.maxAltitudeErrorM < 1 && leg.maxCrossTrackM >= 0 && leg.maxCrossTrackM < 1)
  assert(Math.hypot(leg.end.north - expected[0]!, leg.end.east - expected[1]!) < 0.25 && Math.abs(leg.end.down + 12) < 0.25)
}

/** Recheck every observed metre before admitting a pair. Each process has its own frame counter. */
export function verifySurveyPairs(runs: Pair[]) {
  assert(Array.isArray(runs) && runs.length === 12, 'Expected twelve independent runs')
  const passes = []
  for (const [i, run] of runs.entries()) {
    assert.equal(run.evidence, 'arducopter-sitl-survey-pair')
    assert.equal(run.firmware, '0cab7ddc9e9f1ef7f7c88138fcf925824fb952eb15e4f69cd6c8ef9210e25bf0')
    assert.equal(run.defaults, '5e01345b45d1c6190b28bece5638bbdd4cf1cce35e05bbbf480ab24d2b51aa0e')
    assert.equal(run.pair, i + 1)
    assert.equal(run.photosCaptured, 0)
    assert.equal(run.hardwareValidated, false)
    assert(Number.isInteger(run.minimumBatteryPercent) && Number.isInteger(run.landed.batteryPercent), 'Invalid survey battery readings')
    assert(run.minimumBatteryPercent >= 30 && run.minimumBatteryPercent <= run.landed.batteryPercent && run.landed.batteryPercent <= 100)
    assert.equal(run.landed.positionHealthy, true)
    assert(validSurveyCadence(run.cadence, defaultLimits.maxTelemetryAgeMs) && run.cadence.elapsedMs >= 10000)
    assert(finiteVector(run.landed.position))
    assert.equal(run.landed.armed, false)
    assert.equal(run.landed.mode, 'land')
    const { north, east, down } = run.landed.position
    assert(Math.hypot(north, east) < 1 && Math.abs(down) < 1)
    legEnd(run.back, [0, 0, -12], 30000)
    const lanes = syntheticSurveyPair(run.pair)
    assert(Array.isArray(run.passes) && run.passes.length === 2)
    let previous = 0
    for (const [index, { lane, approach, pass, observations }] of run.passes.entries()) {
      assert.deepEqual(lane, lanes[index])
      legEnd(approach, lane.fromM, 30000)
      legEnd(pass, lane.toM, lane.lengthM === 40 ? 95000 : 65000)
      const track = observeSurveyPass(lane)
      let time = -1
      assert(Array.isArray(observations.trace) && observations.trace.length <= 512)
      assert.equal(observations.samples, observations.trace.length)
      for (const row of observations.trace) {
        assert(Array.isArray(row) && row.length === 5)
        const [frame, ms, north, east, down] = row
        assert(frame > previous && ms > time && ms <= pass.elapsedMs)
        track.record(frame, ms, { north, east, down })
        previous = frame
        time = ms
      }
      const checked = track.finish()
      assert.deepEqual(checked.metres, observations.metres)
      assert.equal(checked.maxGapMs, observations.maxGapMs)
      assert.equal(checked.maxAltitudeErrorM, observations.maxAltitudeErrorM)
      assert(Number.isFinite(observations.maxCrossTrackM))
      assert(Math.abs(checked.maxCrossTrackM - observations.maxCrossTrackM) < 1e-12)
      assert.deepEqual(checked.trace.at(-1)!.slice(2), [pass.end.north, pass.end.east, pass.end.down])
      passes.push({ lane, pair: run.pair, elapsedMs: pass.elapsedMs, trace: checked.trace })
    }
  }
  return passes
}

export function replaySurveyPairs(runs: Pair[]) {
  const passes = verifySurveyPairs(runs)
  const results = passes.map(p => replaySurveyCamera(p.trace, 'none', p.lane))
  const { source, attitude, clock, corrections, hardwareValidated, origin, calibration, exposureTimeUs, captureSpacingM } = results[0]!
  let sequence = 0
  const images = results.flatMap((result, i) => result.images.map(image => ({
    ...image, pair: passes[i]!.pair, shutterSequence: image.sequence, sequence: ++sequence,
  })))
  return { source, attitude, clock, corrections, hardwareValidated, origin, calibration, exposureTimeUs, captureSpacingM, images, lanes: passes.map((p, i) => ({
    ...p.lane, pair: p.pair, samples: p.trace.length, modeledPhotos: results[i]!.images.length,
  })), simulationRuns: runs.length, minimumBatteryPercent: Math.min(...runs.map(run => run.minimumBatteryPercent)) }
}

/** Only the retained, independently verified synthetic flight records can supply timing. */
export function retainedSurveyTiming(source: string): SurveyTiming {
  const sourceSha256 = createHash('sha256').update(source).digest('hex')
  if (sourceSha256 !== 'd19010ade8276b06588cd3bf8e3c72cadadfc6ab0574a26d1f3a9769851bd316')
    throw new TypeError('Expected the retained synthetic crosshatch observations')
  return { sourceSha256, spacingM: stationSpacing(syntheticFarmPlan().survey), passes: verifySurveyPairs(JSON.parse(source)) }
}
