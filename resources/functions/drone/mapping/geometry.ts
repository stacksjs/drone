import type { Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import type { SurveyConfig, SurveyPlan, SurveyPoint } from './types'
import { createCalibratedCamera } from '../camera/calibrated'
import { rotateBodyToNed } from '../controls/physics'

const heldOutDepthCache = new WeakMap<readonly { opticalDepthM: number }[], readonly [number, number]>()
export function heldOutDepthRange(heldOut: readonly { opticalDepthM: number }[]): readonly [number, number] {
  const frozen = Object.isFrozen(heldOut)
  if (frozen) {
    const cached = heldOutDepthCache.get(heldOut)
    if (cached) return cached
  }
  let min = Infinity, max = -Infinity
  for (let i = 0; i < heldOut.length; i++) {
    const d = heldOut[i]!.opticalDepthM
    if (!Number.isFinite(d)) throw new RangeError('Invalid held-out optical depth')
    if (d < min) min = d
    if (d > max) max = d
  }
  const range = [min, max] as const
  if (frozen) heldOutDepthCache.set(heldOut, range)
  return range
}

/** Allocation-free plane intersection writing into `out`. */
export function intersectSurveyRayInto(config: SurveyConfig, ox: number, oy: number, oz: number, rx: number, ry: number, rz: number, out: SensorVector, minDepthM?: number, maxDepthM?: number): SensorVector {
  const down = config.terrain.downAtOriginM, gn = config.terrain.gradient[0], ge = config.terrain.gradient[1]
  if (!Number.isFinite(ox) || !Number.isFinite(oy) || !Number.isFinite(oz)
    || !Number.isFinite(rx) || !Number.isFinite(ry) || !Number.isFinite(rz)
    || !Number.isFinite(down) || !Number.isFinite(gn) || !Number.isFinite(ge)) throw new RangeError('Invalid survey ray')
  const denominator = rz - gn * rx - ge * ry
  if (denominator <= .1) throw new RangeError('Survey ray is at or above the terrain horizon')
  const depth = (down + gn * ox + ge * oy - oz) / denominator
  let minDepth = minDepthM, maxDepth = maxDepthM
  if (minDepth === undefined || maxDepth === undefined) {
    const range = heldOutDepthRange(config.heldOut)
    minDepth = range[0]; maxDepth = range[1]
  }
  if (depth < minDepth || depth > maxDepth) throw new RangeError('Survey terrain outside held-out optical depths')
  out[0] = ox + rx * depth
  out[1] = oy + ry * depth
  out[2] = oz + rz * depth
  return out
}

/** Plane intersection. Ray scale is preserved, so optical rays with Z=1 yield optical depth. */
export function intersectSurveyRay(config: SurveyConfig, origin: SensorVector, ray: SensorVector): SensorVector {
  return intersectSurveyRayInto(config, origin[0], origin[1], origin[2], ray[0], ray[1], ray[2], [0, 0, 0])
}

/** Four image-corner intersections including the calibrated body-to-camera lever arm. */
export function projectSurveyFootprint(plan: Pick<SurveyPlan, 'config'>, positionM: SensorVector, quaternionWxyz: Quaternion, prebuiltCamera?: ReturnType<typeof createCalibratedCamera>): SurveyPoint[] {
  if (positionM.length !== 3 || quaternionWxyz.length !== 4 || ![...positionM, ...quaternionWxyz].every(Number.isFinite) || Math.abs(Math.hypot(...quaternionWxyz) - 1) > 1e-6) throw new RangeError('Invalid survey capture pose')
  const camera = prebuiltCamera ?? createCalibratedCamera(plan.config.calibration, plan.config.heldOut)
  const lever = rotateBodyToNed(quaternionWxyz, camera.originBodyM)
  const origin = positionM.map((n, i) => n + lever[i]!) as SensorVector
  const { width, height } = plan.config.calibration.output
  return ([[0, 0], [width, 0], [width, height], [0, height]] as SurveyPoint[]).map(pixel => {
    const point = intersectSurveyRay(plan.config, origin, rotateBodyToNed(quaternionWxyz, camera.bodyRay(pixel)))
    return [point[0], point[1]]
  })
}
