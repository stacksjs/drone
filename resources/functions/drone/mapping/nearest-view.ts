import type { SensorVector } from '../sensors/types'
import type { Quaternion } from '../estimation/frames'
import type { createCalibratedCamera } from '../camera/calibrated'

interface View {
  positionM: SensorVector
  cameraPositionM: SensorVector
  quaternionWxyz: Quaternion
}

const cameraMaxRangeSqCache = new WeakMap<ReturnType<typeof createCalibratedCamera>, number>()
function cameraMaxRangeSq(camera: ReturnType<typeof createCalibratedCamera>): number {
  let cached = cameraMaxRangeSqCache.get(camera)
  if (cached !== undefined) return cached
  const maxDepth = camera.report.maxDepthM
  const [tx, ty, tz] = camera.originBodyM
  const lever = Math.hypot(tx, ty, tz)
  // Valid projections require oz <= maxDepth and hypot(ox, oy) / oz <= 2 => ||optical|| <= maxDepth * sqrt(5).
  const maxRange = maxDepth * Math.SQRT2 * Math.SQRT2 * Math.sqrt(1.25) + lever + 1e-6
  cached = maxRange * maxRange
  cameraMaxRangeSqCache.set(camera, cached)
  return cached
}

/** Count independent projections and retain the closest optical centre. First view wins ties. */
export function nearestView<T extends View>(camera: ReturnType<typeof createCalibratedCamera>, views: readonly T[],
  point: SensorVector, width: number, height: number) {
  let count = 0
  let bestView: T | null = null
  let bestPx = 0
  let bestPy = 0
  let bestDistSq = Infinity
  const px = point[0], py = point[1], pz = point[2]
  const maxRangeSq = cameraMaxRangeSq(camera)
  const projected: [number, number] = [0, 0]
  for (let i = 0; i < views.length; i++) {
    const view = views[i]!
    const pos = view.positionM
    const ax = px - pos[0]
    const ay = py - pos[1]
    const az = pz - pos[2]
    if (ax * ax + ay * ay + az * az > maxRangeSq) continue
    // Inline rotateNedToBody (conjugate quaternion) to avoid per-view array allocations.
    const [w, qx, qy, qz] = view.quaternionWxyz
    const x = -qx, y = -qy, z = -qz
    const bx = (1 - 2 * (y * y + z * z)) * ax + 2 * (x * y - z * w) * ay + 2 * (x * z + y * w) * az
    const by = 2 * (x * y + z * w) * ax + (1 - 2 * (x * x + z * z)) * ay + 2 * (y * z - x * w) * az
    const bz = 2 * (x * z - y * w) * ax + 2 * (y * z + x * w) * ay + (1 - 2 * (x * x + y * y)) * az
    if (!camera.projectBodyPointInto(bx, by, bz, projected)) continue
    if (projected[0] < 0 || projected[1] < 0 || projected[0] >= width || projected[1] >= height) continue
    count++
    const cam = view.cameraPositionM
    const dx = px - cam[0], dy = py - cam[1], dz = pz - cam[2]
    const distSq = dx * dx + dy * dy + dz * dz
    if (!bestView || distSq < bestDistSq) {
      bestView = view
      bestPx = Math.floor(projected[0])
      bestPy = Math.floor(projected[1])
      bestDistSq = distSq
    }
  }
  return {
    selected: bestView ? { view: bestView, pixel: [bestPx, bestPy] as [number, number], distanceM: Math.sqrt(bestDistSq) } : null,
    count,
  }
}
