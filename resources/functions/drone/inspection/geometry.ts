import type { Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import type { InspectionAsset, InspectionPlan } from './types'
import { createCalibratedCamera } from '../camera/calibrated'
import { rotateBodyToNed } from '../controls/physics'

export function inspectionRotate(q: Quaternion, v: SensorVector): SensorVector { return rotateBodyToNed(q, v) }
export function inspectionAssetPoint(asset: InspectionAsset, uM: number, vM: number): SensorVector {
  return [asset.centerM[0], asset.centerM[1] + uM, asset.centerM[2] - vM]
}
/** Exact minimum distance from a line segment to the finite axis-aligned rectangular face. */
export function inspectionSegmentSeparation(asset: InspectionAsset, from: SensorVector, to: SensorVector): number {
  const low = [asset.centerM[0], asset.centerM[1] - asset.widthM / 2, asset.centerM[2] - asset.heightM / 2]
  const high = [asset.centerM[0], asset.centerM[1] + asset.widthM / 2, asset.centerM[2] + asset.heightM / 2]
  const delta = to.map((n, i) => n - from[i]!), breaks = [0, 1]
  for (let i = 0; i < 3; i++) if (delta[i] !== 0) for (const edge of [low[i]!, high[i]!]) {
    const t = (edge - from[i]!) / delta[i]!
    if (t > 0 && t < 1) breaks.push(t)
  }
  breaks.sort((a, b) => a - b)
  const squared = (t: number) => from.reduce((sum, n, i) => { const p = n + delta[i]! * t; return sum + (p - Math.max(low[i]!, Math.min(high[i]!, p))) ** 2 }, 0)
  let minimum = Math.min(...breaks.map(squared))
  for (let b = 0; b < breaks.length - 1; b++) {
    const left = breaks[b]!, right = breaks[b + 1]!, mid = (left + right) / 2
    let aa = 0, ab = 0
    for (let i = 0; i < 3; i++) {
      const p = from[i]! + delta[i]! * mid
      if (p >= low[i]! && p <= high[i]!) continue
      const edge = p < low[i]! ? low[i]! : high[i]!
      aa += delta[i]! ** 2; ab += delta[i]! * (from[i]! - edge)
    }
    if (aa > 0) minimum = Math.min(minimum, squared(Math.max(left, Math.min(right, -ab / aa))))
  }
  return Math.sqrt(minimum)
}
interface CachedInspectionCamera {
  camera: ReturnType<typeof createCalibratedCamera>
  width: number
  height: number
  bodyRays: Float64Array | null
}
const inspectionCameraCache = new WeakMap<InspectionPlan, CachedInspectionCamera>()
function getCachedInspectionCamera(plan: InspectionPlan, buildRays: boolean): CachedInspectionCamera {
  const { width, height } = plan.config.calibration.output
  let entry = inspectionCameraCache.get(plan)
  if (!entry || entry.width !== width || entry.height !== height) {
    entry = { camera: createCalibratedCamera(plan.config.calibration, plan.config.heldOut), width, height, bodyRays: null }
    inspectionCameraCache.set(plan, entry)
  }
  if (buildRays && !entry.bodyRays && Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 && width * height <= 65536) {
    const bodyRays = new Float64Array(width * height * 3)
    let o = 0
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const ray = entry.camera.bodyRay([x + 0.5, y + 0.5])
      bodyRays[o++] = ray[0]
      bodyRays[o++] = ray[1]
      bodyRays[o++] = ray[2]
    }
    entry.bodyRays = bodyRays
  }
  return entry
}
export function inspectionProjector(plan: InspectionPlan, pose: { positionM: SensorVector, quaternionWxyz: Quaternion }, centerM: SensorVector = plan.config.asset.centerM, precomputeRays = true) {
  if (!Array.isArray(pose.positionM) || pose.positionM.length !== 3 || pose.positionM.some(n => !Number.isFinite(n) || Math.abs(n) > 1000) || !Array.isArray(pose.quaternionWxyz) || pose.quaternionWxyz.length !== 4 || pose.quaternionWxyz.some(n => !Number.isFinite(n)) || Math.abs(Math.hypot(...pose.quaternionWxyz) - 1) > 1e-6 || !Array.isArray(centerM) || centerM.length !== 3 || centerM.some(n => !Number.isFinite(n) || Math.abs(n) > 1000)) throw new RangeError('Invalid inspection projection pose')
  const cached = getCachedInspectionCamera(plan, precomputeRays)
  const { camera, width, height, bodyRays } = cached
  const lever = inspectionRotate(pose.quaternionWxyz, camera.originBodyM)
  const origin: SensorVector = [pose.positionM[0] + lever[0], pose.positionM[1] + lever[1], pose.positionM[2] + lever[2]]
  const c0 = inspectionRotate(pose.quaternionWxyz, [1, 0, 0])
  const c1 = inspectionRotate(pose.quaternionWxyz, [0, 1, 0])
  const c2 = inspectionRotate(pose.quaternionWxyz, [0, 0, 1])
  const minDepth = camera.report.minDepthM, maxDepth = camera.report.maxDepthM
  const halfW = plan.config.asset.widthM / 2 + 1e-10, halfH = plan.config.asset.heightM / 2 + 1e-10
  return {
    origin,
    project(pixel: [number, number], finiteFace = true): { pointM: SensorVector, uvM: [number, number], distanceM: number, incidenceRad: number } | null {
      let dx: number, dy: number, dz: number
      const gx = pixel[0] - 0.5, gy = pixel[1] - 0.5
      if (bodyRays && Number.isInteger(gx) && Number.isInteger(gy) && gx >= 0 && gx < width && gy >= 0 && gy < height) {
        const o = (gy * width + gx) * 3
        dx = bodyRays[o]!; dy = bodyRays[o + 1]!; dz = bodyRays[o + 2]!
      }
      else {
        const body = camera.bodyRay(pixel)
        dx = body[0]; dy = body[1]; dz = body[2]
      }
      const rx = c0[0] * dx + c1[0] * dy + c2[0] * dz
      const ry = c0[1] * dx + c1[1] * dy + c2[1] * dz
      const rz = c0[2] * dx + c1[2] * dy + c2[2] * dz
      const norm = Math.hypot(rx, ry, rz)
      // Visible south side only. Reject parallel/grazing and rear-face projections.
      if (rx / norm < .1 || centerM[0] <= origin[0]) return null
      const t = (centerM[0] - origin[0]) / rx
      if (t < minDepth || t > maxDepth) return null
      const pointM: SensorVector = [origin[0] + rx * t, origin[1] + ry * t, origin[2] + rz * t]
      const uvM: [number, number] = [pointM[1] - centerM[1], centerM[2] - pointM[2]]
      if (finiteFace && (Math.abs(uvM[0]) > halfW || Math.abs(uvM[1]) > halfH)) return null
      return { pointM, uvM, distanceM: t * norm, incidenceRad: Math.acos(Math.max(-1, Math.min(1, rx / norm))) }
    },
  }
}
export function projectInspectionPixel(plan: InspectionPlan, pose: { positionM: SensorVector, quaternionWxyz: Quaternion }, pixel: [number, number], centerM?: SensorVector) {
  return inspectionProjector(plan, pose, centerM, false).project(pixel)
}
