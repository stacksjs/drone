import type { VehicleControllerContext, VehiclePlantState } from '../../../resources/functions/drone/vehicles/types'
import { createEstimator } from '../../../resources/functions/drone/estimation/estimator'
import { createHelicopterPlant } from '../../../resources/functions/drone/vehicles/helicopter/plant'
import { renderHelicopterMeasurement } from '../../../resources/functions/drone/vehicles/helicopter/sensors'

/** Hovering fixture 5 m up at nominal rotor speed, with fresh rates and a measurement received at nowMs. */
export function helicopterContext(nowMs = 1000, state: VehiclePlantState = createHelicopterPlant({ positionM: [0, 0, -5], rotorSpeedRadS: 150 }).snapshot()): VehicleControllerContext {
  const estimate = createEstimator().snapshot(nowMs)
  estimate.bootId = 1n; estimate.evidence = 'fixture'; estimate.health.tilt = true; estimate.health.localPosition = true
  estimate.attitude = { reference: 'GRAVITY_ALIGNED_RELATIVE_YAW', quaternionWxyz: [1, 0, 0, 0], eulerRad: [0, 0, 0], capturedAtMs: nowMs, covarianceRad2: null, absoluteHeadingObserved: false }
  estimate.localPosition = { frame: 'LOCAL_NED', origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, altitudeDatum: 'WGS84_ELLIPSOID', positionM: [...state.positionM], velocityMps: [...state.velocityMps], covarianceBlocks: [0, 1, 2].map(() => ({ positionM2: 0.001, positionVelocityM2S: 0, velocityM2S2: 0.001 })), capturedAtMs: nowMs, predictedToMs: nowMs }
  const reference = `1:${Object.values(estimate.resets).join(',')}`
  return {
    nowMs, enabled: true, estimate,
    measurement: renderHelicopterMeasurement(state, nowMs - 40, reference, nowMs / 20),
    controlRate: { evidence: 'modeled-qualified-imu', reference, capturedAtMs: nowMs, angularRateRadS: [...state.angularRateRadS] },
    mission: { version: 2, vehicle: 'helicopter', evidence: 'owned-vehicle-mission-simulation', physicalFlightEnabled: false, state: 'running', taskId: 'north', taskKind: 'waypoint', targetM: [20, 0, -5], payload: null, reason: 'fixture', elapsedMs: 0 },
  }
}
