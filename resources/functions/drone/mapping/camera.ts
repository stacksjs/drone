import { exposureModel, exposurePose, exposureSamples } from './exposure'
import { supportsSurveyRaster, surveyTriggerFraction } from './capture-limits'
import type { RigidBodyState } from '../controls/physics'
import type { SensorVector } from '../sensors/types'
import type { SurveyPlan } from './types'
import { rotateBodyToNed, rotateBodyToNedInto } from '../controls/physics'
import { createModeledShutter } from '../payloads/modeled-shutter'
import { createCalibratedCamera } from '../camera/calibrated'
import { intersectSurveyRayInto } from './geometry'

function writeSurveyWorldColour(north: number, east: number, out: Uint8Array, offset: number): void {
  if (!Number.isFinite(north) || !Number.isFinite(east)) throw new RangeError('Invalid synthetic world coordinate')
  if (Math.hypot(north, east) < 0.16) { out[offset] = 240; out[offset + 1] = 40; out[offset + 2] = 30; return }
  if (Math.hypot(north - 0.5, east + 0.5) < 0.13) { out[offset] = 30; out[offset + 1] = 80; out[offset + 2] = 240; return }
  const checker = (Math.floor(north * 5) + Math.floor(east * 5)) % 2 === 0
  out[offset] = checker ? 90 : 140
  out[offset + 1] = Math.round(115 + 35 * Math.sin(north * 11 + east * 7))
  out[offset + 2] = checker ? 50 : 85
}

/** An independently declared ground scene. Colours and marks are in fixed LOCAL_NED metres. */
export function surveyWorldColour(north: number, east: number): [number, number, number] {
  if (!Number.isFinite(north) || !Number.isFinite(east)) throw new RangeError('Invalid synthetic world coordinate')
  if (Math.hypot(north, east) < 0.16) return [240, 40, 30]
  if (Math.hypot(north - 0.5, east + 0.5) < 0.13) return [30, 80, 240]
  const checker = (Math.floor(north * 5) + Math.floor(east * 5)) % 2 === 0
  return [checker ? 90 : 140, Math.round(115 + 35 * Math.sin(north * 11 + east * 7)), checker ? 50 : 85]
}

/** Model truth enters pixels here; capture metadata is supplied separately by the owned estimator. */
export function renderSurveyImage(plan: SurveyPlan, body: RigidBodyState, readoutUs?: number): Uint8Array {
  const camera = createCalibratedCamera(plan.config.calibration, plan.config.heldOut)
  const { width, height } = plan.config.calibration.output
  if (!supportsSurveyRaster({ width, height }, readoutUs === undefined)) throw new RangeError('Unsupported synthetic survey raster')
  if (readoutUs !== undefined) {
    const model = exposureModel(plan, readoutUs)
    const rgba = new Uint8Array(width * height * 4)
    const rotated: SensorVector = [0, 0, 0]
    const hit: SensorVector = [0, 0, 0]
    const sampleRgb = new Uint8Array(3)
    for (let y = 0; y < height; y++) {
      const rowUs = (y / (height - 1) - .5) * model.readoutUs
      const poses = Array.from({ length: exposureSamples }, (_, i) => {
        const offsetUs = ((i + .5) / exposureSamples - .5) * model.exposureTimeUs
        return exposurePose(body, camera.originBodyM, (rowUs + offsetUs) / 1e6)
      })
      for (let x = 0; x < width; x++) {
        const ray = camera.bodyRay([x + .5, y + .5])
        let red = 0, green = 0, blue = 0
        for (const pose of poses) {
          rotateBodyToNedInto(pose.attitude, ray[0], ray[1], ray[2], rotated)
          intersectSurveyRayInto(plan.config, pose.origin[0], pose.origin[1], pose.origin[2], rotated[0], rotated[1], rotated[2], hit)
          writeSurveyWorldColour(hit[0], hit[1], sampleRgb, 0)
          red += sampleRgb[0]!; green += sampleRgb[1]!; blue += sampleRgb[2]!
        }
        const offset = (y * width + x) * 4
        rgba[offset] = Math.round(red / exposureSamples)
        rgba[offset + 1] = Math.round(green / exposureSamples)
        rgba[offset + 2] = Math.round(blue / exposureSamples)
        rgba[offset + 3] = 255
      }
    }
    return rgba
  }
  return renderMidpoint(plan, body, camera)
}

