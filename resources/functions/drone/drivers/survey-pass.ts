import type { Vector3 } from '../types'
import { syntheticSurveyLane } from './arducopter-survey'

/** Observe distinct position frames on the fixed synthetic survey.
 * Each metre requires an actual sample. Never fill gaps by interpolation. */
export function observeSurveyPass(lane = syntheticSurveyLane()) {
  const dn = (lane.toM[0] - lane.fromM[0]) / lane.lengthM
  const de = (lane.toM[1] - lane.fromM[1]) / lane.lengthM
  if (!Number.isInteger(lane.lengthM) || ![24, 40].includes(lane.lengthM)
    || Math.abs(Math.hypot(dn, de) - 1) > 1e-9) throw new Error('Invalid synthetic lane')
  // The fixture is axis aligned. Average the endpoints to cancel cos(90°) roundoff at the 1 m boundary.
  if (Math.min(Math.abs(dn), Math.abs(de)) > 1e-12) throw new Error('Expected a cardinal survey lane')
  const lateral = Math.abs(dn) > 0.5 ? 1 : 0
  const centre = (lane.fromM[lateral] + lane.toM[lateral]) / 2
  const trace: [frame: number, elapsedMs: number, north: number, east: number, down: number][] = []
  const metres: { metre: number, elapsedMs: number, north: number, east: number, down: number }[] = []
  let previousFrame = -1, previousMs = -1, samples = 0, maxGapMs = 0
  let maxCrossTrackM = 0, maxAltitudeErrorM = 0
  return {
    record(frame: number, elapsedMs: number, position: Vector3) {
      if (!Number.isSafeInteger(frame) || frame < 1 || frame < previousFrame || !Number.isFinite(elapsedMs)
        || elapsedMs < 0 || elapsedMs < previousMs) throw new Error('Invalid survey sample order')
      if (frame === previousFrame) return
      const { north, east, down } = position
      const n = north - lane.fromM[0], e = east - lane.fromM[1]
      const progress = dn * n + de * e
      if (![north, east, down].every(Number.isFinite) || progress < -0.5 || progress > lane.lengthM + 0.5)
        throw new Error('Survey sample outside lane')
      maxCrossTrackM = Math.max(maxCrossTrackM, Math.abs((lateral === 0 ? north : east) - centre))
      maxAltitudeErrorM = Math.max(maxAltitudeErrorM, Math.abs(down - lane.fromM[2]))
      maxGapMs = Math.max(maxGapMs, elapsedMs - Math.max(0, previousMs))
      if (maxCrossTrackM >= 1 || maxAltitudeErrorM >= 1 || maxGapMs > 1000)
        throw new Error('Survey deviation or sample gap')
      previousMs = elapsedMs
      previousFrame = frame
      samples++
      if (samples > 512) throw new Error('Survey trace capacity exceeded')
      trace.push([frame, elapsedMs, north, east, down])
      if (Math.floor(progress) === metres.length && progress < lane.lengthM)
        metres.push({ metre: metres.length, elapsedMs, north, east, down })
    },
    finish() {
      if (metres.length !== lane.lengthM) throw new Error('Missing survey metre')
      return { samples, maxGapMs, maxCrossTrackM, maxAltitudeErrorM, metres: structuredClone(metres), trace: structuredClone(trace) }
    },
  }
}
