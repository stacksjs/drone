import type { VehicleControllerContext, VehiclePlantState } from '../../../resources/functions/drone/vehicles/types'
import { createEstimator } from '../../../resources/functions/drone/estimation/estimator'
import { createSpacecraftPlant } from '../../../resources/functions/drone/vehicles/spacecraft/plant'
import { renderSpacecraftMeasurement } from '../../../resources/functions/drone/vehicles/spacecraft/sensors'

/** At rest on the floor with a target 3 m north, and a measurement received exactly at nowMs. */
export function spacecraftContext(nowMs = 1000, state: VehiclePlantState = createSpacecraftPlant().snapshot()): VehicleControllerContext {
  const estimate = createEstimator().snapshot(nowMs), yaw = Number(state.details.yawRad)
  estimate.bootId = 1n; estimate.evidence = 'fixture'; estimate.health.tilt = true; estimate.health.localPosition = true
  estimate.attitude = { reference: 'GRAVITY_ALIGNED_RELATIVE_YAW', quaternionWxyz: [...state.quaternionWxyz], eulerRad: [0, 0, yaw], capturedAtMs: nowMs, covarianceRad2: null, absoluteHeadingObserved: false }
  estimate.localPosition = { frame: 'LOCAL_NED', origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, altitudeDatum: 'WGS84_ELLIPSOID', positionM: [...state.positionM], velocityMps: [...state.velocityMps], covarianceBlocks: [0, 1, 2].map(() => ({ positionM2: 0.001, positionVelocityM2S: 0, velocityM2S2: 0.001 })), capturedAtMs: nowMs, predictedToMs: nowMs }
  const reference = `1:${Object.values(estimate.resets).join(',')}`
  return { nowMs, enabled: true, estimate, measurement: renderSpacecraftMeasurement(state, nowMs - 40, reference, nowMs / 20), mission: { version: 2, vehicle: 'spacecraft', evidence: 'owned-vehicle-mission-simulation', physicalFlightEnabled: false, state: 'running', taskId: 'approach', taskKind: 'waypoint', targetM: [3, 0, 0], payload: null, reason: 'fixture', elapsedMs: 0 } }
}
