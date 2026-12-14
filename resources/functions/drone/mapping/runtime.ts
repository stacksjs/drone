import type { DistanceModel, MissionPlan, MissionTask } from '../missions/plan'
import type { SensorVector } from '../sensors/types'
import type { SurveyCapture, SurveyPlan, SurveyPose, SurveyRun } from './types'
import type { SurveyCamera } from './camera'
import type { MissionSimulationInstrument, MissionSimulationContext, MissionSimulationObservation } from '../missions/simulation'
import { simulateMission } from '../missions/simulation'
import { missionDistance, validateMission } from '../missions/plan'
import { rotateBodyToNed } from '../controls/physics'
import { nedToGeodetic } from '../estimation/frames'
import { predictVehicleMeasurementPose } from '../vehicles/measurements'
import { createSurveyPlan } from './planner'
import { projectSurveyFootprint } from './geometry'
import { exampleSurveyConfig } from './fixtures'
import { createSurveyCamera } from './camera'
import { surveyDatasetLimits } from './quality'

export const surveyScenarios = ['nominal', 'crosshatch', 'terrain', 'camera-loss', 'wrong-ack', 'imu-loss', 'position-loss', 'rc-override', 'abort'] as const
export type SurveyScenario = typeof surveyScenarios[number]

export interface SurveySimulationOptions {
  config?: unknown
  scenario?: SurveyScenario
  seconds?: number
  /** Actual raw IMU/position dropout onset on a 20 ms epoch; defaults preserve the original fixture. */
  sensorLossAfterMs?: number
  /** Bound to the actual shutter request and every correlated ACK. */
  sessionId?: string
  cameraFactory?: (plan: SurveyPlan, fault: 'none' | 'loss' | 'wrong-ack') => SurveyCamera
  observation?(nowMs: number): MissionSimulationObservation
  /** Synchronous policy before collection admission with isolated current-epoch snapshots. */
  observe?(context: MissionSimulationContext): 'abort' | undefined
  /** Synchronous confirmed-capture notification during the loop, never from a finished trace. */
  onCapture?(capture: SurveyCapture, context: MissionSimulationContext): void
}

function synchronousHook<T>(value: T): T {
  if (value instanceof Promise) {
    Promise.prototype.then.call(value, () => {}, () => {})
    throw new TypeError('Survey simulation hooks must be synchronous')
  }
  return value
}

/** Compile only what the existing owned quad mission can execute within its retained bounds. */
export function compileSurveyMission(input: SurveyPlan, model: DistanceModel = 'scaled'): MissionPlan {
  const plan = createSurveyPlan(input.config, model), config = plan.config
  if (JSON.stringify(plan) !== JSON.stringify(input)) throw new TypeError('Survey plan differs from validated configuration')
  const first = plan.lanes[0]!.fromM
  const timeout = (a: SensorVector, b: SensorVector) => Math.max(2500, Math.ceil((missionDistance(a.map((n, i) => n - b[i]!), model) / config.speedMps + 2) * 1000))
  const tasks: MissionTask[] = [{ id: 'takeoff', kind: 'takeoff', positionM: [0, 0, first[2]], timeoutMs: timeout([0, 0, 0], [0, 0, first[2]]), next: `${plan.lanes[0]!.id}-start` }]
  let previous: SensorVector = [0, 0, first[2]]
  for (const [index, lane] of plan.lanes.entries()) {
    tasks.push({ id: `${lane.id}-start`, kind: 'waypoint', positionM: lane.fromM, timeoutMs: timeout(previous, lane.fromM), next: `${lane.id}-end` })
    tasks.push({ id: `${lane.id}-end`, kind: 'waypoint', positionM: lane.toM, timeoutMs: timeout(lane.fromM, lane.toM), next: index + 1 < plan.lanes.length ? `${plan.lanes[index + 1]!.id}-start` : 'return' })
    previous = lane.toM
  }
  const rallyM: SensorVector = [0, 0, first[2]]
  tasks.push({ id: 'return', kind: 'return', timeoutMs: timeout(previous, rallyM), next: 'land' }, { id: 'land', kind: 'land', positionM: [0, 0, 0], timeoutMs: timeout(rallyM, [0, 0, 0]) })
  return validateMission({ version: 1, id: config.id, frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'FLAT_ORIGIN_PLANE', origin: config.origin, fence: { radiusM: 12, minDownM: -5 }, rallyM, power: config.power, speedMps: config.speedMps, start: 'takeoff', tasks }).plan
}

