import type { SensorVector } from '../sensors/types'
import { createRigidBody } from '../controls/physics'
import { nedToGeodetic } from '../estimation/frames'
import { createSurveyCamera, surveyTriggerDue } from '../mapping/camera'
import { projectSurveyFootprint } from '../mapping/geometry'
import { syntheticFarmPlan, syntheticSurveyLane } from './arducopter-survey'
import { observeSurveyPass } from './survey-pass'

/** Offline only. The position stream supplies no attitude. Model a level north-aligned camera. */
export function replaySurveyCamera(trace: readonly number[][], fault: 'none' | 'loss' | 'wrong-ack' = 'none', lane = syntheticSurveyLane()) {
  const plan = syntheticFarmPlan().survey
  const dn = lane.toM[0] - lane.fromM[0], de = lane.toM[1] - lane.fromM[1]
  const observer = observeSurveyPass(lane)
  let previousFrame = 0, previousTime = -1
  for (const row of trace) {
    const [frame, elapsedMs, north, east, down] = row as [number, number, number, number, number]
    if (row.length !== 5 || frame <= previousFrame || elapsedMs <= previousTime || elapsedMs > (lane.lengthM === 40 ? 95000 : 65000))
      throw new Error('Invalid recorded frame')
    observer.record(frame, elapsedMs, { north, east, down })
    previousFrame = frame
    previousTime = elapsedMs
  }
  const { trace: samples } = observer.finish()
  const camera = createSurveyCamera(plan, fault)
  const images = []
  let previous: SensorVector | null = null, lastAt = -Infinity
  const { calibration, origin } = plan.config
  const { width, height } = calibration.output
  try {
    for (const [frame, issuedAtMs, north, east, down] of samples) {
      const positionM: SensorVector = [north, east, down]
      if (!surveyTriggerDue(plan, true, previous, positionM, issuedAtMs - lastAt)) continue
      if (previous && ((north - previous[0]) * dn + (east - previous[1]) * de <= 0 || Math.hypot(north - previous[0], east - previous[1]) > plan.captureSpacingM))
        throw new Error('Insufficient forward overlap')
      const body = createRigidBody({ positionM }).snapshot()
      const command = { sequence: images.length + 1, issuedAtMs, sessionId: plan.config.id + '-' + lane.id, reference: lane.id }
      camera.render(body, issuedAtMs)
      camera.request(command)
      const ack = camera.poll(issuedAtMs + 80)
      if (!ack || ack.sequence !== command.sequence || ack.sessionId !== command.sessionId || ack.reference !== command.reference
        || ack.issuedAtMs !== issuedAtMs || ack.capturedAtMs !== issuedAtMs || ack.acknowledgedAtMs > issuedAtMs + 80
        || ack.rgba.length !== width * height * 4) throw new Error('Missing or invalid simulated exposure')
      const cameraPositionM = positionM.map((n, i) => n + calibration.extrinsics.translationM[i]!) as SensorVector
      images.push({ ...ack, frame, positionM, cameraPositionM, geodetic: nedToGeodetic(cameraPositionM, origin),
        quaternionWxyz: body.quaternionWxyz, footprintM: projectSurveyFootprint(plan, positionM, body.quaternionWxyz) })
      previous = positionM
      lastAt = issuedAtMs
    }
    if (!previous || Math.hypot(previous[0] - lane.toM[0], previous[1] - lane.toM[1]) > plan.footprintM.along / 2
      || Math.hypot(images[0]!.positionM[0] - lane.fromM[0], images[0]!.positionM[1] - lane.fromM[1]) > plan.footprintM.along / 2)
      throw new Error('Incomplete lane coverage')
    return { source: 'synthetic-camera-replay', attitude: 'assumed-level-north', clock: 'pass-observer-elapsed-ms',
      corrections: { rtk: 'unavailable', ppk: 'unavailable', gcps: 'unavailable' }, hardwareValidated: false,
      lane, origin, calibration, exposureTimeUs: plan.config.exposureTimeUs, captureSpacingM: plan.captureSpacingM, images }
  }
  finally { camera.close() }
}
