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
  let selected: { view: T, pixel: [number, number], distanceM: number } | null = null
  for (const view of views) {
    const delta = point.map((n, i) => n - view.positionM[i]!) as SensorVector
    const projected = camera.projectBodyPoint(rotateNedToBody(view.quaternionWxyz, delta))
    if (!projected || projected[0] < 0 || projected[1] < 0 || projected[0] >= width || projected[1] >= height) continue
    count++
    const distanceM = Math.hypot(...point.map((n, i) => n - view.cameraPositionM[i]!))
    if (!selected || distanceM < selected.distanceM) selected = { view, pixel: [Math.floor(projected[0]), Math.floor(projected[1])], distanceM }
  }
  return { selected, count }
}
