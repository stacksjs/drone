import type { SensorVector } from '../sensors/types'
import { createRigidBody } from '../controls/physics'
import { nedToGeodetic } from '../estimation/frames'
import { createSurveyCamera } from '../mapping/camera'
import { recordedStations } from '../mapping/stations'
import { projectSurveyFootprint } from '../mapping/geometry'
import { syntheticFarmPlan, syntheticSurveyLane } from './arducopter-survey'
import { observeSurveyPass } from './survey-pass'

/** Offline only. The position stream supplies no attitude. Model a level north-aligned camera. */
export function replaySurveyCamera(trace: readonly number[][], fault: 'none' | 'loss' | 'wrong-ack' = 'none', lane = syntheticSurveyLane()) {
  const plan = syntheticFarmPlan().survey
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
  const stations = recordedStations(plan, lane, samples)
  const camera = createSurveyCamera(plan, fault)
  const images = []
  const { calibration, origin } = plan.config
  const { width, height } = calibration.output
  try {
    for (const { frame, issuedAtMs, positionM, stationM, progressM } of stations) {
      const body = createRigidBody({ positionM }).snapshot()
      const command = { sequence: images.length + 1, issuedAtMs, sessionId: plan.config.id + '-' + lane.id, reference: lane.id }
      camera.render(body, issuedAtMs)
      camera.request(command)
      const ack = camera.poll(issuedAtMs + 80)
      if (!ack || ack.sequence !== command.sequence || ack.sessionId !== command.sessionId || ack.reference !== command.reference
        || ack.issuedAtMs !== issuedAtMs || ack.capturedAtMs !== issuedAtMs || ack.acknowledgedAtMs > issuedAtMs + 80
        || ack.rgba.length !== width * height * 4) throw new Error('Missing or invalid simulated exposure')
      const cameraPositionM = positionM.map((n, i) => n + calibration.extrinsics.translationM[i]!) as SensorVector
      images.push({ ...ack, frame, stationM, progressM, positionM, cameraPositionM, geodetic: nedToGeodetic(cameraPositionM, origin),
        quaternionWxyz: body.quaternionWxyz, footprintM: projectSurveyFootprint(plan, positionM, body.quaternionWxyz) })
    }
    return { source: 'synthetic-camera-replay', attitude: 'assumed-level-north', clock: 'pass-observer-elapsed-ms',
      corrections: { rtk: 'unavailable', ppk: 'unavailable', gcps: 'unavailable' }, hardwareValidated: false,
      lane, origin, calibration, exposureTimeUs: plan.config.exposureTimeUs, captureSpacingM: plan.captureSpacingM, images }
  }
  finally { camera.close() }
}
