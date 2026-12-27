import { simulationLength } from '../estimation/simulation-math'
import { exposureModel } from './exposure'
import { flightCaptureLimit, supportsSurveyRaster } from './capture-limits'
import type { SurveyModel } from './planner'
import { createSurveyPlan, createSurveySortie, routeDistance } from './planner'
import type { MissionPlan } from '../missions/plan'
import type { SensorVector } from '../sensors/types'
import type { SurveyCapture, SurveyPlan, SurveyPose, SurveyRun } from './types'
import type { SurveyCamera } from './camera'
import type { MissionSimulationInstrument, MissionSimulationContext, MissionSimulationObservation } from '../missions/simulation'
import { simulateMission } from '../missions/simulation'
import { validatedSurveyMission } from './mission-budget'
import { rotateBodyToNed } from '../controls/physics'
import { nedToGeodetic } from '../estimation/frames'
import { predictVehicleMeasurementPose } from '../vehicles/measurements'
import { createCalibratedCamera } from '../camera/calibrated'
import { projectSurveyFootprint } from './geometry'
import { exampleSurveyConfig } from './fixtures'
import { createSurveyCamera, surveyTriggerDue } from './camera'
import { surveyDatasetLimits } from './quality'

export const surveyScenarios = ['nominal', 'crosshatch', 'terrain', 'camera-loss', 'wrong-ack', 'imu-loss', 'position-loss', 'rc-override', 'abort'] as const
export type SurveyScenario = typeof surveyScenarios[number]