type Camera = ReturnType<typeof createCalibratedCamera>

function renderMidpoint(plan: SurveyPlan, body: RigidBodyState, camera: Camera, rays?: Float64Array) {
  const { width, height } = plan.config.calibration.output
  const lever = rotateBodyToNed(body.quaternionWxyz, camera.originBodyM)
  const ox = body.positionM[0] + lever[0], oy = body.positionM[1] + lever[1], oz = body.positionM[2] + lever[2]
  const rgba = new Uint8Array(width * height * 4)
  const rotated: SensorVector = [0, 0, 0]
  const hit: SensorVector = [0, 0, 0]
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let dx: number, dy: number, dz: number
    if (rays) {
      const index = (y * width + x) * 3
      dx = rays[index]!; dy = rays[index + 1]!; dz = rays[index + 2]!
    }
    else {
      const direction = camera.bodyRay([x + 0.5, y + 0.5])
      dx = direction[0]; dy = direction[1]; dz = direction[2]
    }
    rotateBodyToNedInto(body.quaternionWxyz, dx, dy, dz, rotated)
    intersectSurveyRayInto(plan.config, ox, oy, oz, rotated[0], rotated[1], rotated[2], hit)
    const offset = (y * width + x) * 4
    writeSurveyWorldColour(hit[0], hit[1], rgba, offset)
    rgba[offset + 3] = 255
  }
  return rgba
}

export interface SurveyShutterCommand { sessionId: string, sequence: number, issuedAtMs: number, reference: string }
export interface SurveyShutterAck extends SurveyShutterCommand { capturedAtMs: number, acknowledgedAtMs: number, rgba: Uint8Array }
export interface SurveyCamera {
  render: (state: RigidBodyState, nowMs: number) => void
  request: (command: SurveyShutterCommand) => void
  poll: (nowMs: number) => SurveyShutterAck | null
  close: () => void
}
/** Mapping adapter preserves the visible-only shutter interface. */
export function createSurveyCamera(plan: SurveyPlan, fault: 'none' | 'loss' | 'wrong-ack' = 'none', readoutUs?: number): SurveyCamera {
  const { width, height } = plan.config.calibration.output
  if (!supportsSurveyRaster({ width, height }, readoutUs === undefined)) throw new RangeError('Unsupported synthetic survey raster')
  let render = (body: RigidBodyState) => renderSurveyImage(plan, body, readoutUs)
  if (readoutUs === undefined) {
    // Only the calibrated body rays are invariant. Reproject every pixel at
    // each exposure using the current attitude, lever arm and terrain.
    const calibrated = createCalibratedCamera(plan.config.calibration, plan.config.heldOut)
    const rays = new Float64Array(width * height * 3)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
      rays.set(calibrated.bodyRay([x + 0.5, y + 0.5]), (y * width + x) * 3)
    render = body => renderMidpoint(plan, body, calibrated, rays)
  }
  const camera = createModeledShutter(render, image => {
    if (!(image instanceof Uint8Array) || image.length !== width * height * 4) throw new RangeError('Invalid survey raster')
    return new Uint8Array(image)
  }, { fault })
  return {
    render: camera.render,
    request: camera.request,
    poll(nowMs: number): SurveyShutterAck | null {
      const ack = camera.poll(nowMs)
      if (!ack) return null
      const { image, ...scope } = ack
      return { ...scope, rgba: image }
    },
    close: camera.close,
  }
}

/** One spacing and shutter-rate policy for the owned mission and recorded flight replay. */
export function surveyTriggerDue(plan: SurveyPlan, sameLane: boolean, previous: SensorVector | null, position: SensorVector, intervalMs: number) {
  if (intervalMs < plan.config.minTriggerIntervalMs) return false
  return !sameLane || !previous || Math.hypot(...position.map((n, i) => n - previous[i]!)) >= plan.captureSpacingM * surveyTriggerFraction
}
