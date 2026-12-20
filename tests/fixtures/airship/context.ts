import type { VehicleControllerContext, VehiclePlantState } from '../../../resources/functions/drone/vehicles/types'
import { createEstimator } from '../../../resources/functions/drone/estimation/estimator'
import { createAirshipPlant } from '../../../resources/functions/drone/vehicles/airship/plant'
import { renderAirshipMeasurement } from '../../../resources/functions/drone/vehicles/airship/sensors'

/** Airborne fixture at 10 m, with a target ahead, and a measurement received exactly at nowMs. */
export function airshipContext(nowMs = 1000, state: VehiclePlantState = createAirshipPlant({ positionM: [0, 0, -10] }).snapshot()): VehicleControllerContext {
  const estimate = createEstimator().snapshot(nowMs)
  estimate.bootId = 1n; estimate.evidence = 'fixture'; estimate.health.tilt = true; estimate.health.localPosition = true
  estimate.attitude = { reference: 'GRAVITY_ALIGNED_RELATIVE_YAW', quaternionWxyz: [1, 0, 0, 0], eulerRad: [0, 0, 0], capturedAtMs: nowMs, covarianceRad2: null, absoluteHeadingObserved: false }
  estimate.localPosition = { frame: 'LOCAL_NED', origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, altitudeDatum: 'WGS84_ELLIPSOID', positionM: [...state.positionM], velocityMps: [...state.velocityMps], covarianceBlocks: [0, 1, 2].map(() => ({ positionM2: 0.001, positionVelocityM2S: 0, velocityM2S2: 0.001 })), capturedAtMs: nowMs, predictedToMs: nowMs }
  const reference = `1:${Object.values(estimate.resets).join(',')}`
  return { nowMs, enabled: true, estimate, measurement: renderAirshipMeasurement(state, nowMs - 40, reference, nowMs / 20), mission: { version: 2, vehicle: 'airship', evidence: 'owned-vehicle-mission-simulation', physicalFlightEnabled: false, state: 'running', taskId: 'north', taskKind: 'waypoint', targetM: [30, 0, -10], payload: null, reason: 'fixture', elapsedMs: 0 } }
}
