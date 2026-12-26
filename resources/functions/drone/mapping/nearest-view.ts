import type { SensorVector } from '../sensors/types'
import type { Quaternion } from '../estimation/frames'
import type { createCalibratedCamera } from '../camera/calibrated'
import { rotateNedToBody } from '../estimation/frames'

interface View {
  positionM: SensorVector
  cameraPositionM: SensorVector
  quaternionWxyz: Quaternion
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
  const delta: SensorVector = [0, 0, 0]
  for (let i = 0; i < views.length; i++) {
    const view = views[i]!
    const pos = view.positionM
    delta[0] = px - pos[0]
    delta[1] = py - pos[1]
    delta[2] = pz - pos[2]
    const projected = camera.projectBodyPoint(rotateNedToBody(view.quaternionWxyz, delta))
    if (!projected || projected[0] < 0 || projected[1] < 0 || projected[0] >= width || projected[1] >= height) continue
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
