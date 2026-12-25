import type { PhysicsSensorErrors } from '../controls/sensors'
import type { EstimatorSnapshot } from '../estimation/estimator'
import type { GeodeticOrigin, Quaternion } from '../estimation/frames'
import type { SensorVector } from '../sensors/types'
import type { MissionAction, MissionObservation, MissionState } from '../missions/engine'

export const vehicleKinds = ['quadcopter', 'fixed-wing', 'vtol', 'ground', 'surface', 'subsea', 'airship', 'helicopter', 'spacecraft'] as const
export type VehicleKind = typeof vehicleKinds[number]
export interface VehicleActuator { name: string, unit: 'normalized' | 'newton' | 'radian' | 'metres-per-second', min: number, max: number, neutral: number }
export interface VehiclePlantState {
  positionM: SensorVector
  velocityMps: SensorVector
  accelerationMps2: SensorVector
  quaternionWxyz: Quaternion
  angularRateRadS: SensorVector
  onSurface: boolean
  details: Record<string, number | boolean>
}
export interface VehicleEnvironment { windMps: SensorVector, currentMps: SensorVector }
export interface VehiclePlant { snapshot(): VehiclePlantState, step(actuators: number[], dtS: number, environment: VehicleEnvironment): VehiclePlantState }
/** Rendered, timestamped sensor data. Controllers never receive VehiclePlantState. */
export interface VehicleMeasurement {
  version: 1
  evidence: 'modeled-vehicle-sensors'
  vehicle: VehicleKind
  sequence: number
  reference: string
  capturedAtMs: number
  receivedAtMs: number
  values: Record<string, number | boolean | string | number[]>
}
export interface VehicleBatteryModel { evidence: 'modeled-vehicle-battery-v1', capacityWh: number, maximumSourceW: number }
export interface VehicleBatteryObservation {
  evidence: 'modeled-vehicle-battery-v1'
  observedAtMs: number
  capturedAtMs: number
  sequence: number
  reference: string
  energyUsedWh: number
  remainingWhLowerBound: number
  remainingPercentLowerBound: number
  sourcePowerW: number
  loadPowerW: number
  currentA: number
  terminalV: number
  cutoff: boolean
}
export type VehiclePayloadOperation = 'camera-still' | 'material-drop' | 'material-receive' | 'water-sample' | 'mower-enable' | 'mower-disable' | 'inspection-capture'
export interface VehiclePayloadCommand { eventId: string, taskId: string, operation: VehiclePayloadOperation, containerId: string | null, issuedAtMs: number, expiresAtMs: number, positionM: SensorVector, reference: string }
export interface VehiclePayloadAck { eventId: string, taskId: string, operation: VehiclePayloadOperation, containerId: string | null, capturedAtMs: number, reference: string, positionM: SensorVector, outcome: 'confirmed' | 'rejected' | 'uncertain', metadata?: Record<string, number | string | boolean> }
export interface VehiclePayloadPort { observe?(context: VehicleControllerContext): void, request(command: VehiclePayloadCommand): void, poll(nowMs: number): VehiclePayloadAck | null, close(): void }
export type VehicleVtolMode = 'hover' | 'cruise'
export interface VehicleVtolBackCapturePrediction {
  role: 'probe' | 'candidate' | 'uncertainty'
  waitMs: number
  windMps: SensorVector
  status: 'confirmed' | 'blocked' | 'expired'
  reason: string
  rotaryAtMs: number | null
  rotaryPositionM: SensorVector | null
  confirmedAtMs: number | null
  requiredWh: number | null
}
export interface VehicleVtolBackCaptureForecast {
  evidence: 'modeled-vtol-back-capture-forecast-v1'
  physicalFlightEnabled: false
  model: VehicleVtolBackCaptureModel
  eventId: string
  reference: string
  observedAtMs: number
  sourceCapturedAtMs: number | null
  monitor?: { observedAtMs: number, sourceCapturedAtMs: number | null, windMps: SensorVector | null, windSampleRadiusMps: number | null, battery?: VehicleBatteryObservation | null, requiredWh?: number }
  anchorM: SensorVector
  status: 'predicted' | 'limit' | 'uncertain'
  reason: string
  windMps: SensorVector | null
  windSampleRadiusMps: number | null
  remainingWhLowerBound: number | null
  waitMs: number | null
  brakeAtMs: number | null
  predictions: VehicleVtolBackCapturePrediction[]
}
export interface VehicleVtolBackCaptureModel { version: 'model-scenarios-v2', maximumBrakingPitchRad: number, landingFlare: 'critical-damped', attitudeSampleRad: number, airQuantizationMps: number, maximumAirspeedMps: number, maximumWindMps: number, deadlineMarginMs: number, maximumPredictions: number, maximumWaitMs: number }
export interface VehicleVtolBackCapturePolicy { method: 'bounded-approach-v1', remainingMissionMs: number, power: VehicleMissionPlan['power'], fence: VehicleMissionPlan['fence'] }
export interface VehicleVtolTransitionCommand { eventId: string, taskId: string, mode: VehicleVtolMode, headingRad: number, issuedAtMs: number, expiresAtMs: number, positionM: SensorVector, reference: string, supersedesEventId?: string, planning?: VehicleVtolBackCapturePolicy }
export interface VehicleVtolTransitionObservation { evidence: 'modeled-vtol-controller-observation', eventId: string, taskId: string, mode: VehicleVtolMode, reference: string, capturedAtMs: number, measurementCapturedAtMs: number, phase: 'hover' | 'front-transition' | 'cruise' | 'back-transition', outcome: 'progress' | 'confirmed' | 'aborted', reason: string }
export type VehicleMissionTask =
  | { id: string, kind: 'start', next: string }
  | { id: string, kind: 'vtol-mode', mode: VehicleVtolMode, headingRad: number, timeoutMs: number, next: string, onFailure?: string, anchorM?: SensorVector, approach?: 'bounded-approach-v1' }
  | { id: string, kind: 'waypoint', positionM: SensorVector, acceptanceM: number, maxArrivalSpeedMps: number, settleMs: number, timeoutMs: number, next?: string, onFailure?: string }
  | { id: string, kind: 'takeoff' | 'land' | 'stop', positionM: SensorVector, acceptanceM: number, maxArrivalSpeedMps: number, settleMs: number, timeoutMs: number, next?: string }
  | { id: string, kind: 'return', acceptanceM: number, maxArrivalSpeedMps: number, settleMs: number, timeoutMs: number, next: string }
  | { id: string, kind: 'loiter', positionM: SensorVector, acceptanceM: number, maxArrivalSpeedMps: number, settleMs: number, timeoutMs: number, next: string }
  | { id: string, kind: 'payload', operation: Exclude<VehiclePayloadOperation, 'material-receive'>, containerId: string | null, timeoutMs: number, next: string, onFailure?: string }
  | { id: string, kind: 'payload', operation: 'material-receive', containerId: string, positionM: SensorVector, timeoutMs: number, next: string, onFailure?: string }
  | { id: string, kind: 'branch', batteryAtLeast: number, then: string, otherwise: string }
  | { id: string, kind: 'abort' }
