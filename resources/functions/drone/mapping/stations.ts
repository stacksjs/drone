import type { SensorVector } from '../sensors/types'
import { surveyTriggerFraction } from './capture-limits'
import type { SurveyLane, SurveyPlan } from './types'

export type SurveySample = [frame: number, elapsedMs: number, north: number, east: number, down: number]
export interface SurveyTiming {
  sourceSha256: string
  spacingM: number
  passes: { lane: SurveyLane & { speedMps: number }, pair: number, elapsedMs: number, trace: SurveySample[] }[]
}

export function idealStation(lane: SurveyLane, spacingM: number, index: number): SensorVector {
  const fraction = index * spacingM / lane.lengthM
  return lane.fromM.map((n, axis) => n + (lane.toM[axis]! - n) * fraction) as SensorVector
}

export function stationSpacing(plan: Pick<SurveyPlan, 'captureSpacingM' | 'config'>) {
  return Math.max(plan.captureSpacingM * surveyTriggerFraction, plan.config.speedMps * plan.config.minTriggerIntervalMs / 1000)
}

/** Only for validated recorded passes. Thresholds stay anchored to the start of each lane. */
export function recordedStations(plan: SurveyPlan, lane: SurveyLane, samples: SurveySample[]) {
  const step = stationSpacing(plan), count = 1 + Math.floor(lane.lengthM / step)
  const direction = lane.toM.map((value, axis) => (value - lane.fromM[axis]!) / lane.lengthM)
  const stations: { frame: number, issuedAtMs: number, positionM: SensorVector, stationM: number, progressM: number }[] = []
  for (const [frame, issuedAtMs, north, east, down] of samples) {
    if (stations.length === count) break
    const positionM: SensorVector = [north, east, down]
    const progressM = positionM.reduce((sum, value, axis) => sum + direction[axis]! * (value - lane.fromM[axis]!), 0)
    const stationM = stations.length * step
    if (progressM < stationM) continue
    const previous = stations.at(-1)
    if (previous) {
      const distance = Math.hypot(...positionM.map((value, axis) => value - previous.positionM[axis]!))
      if (!(progressM > previous.progressM && distance <= plan.captureSpacingM)) throw new Error('Insufficient forward overlap')
      if (issuedAtMs - previous.issuedAtMs < plan.config.minTriggerIntervalMs) throw new Error('Camera cycle missed station')
    }
    if (progressM - stationM >= step) throw new Error('Skipped planned station')
    stations.push({ frame, issuedAtMs, positionM, stationM, progressM })
  }
  const distance = (a: SensorVector, b: SensorVector) => Math.hypot(a[0] - b[0], a[1] - b[1])
  if (stations.length !== count || distance(stations[0]!.positionM, lane.fromM) > plan.footprintM.along / 2
    || distance(stations.at(-1)!.positionM, lane.toM) > plan.footprintM.along / 2)
    throw new Error('Incomplete lane coverage')
  return stations
}
