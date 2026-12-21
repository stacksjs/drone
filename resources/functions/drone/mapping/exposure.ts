import type { RigidBodyState } from '../controls/physics'
import type { SensorVector } from '../sensors/types'
import type { SurveyPlan } from './types'
import { multiplyQuaternion, normalizeQuaternion, rotateBodyToNed } from '../estimation/frames'

export const exposureSamples = 9

export function exposureModel(plan: Pick<SurveyPlan, 'config'>, readoutUs: number) {
  const { exposureTimeUs, minTriggerIntervalMs, calibration } = plan.config
  const spanUs = exposureTimeUs + readoutUs
  // An ACK arrives 20 ms after the virtual frame midpoint. Never model a row past that ACK.
  if (!Number.isSafeInteger(readoutUs) || readoutUs < 0 || spanUs > 40000 || spanUs > minTriggerIntervalMs * 1000
    || calibration.output.height < 2 || calibration.evidence !== 'synthetic')
    throw new RangeError('Invalid synthetic readout or exposure window')
  return {
    id: 'ned-checker-landmarks', version: 2, seed: null, exposureModel: 'uniform-midpoint-quadrature',
    samplesPerPixel: exposureSamples, exposureTimeUs, readoutUs, spanUs,
    rollingShutterModeled: readoutUs > 0, scan: readoutUs ? 'output-top-to-bottom' : 'simultaneous',
    motion: 'constant-ned-velocity-and-body-rate', timestamp: 'frame-midpoint',
  }
}

/** Constant body-frame angular velocity requires right multiplication in body-to-NED convention. */
export function exposurePose(body: RigidBodyState, leverBodyM: SensorVector, seconds: number) {
  const [p, q, r] = body.angularRateRadS
  const magnitude = Math.hypot(p, q, r), half = seconds * magnitude / 2
  const scale = magnitude ? Math.sin(half) / magnitude : 0
  const attitude = normalizeQuaternion(multiplyQuaternion(body.quaternionWxyz, [Math.cos(half), p * scale, q * scale, r * scale]))
  const lever = rotateBodyToNed(attitude, leverBodyM)
  const origin = body.positionM.map((n, i) => n + body.velocityMps[i]! * seconds + lever[i]!) as SensorVector
  return { attitude, origin }
}