export interface SurveySimulationOptions {
  config?: unknown
  sortie?: number
  readoutUs?: number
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
export function compileSurveyMission(input: SurveyPlan, model: SurveyModel = 'scaled'): MissionPlan {
  const plan = input.routeModel === 'campaign' && input.sortie && model === 'scaled'
    ? createSurveySortie(input.config, input.sortie.number) : createSurveyPlan(input.config, model)
  if (JSON.stringify(plan) !== JSON.stringify(input)) throw new TypeError('Survey plan differs from validated configuration')
  return validatedSurveyMission(plan, routeDistance(model))
}

/** Owned raw sensor, estimator, mission and quad physics collection. Camera truth never supplies a geotag. */
export function simulateSurvey(options: SurveySimulationOptions = {}, model: SurveyModel = 'scaled'): SurveyRun {
  const scenario = options.scenario ?? 'nominal', seconds = options.seconds ?? 100
  const sensorLossAfterMs = options.sensorLossAfterMs === undefined ? 7000 : options.sensorLossAfterMs
  if (!Number.isSafeInteger(sensorLossAfterMs) || sensorLossAfterMs < 600 || sensorLossAfterMs > 120000 || sensorLossAfterMs % 20 !== 0) throw new RangeError('Invalid survey sensor loss onset (600..120000 ms on a 20 ms epoch)')
  const sortie = options.sortie
  if (sortie !== undefined && (model !== 'scaled' || !Number.isSafeInteger(sortie) || sortie < 1 || sortie > 128))
    throw new RangeError('Invalid campaign sortie')
  if (sortie && (options.config === undefined || scenario === 'terrain' || scenario === 'crosshatch'))
    throw new RangeError('Set campaign terrain and crosshatch in the survey configuration')
  const sessionId = options.sessionId === undefined ? (sortie ? `mapping-sortie-${sortie}` : 'mapping-session-1') : options.sessionId
  if (typeof sessionId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(sessionId)) throw new TypeError('Invalid survey session identity')
  if (!surveyScenarios.includes(scenario) || !Number.isInteger(seconds) || seconds < 8 || seconds > 120) throw new RangeError('Invalid survey scenario or duration (8..120 seconds)')
  const config = options.config === undefined ? exampleSurveyConfig() : structuredClone(options.config)
  if (options.config === undefined && scenario === 'crosshatch') (config as ReturnType<typeof exampleSurveyConfig>).crosshatch = true
  if (options.config === undefined && scenario === 'terrain') (config as ReturnType<typeof exampleSurveyConfig>).terrain.gradient = [0.04, -0.03]
  const plan = sortie === undefined ? createSurveyPlan(config, model) : createSurveySortie(config, sortie)
  const mission = compileSurveyMission(plan, model)
  const { simulationMath } = plan.config
  const ownedMidpoint = options.readoutUs === undefined && !options.cameraFactory
  if (plan.config.calibration.evidence !== 'synthetic' || !supportsSurveyRaster(plan.config.calibration.output, ownedMidpoint))
    throw new RangeError('Owned mapping fixture requires synthetic calibration and a supported raster size')
  if (plan.config.calibration.timing.clockUncertaintyMs > surveyDatasetLimits.clockUncertaintyMs) throw new RangeError('Owned mapping fixture clock uncertainty exceeds 5 ms')
  const { readoutUs } = options
  if (readoutUs !== undefined) {
    if (options.cameraFactory) throw new RangeError('Exposure integration requires the owned survey renderer')
    exposureModel(plan, readoutUs)
  }
  const fault = scenario === 'camera-loss' ? 'loss' : scenario === 'wrong-ack' ? 'wrong-ack' : 'none'
  const camera = options.cameraFactory ? options.cameraFactory(plan, fault) : createSurveyCamera(plan, fault, readoutUs)
  const calibratedCamera = createCalibratedCamera(plan.config.calibration, plan.config.heldOut)
  const captureLimit = flightCaptureLimit(plan.config.calibration.output)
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
        const pose = predictVehicleMeasurementPose(estimate, imu, nowMs, { simulationMath })
        if (!pose || (lastReference && lastReference !== pose.reference)) return fail('capture-pose-unqualified')
        lastReference = pose.reference
        const lane = plan.lanes.find(item => `${item.id}-end` === state.taskId)
        if (!lane || pending) return undefined
        if (!surveyTriggerDue(plan, lastLane === lane.id, lastPosition, pose.positionM, nowMs - lastAt)) return undefined
        if (captures.length >= captureLimit) return fail('capture-capacity')
        const { width, height } = plan.config.calibration.output
        const lever = rotateBodyToNed(pose.quaternionWxyz, plan.config.calibration.extrinsics.translationM)
        const cameraPositionM = pose.positionM.map((n, i) => n + lever[i]!) as SensorVector
        const p = estimate.localPosition!
        const clockSeconds = plan.config.calibration.timing.clockUncertaintyMs / 1000
        const attitudeSigmaRad = 0.003 + plan.config.calibration.uncertainty.rotationSigmaRad + nowMs / 1000000 + 35 * clockSeconds
        const positionSigmaM = Math.sqrt(Math.max(...p.covarianceBlocks.map(block => block.positionM2))) + plan.config.calibration.uncertainty.translationSigmaM + simulationLength(p.velocityMps, simulationMath) * clockSeconds + simulationLength(plan.config.calibration.extrinsics.translationM, simulationMath) * attitudeSigmaRad
        const surveyPose: SurveyPose = { capturedAtMs: nowMs, reference: pose.reference, positionM: pose.positionM, quaternionWxyz: pose.quaternionWxyz, cameraPositionM, geodetic: nedToGeodetic(cameraPositionM, plan.config.origin, simulationMath), positionSigmaM, attitudeSigmaRad, headingAlignment: 'initial-simulation-north', positionCapturedAtMs: pose.positionCapturedAtMs, attitudeCapturedAtMs: pose.attitudeCapturedAtMs, attitudePrediction: 'qualified-gyro-hold' }
        const id = `${sortie ? 'sortie-' + sortie + '-' : ''}photo-${String(++sequence).padStart(4, '0')}`
        pending = { id, filename: `${id}.png`, laneId: lane.id, sessionId, sequence, issuedAtMs: nowMs, capturedAtMs: nowMs, exposureTimeUs: plan.config.exposureTimeUs, timestampReference: 'synthetic-exposure-midpoint', clockDomain: 'fixture-monotonic-ms', clockUncertaintyMs: plan.config.calibration.timing.clockUncertaintyMs, calibrationId: plan.config.calibration.id, pose: surveyPose, width, height, footprintM: projectSurveyFootprint(plan, pose.positionM, pose.quaternionWxyz, calibratedCamera), rtk: { status: 'unavailable', reason: 'Synthetic GNSS has no RTK correction solution' }, ppk: { status: 'unavailable', reason: 'No raw carrier-phase observations or base station' }, gcps: { status: 'unavailable', reason: 'No independently surveyed ground control observations' } }
        if (readoutUs !== undefined) pending.readoutUs = readoutUs
        camera.request({ sessionId: pending.sessionId, sequence, issuedAtMs: nowMs, reference: pose.reference })
        lastAt = nowMs; lastLane = lane.id; lastPosition = [...pose.positionM]
      }
      catch { return fail('capture-render-or-pose-failed') }
      return undefined
    },
  }
  try {
    const run = simulateMission({ simulationMath, plan: mission, seconds, scenario: scenario === 'rc-override' ? 'rc-override' : scenario === 'abort' ? 'abort' : 'nominal', instrument }, routeDistance(model))
    if (pending) reason ??= 'uncertain-pending-capture'
    if ((run.mission.state === 'running' || run.mission.state === 'paused')
      && run.trace.rows.at(-1)?.observation.nowMs === seconds * 1000)
      reason ??= 'simulation-time-limit'
    const status = run.mission.state === 'completed' && !reason ? 'completed' : run.mission.state === 'blocked' ? 'blocked' : run.mission.state === 'aborted' ? 'aborted' : 'incomplete'
    const format = readoutUs === undefined ? { version: 1 as const } : { version: 2 as const, readoutUs }
    return { ...format, evidence: 'owned-mapping-physics-simulation', physicalFlightEnabled: false, collectionOnly: true, reconstructionPerformed: false, plan, mission, trace: run.trace, status, reason: reason ?? run.mission.reason, captures, boardNeutral: run.board.motorsN.every(n => n === 0), path: run.path.map(row => ({ atMs: row.atMs, positionM: row.estimatedPositionM as SensorVector | null, targetM: row.targetM as SensorVector | null, taskId: row.taskId, state: row.state })) }
  }
  finally { camera.close() }
}