/** Owned raw sensor, estimator, mission and quad physics collection. Camera truth never supplies a geotag. */
export function simulateSurvey(options: SurveySimulationOptions = {}, model: DistanceModel = 'scaled'): SurveyRun {
  const scenario = options.scenario ?? 'nominal', seconds = options.seconds ?? 100
  const sensorLossAfterMs = options.sensorLossAfterMs === undefined ? 7000 : options.sensorLossAfterMs
  if (!Number.isSafeInteger(sensorLossAfterMs) || sensorLossAfterMs < 600 || sensorLossAfterMs > 120000 || sensorLossAfterMs % 20 !== 0) throw new RangeError('Invalid survey sensor loss onset (600..120000 ms on a 20 ms epoch)')
  const sessionId = options.sessionId === undefined ? 'mapping-session-1' : options.sessionId
  if (typeof sessionId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(sessionId)) throw new TypeError('Invalid survey session identity')
  if (!surveyScenarios.includes(scenario) || !Number.isInteger(seconds) || seconds < 8 || seconds > 120) throw new RangeError('Invalid survey scenario or duration (8..120 seconds)')
  const config = options.config === undefined ? exampleSurveyConfig() : structuredClone(options.config)
  if (options.config === undefined && scenario === 'crosshatch') (config as ReturnType<typeof exampleSurveyConfig>).crosshatch = true
  if (options.config === undefined && scenario === 'terrain') (config as ReturnType<typeof exampleSurveyConfig>).terrain.gradient = [0.04, -0.03]
  const plan = createSurveyPlan(config, model), mission = compileSurveyMission(plan, model)
  if (plan.config.calibration.evidence !== 'synthetic' || plan.config.calibration.output.width * plan.config.calibration.output.height > 65536) throw new RangeError('Owned mapping fixture requires synthetic calibration and at most 65536 pixels')
  if (plan.config.calibration.timing.clockUncertaintyMs > surveyDatasetLimits.clockUncertaintyMs) throw new RangeError('Owned mapping fixture clock uncertainty exceeds 5 ms')
  const camera = (options.cameraFactory ?? createSurveyCamera)(plan, scenario === 'camera-loss' ? 'loss' : scenario === 'wrong-ack' ? 'wrong-ack' : 'none')
  const captures: SurveyCapture[] = []
  let pending: Omit<SurveyCapture, 'rgba' | 'acknowledgedAtMs'> | null = null
  let reason: string | null = null, sequence = 0, lastAt = -Infinity
  let lastLane = '', lastPosition: SensorVector | null = null, lastReference: string | null = null
  const fail = (message: string): 'abort' => { reason ??= message; pending = null; camera.close(); return 'abort' }
  const instrument: MissionSimulationInstrument = {
    observation: options.observation,
    dropSensors(nowMs) { return { imu: scenario === 'imu-loss' && nowMs >= sensorLossAfterMs && nowMs < sensorLossAfterMs + 2000, position: scenario === 'position-loss' && nowMs >= sensorLossAfterMs && nowMs < sensorLossAfterMs + 2000 } },
    render: camera.render,
    observe(context) {
      const { nowMs, estimate, sensors, mission: state, authority } = context
      if (reason) return 'abort'
      try {
        const action = synchronousHook(options.observe?.(structuredClone(context)))
        if (action !== undefined) return fail(action === 'abort' ? 'collection-policy-abort' : 'collection-policy-invalid')
      }
      catch { return fail('collection-policy-failed') }
      if (state.state !== 'running') return undefined
      if (authority !== 'autonomous') { reason = 'collection-authority-lost'; camera.close(); return undefined }
      try {
        if (pending) {
          const ack = camera.poll(nowMs)
          if (ack) {
            if (ack.sessionId !== pending.sessionId || ack.sequence !== pending.sequence || ack.reference !== pending.pose.reference || ack.issuedAtMs !== pending.issuedAtMs || ack.capturedAtMs !== pending.capturedAtMs || ack.acknowledgedAtMs > pending.issuedAtMs + 80 || ack.rgba.length !== pending.width * pending.height * 4) return fail('camera-ack-scope-or-timing')
            const confirmed = { ...pending, rgba: new Uint8Array(ack.rgba), acknowledgedAtMs: ack.acknowledgedAtMs }
            captures.push(confirmed); pending = null
            try {
              if (synchronousHook(options.onCapture?.(structuredClone(confirmed), structuredClone(context))) !== undefined) return fail('capture-observer-invalid')
            }
            catch { return fail('capture-observer-failed') }
          }
          else if (nowMs >= pending.issuedAtMs + 80) return fail('camera-ack-deadline')
        }
        const imu = sensors.sensors.find(sensor => sensor.kind === 'imu')?.observation
        const pose = predictVehicleMeasurementPose(estimate, imu, nowMs)
        if (!pose || (lastReference && lastReference !== pose.reference)) return fail('capture-pose-unqualified')
        lastReference = pose.reference
        const lane = plan.lanes.find(item => `${item.id}-end` === state.taskId)
        if (!lane || pending) return undefined
        const distance = lastPosition ? Math.hypot(...pose.positionM.map((n, i) => n - lastPosition![i]!)) : Infinity
        const interval = nowMs - lastAt
        if (lastLane === lane.id && distance < plan.captureSpacingM * 0.8) return undefined
        if (interval < plan.config.minTriggerIntervalMs) return undefined
        if (captures.length >= 256) return fail('capture-capacity')
        const { width, height } = plan.config.calibration.output
        const lever = rotateBodyToNed(pose.quaternionWxyz, plan.config.calibration.extrinsics.translationM)
        const cameraPositionM = pose.positionM.map((n, i) => n + lever[i]!) as SensorVector
        const p = estimate.localPosition!
        const clockSeconds = plan.config.calibration.timing.clockUncertaintyMs / 1000
        const attitudeSigmaRad = 0.003 + nowMs / 1000000 + 35 * clockSeconds
        const positionSigmaM = Math.sqrt(Math.max(...p.covarianceBlocks.map(block => block.positionM2))) + plan.config.calibration.uncertainty.translationSigmaM + Math.hypot(...p.velocityMps) * clockSeconds + Math.hypot(...plan.config.calibration.extrinsics.translationM) * attitudeSigmaRad
        const surveyPose: SurveyPose = { capturedAtMs: nowMs, reference: pose.reference, positionM: pose.positionM, quaternionWxyz: pose.quaternionWxyz, cameraPositionM, geodetic: nedToGeodetic(cameraPositionM, plan.config.origin), positionSigmaM, attitudeSigmaRad, headingAlignment: 'initial-simulation-north', positionCapturedAtMs: pose.positionCapturedAtMs, attitudeCapturedAtMs: pose.attitudeCapturedAtMs, attitudePrediction: 'qualified-gyro-hold' }
        const id = `photo-${String(++sequence).padStart(4, '0')}`
        pending = { id, filename: `${id}.png`, laneId: lane.id, sessionId, sequence, issuedAtMs: nowMs, capturedAtMs: nowMs, exposureTimeUs: plan.config.exposureTimeUs, timestampReference: 'synthetic-exposure-midpoint', clockDomain: 'fixture-monotonic-ms', clockUncertaintyMs: plan.config.calibration.timing.clockUncertaintyMs, calibrationId: plan.config.calibration.id, pose: surveyPose, width, height, footprintM: projectSurveyFootprint(plan, pose.positionM, pose.quaternionWxyz), rtk: { status: 'unavailable', reason: 'Synthetic GNSS has no RTK correction solution' }, ppk: { status: 'unavailable', reason: 'No raw carrier-phase observations or base station' }, gcps: { status: 'unavailable', reason: 'No independently surveyed ground control observations' } }
        camera.request({ sessionId: pending.sessionId, sequence, issuedAtMs: nowMs, reference: pose.reference })
        lastAt = nowMs; lastLane = lane.id; lastPosition = [...pose.positionM]
      }
      catch { return fail('capture-render-or-pose-failed') }
      return undefined
    },
  }
  try {
    const run = simulateMission({ plan: mission, seconds, scenario: scenario === 'rc-override' ? 'rc-override' : scenario === 'abort' ? 'abort' : 'nominal', instrument }, model)
    if (pending) reason ??= 'uncertain-pending-capture'
    const status = run.mission.state === 'completed' && !reason ? 'completed' : run.mission.state === 'blocked' ? 'blocked' : run.mission.state === 'aborted' ? 'aborted' : 'incomplete'
    return { version: 1, evidence: 'owned-mapping-physics-simulation', physicalFlightEnabled: false, collectionOnly: true, reconstructionPerformed: false, plan, mission, trace: run.trace, status, reason: reason ?? run.mission.reason, captures, boardNeutral: run.board.motorsN.every(n => n === 0), path: run.path.map(row => ({ atMs: row.atMs, positionM: row.estimatedPositionM as SensorVector | null, targetM: row.targetM as SensorVector | null, taskId: row.taskId, state: row.state })) }
  }
  finally { camera.close() }
}