/** Explicit v2 profile; v1 quadcopter plans and traces retain their original contract. */
export interface VehicleMissionPlan {
  version: 2
  vehicle: VehicleKind
  id: string
  frame: 'LOCAL_NED'
  altitude: 'ORIGIN_RELATIVE_DOWN'
  terrain: 'DECLARED_MODEL_SURFACE'
  origin: GeodeticOrigin
  fence: { radiusM: number, minDownM: number, maxDownM: number }
  rallyM: SensorVector
  power: { availableWh: number, maxW: number, reservePercent: number }
  start: string
  tasks: VehicleMissionTask[]
}
export interface VehicleMissionObservation extends Omit<MissionObservation, 'positionM' | 'velocityMps'> { positionM: SensorVector | null, velocityMps: SensorVector | null, payloadAck: VehiclePayloadAck | null, transition?: VehicleVtolTransitionObservation | null }
export interface VehicleMissionSnapshot {
  version: 2
  vehicle: VehicleKind
  evidence: 'owned-vehicle-mission-simulation'
  physicalFlightEnabled: false
  state: MissionState
  taskId: string
  taskKind: VehicleMissionTask['kind']
  targetM: SensorVector | null
  payload: VehiclePayloadCommand | null
  /** Present only for plans with explicit VTOL mode tasks; legacy recording shapes stay unchanged. */
  transition?: VehicleVtolTransitionCommand | null
  /** Present after entering an explicitly planned hover/landing route. The event is null when no request was pending. */
  recovery?: { failedEventId: string | null, failedTaskId: string, hoverTaskId: string, triggeredAtMs: number, cause: 'timeout' | 'controller-aborted' | 'operator-abort' | 'operator-pause' | 'operator-recover', abortRequestedAtMs?: number }
  /** A declared one-way payload failure route. Landing it does not confirm delivery. */
  payloadFailure?: { eventId: string, taskId: string, operation: VehiclePayloadOperation, containerId: string | null, reason: 'timeout' | 'rejected' | 'uncertain' | 'scope-mismatch', triggeredAtMs: number, approachTaskId: string, landingTaskId: string, abortRequestedAtMs?: number }
  /** A quadcopter waypoint that failed or was aborted, and the declared landing it left for. */
  diversion?: { failedTaskId: string, cause: 'timeout' | 'abort', triggeredAtMs: number, approachTaskId: string, landingTaskId: string, abortRequestedAtMs?: number }
  /** The last accepted change to the work still ahead, and the task it interrupted. */
  revision?: { count: number, acceptedAtMs: number, interruptedTaskId: string }
  reason: string
  elapsedMs: number
}
export type VehicleMissionAction = MissionAction | 'replan'
export interface VehicleControlOutput {
  kind: 'simulated-vehicle-control'
  backCapture?: VehicleVtolBackCaptureForecast
  /** One capture-bound response, consumed by the next mission evaluation for explicit mode plans. */
  transition?: VehicleVtolTransitionObservation | null
  vehicle: VehicleKind
  atMs: number
  actuators: number[]
  inhibited: boolean
  reason: string
  physicalFlightEnabled: false
  boardOutputsInhibited: true
}
export interface VehicleMeasurementPose {
  capturedAtMs: number
  reference: string
  positionM: SensorVector
  /** Same LOCAL_NED navigation capture and epochs as positionM; absent in legacy pose-only records. */
  velocityMps?: SensorVector
  covarianceBlocks?: NonNullable<EstimatorSnapshot['localPosition']>['covarianceBlocks']
  quaternionWxyz: Quaternion
  positionCapturedAtMs: number
  positionPredictedToMs: number
  attitudeCapturedAtMs: number
  attitudePredictedToMs: number
  gyroCapturedAtMs: number
  attitudePrediction: 'qualified-gyro-hold'
}
/** Current calibrated gyro from the same qualified raw IMU capture as estimator attitude. */
export interface VehicleControlRate { evidence: 'modeled-qualified-imu', reference: string, capturedAtMs: number, angularRateRadS: SensorVector }
export interface VehicleControllerContext { nowMs: number, enabled: boolean, estimate: EstimatorSnapshot, measurement: VehicleMeasurement | null, measurementPose?: VehicleMeasurementPose | null, controlRate?: VehicleControlRate | null, mission: VehicleMissionSnapshot, targetYawRad?: number }
export interface VehicleController { step(context: VehicleControllerContext): VehicleControlOutput }
export interface VehicleFaults {
  windMps?: SensorVector
  currentMps?: SensorVector
  dropImu?: boolean
  dropPosition?: boolean
  dropVehicleSensor?: boolean
  hostLost?: boolean
  rcOverride?: boolean
  kill?: boolean
  linkLost?: boolean
}
/** One execution owns its plant, controller, payload and measurement sequence. */
export interface VehicleNavigation { update(base: EstimatorSnapshot, measurement: VehicleMeasurement | null, nowMs: number): EstimatorSnapshot }
export interface VehicleSession {
  /** Declared simulated task heading in the same local frame as the position target. */
  targetHeadingRad?(taskId: string): number
  /** Optional received link evidence on the runtime's monotonic clock, without receipt-time restamping. */
  linkObservation?(nowMs: number): { capturedAtMs: number, connected: boolean }
  /**
   * Optional onboard mission policy, asked once per 20 ms step with the estimate and the mission before that step.
   * It may hold, continue or abort its own mission, or replace the work ahead of a held one. A scheduled
   * operator action at the same step wins.
   */
  missionAction?(context: VehicleControllerContext): 'pause' | 'resume' | 'abort' | { replan: VehicleMissionPlan } | undefined
  createNavigation?(): VehicleNavigation
  createPlant(): VehiclePlant
  createController(): VehicleController
  createPayload?(): VehiclePayloadPort
  /** Quantize model truth into declared measurements. Called every 20 ms with capture-time reference. */
  renderMeasurement(state: VehiclePlantState, atMs: number, reference: string): VehicleMeasurement
  /** Independent simulator probes only. Never a controller measurement or host estimate. */
  observeIndependent?(state: VehiclePlantState, atMs: number, actuators: number[], hostAvailable: boolean): void
}
export interface VehicleProfile {
  scenario: string
  vehicle: VehicleKind
  name: string
  evidence: 'modeled-vehicle-profile'
  physicalFlightEnabled: false
  actuators: VehicleActuator[]
  authorityFence: { radiusM: number, minDownM: number, maxDownM: number }
  mission: VehicleMissionPlan
  /** Optional captured source envelope. Legacy profiles retain declared-ceiling energy accounting. */
  batteryModel?: VehicleBatteryModel
  /** Declared synthetic IMU/GNSS errors. The estimator receives them and is told their accuracy. */
  sensorErrors?: PhysicsSensorErrors
  /** Learn tilt and gyro bias in flight from GNSS acceleration. Default: only at standstill before departure. */
  gravityCorrection?: 'initialization-only' | 'gnss-acceleration'
  /** Explicit modeled-only IMU-aided prediction, with an assumed initial north heading. */
  positionPrediction?: 'fixture-imu'
  scenarios: readonly string[]
  /** Allocate independent mutable state for each execution. Never reuse a session for another run. */
  createSession(): VehicleSession
  /** Declared fault fixture. Tail probes may preserve an active fault but must not invent a new host event. */
  faults(scenario: string, atMs: number, phase?: 'host' | 'independent-tail'): VehicleFaults
}
