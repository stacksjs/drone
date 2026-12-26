import type { EstimatorSnapshot } from '../estimation/estimator'
import type { ImuMeasurement, SensorVector } from '../sensors/types'
import type { VehicleBatteryObservation, VehicleControlOutput, VehicleControllerContext, VehicleMeasurement, VehicleMeasurementPose, VehicleMissionAction, VehiclePlantState, VehicleProfile, VehicleVtolBackCaptureForecast, VehicleVtolTransitionObservation } from './types'
import { createPhysicsSensorFeed } from '../controls/sensors'
import { createEstimator } from '../estimation/estimator'
import { fixtureInertialModel } from '../estimation/fixture-inertial'
import { observeMission } from '../missions/engine'
import { createVehicleMissionEngine, validateVehicleMission } from '../missions/vehicle'
import { createVehicleAuthoritySupervisor, createVehicleOutputWatchdog } from '../authority/vehicle'
import { captureVehicleBatteryModel, createVehicleMeasurementQualifier, observeVehicleBattery, predictVehicleMeasurementPose, vehicleReference } from './measurements'
type ScheduledMissionAction = { atMs: number, action: Exclude<VehicleMissionAction, 'start' | 'replan'> }
function captureMissionActions(input: unknown, maximumMs: number): ScheduledMissionAction[] {
  function invalid(): never { throw new TypeError('Invalid vehicle mission action schedule') }
  if (input === undefined) return []
  if (!Array.isArray(input) || input.length > 32 || Reflect.ownKeys(input).length !== input.length + 1) invalid()
  const result: ScheduledMissionAction[] = []
  let previousMs = 600
  for (let i = 0; i < input.length; i++) {
    const slot = Object.getOwnPropertyDescriptor(input, String(i))
    if (!slot || !('value' in slot) || !slot.value || typeof slot.value !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(slot.value)) || Reflect.ownKeys(slot.value).length !== 2) invalid()
    const time = Object.getOwnPropertyDescriptor(slot.value, 'atMs'), action = Object.getOwnPropertyDescriptor(slot.value, 'action')
    if (!time || !('value' in time) || !Number.isSafeInteger(time.value) || time.value <= previousMs || time.value > maximumMs || time.value % 20 !== 0 || !action || !('value' in action) || !['pause', 'resume', 'recover', 'abort'].includes(action.value)) invalid()
    result.push({ atMs: time.value, action: action.value })
    previousMs = time.value
  }
  return result
}
function captureLinkObservation(input: unknown, nowMs: number): { capturedAtMs: number, connected: boolean } {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== 2) throw new TypeError('Unqualified vehicle link observation')
  const time = Object.getOwnPropertyDescriptor(input, 'capturedAtMs'), connected = Object.getOwnPropertyDescriptor(input, 'connected')
  if (!time?.enumerable || !Object.hasOwn(time, 'value') || !Number.isSafeInteger(time.value) || time.value < 0 || time.value > nowMs || !connected?.enumerable || !Object.hasOwn(connected, 'value') || typeof connected.value !== 'boolean') throw new TypeError('Unqualified vehicle link observation')
  return { capturedAtMs: time.value, connected: connected.value }
}
export interface VehicleSimulationOptions {
  scenario?: string
  seconds?: number
  neutralTailMs?: number
  missionActions?: readonly ScheduledMissionAction[]
  scope?: { bootId: bigint, sessionId: bigint }
}
function captureSimulationScope(input: unknown) {
  if (input === undefined) return { bootId: 55n, sessionId: 123n }
  if (!input || typeof input !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) || Reflect.ownKeys(input).length !== 2) throw new TypeError('Invalid vehicle simulation scope')
  const boot = Object.getOwnPropertyDescriptor(input, 'bootId'), session = Object.getOwnPropertyDescriptor(input, 'sessionId')
  if (!boot?.enumerable || !Object.hasOwn(boot, 'value') || !session?.enumerable || !Object.hasOwn(session, 'value') || [boot.value, session.value].some(value => typeof value !== 'bigint' || value < 1n || value > 0xffffffffffffffffn)) throw new TypeError('Invalid vehicle simulation scope')
  return { bootId: boot.value as bigint, sessionId: session.value as bigint }
}
/** Retained owned loop, advanced at exactly 4 ms epochs from zero by its caller. */
export function createVehicleSimulationSession(profileInput: VehicleProfile, options: VehicleSimulationOptions = {}) {
  const scope = captureSimulationScope(options.scope), vehicle = profileInput.vehicle
  const runtimeFaults = profileInput.faults.bind(profileInput)
  const scenario = options.scenario ?? profileInput.scenario, seconds = options.seconds ?? 120
  const neutralTailMs = options.neutralTailMs ?? 0
  const positionPrediction = profileInput.positionPrediction, gravityCorrection = profileInput.gravityCorrection ?? 'initialization-only'
  if (gravityCorrection !== 'initialization-only' && gravityCorrection !== 'gnss-acceleration') throw new TypeError('Invalid vehicle gravity correction')
  if (positionPrediction !== undefined && positionPrediction !== 'fixture-imu') throw new TypeError('Invalid vehicle position prediction')
  let missionActionIndex = 0
  if (!Number.isSafeInteger(neutralTailMs) || neutralTailMs < 0 || neutralTailMs > 15000 || neutralTailMs % 4 !== 0) throw new RangeError('Invalid independent vehicle neutral tail')
  if (!Number.isInteger(seconds) || seconds < 2 || seconds > 180 || scenario !== profileInput.scenario || !profileInput.scenarios.includes(scenario) || profileInput.evidence !== 'modeled-vehicle-profile' || profileInput.physicalFlightEnabled !== false) throw new RangeError('Invalid vehicle simulation profile, scenario or duration')
  const missionActions = captureMissionActions(options.missionActions, seconds * 1000)
  const { plan, worstCaseMs, requiredWh } = validateVehicleMission(profileInput.mission)
  const batteryModel = captureVehicleBatteryModel(profileInput.batteryModel, plan.power)
  if (vehicle !== plan.vehicle || plan.origin.latitudeDeg !== 0 || plan.origin.longitudeDeg !== 0 || plan.origin.ellipsoidHeightM !== 100) throw new TypeError('Vehicle fixture requires its declared 0,0,100 WGS84 origin')
  const hasTransitions = plan.tasks.some(task => task.kind === 'vtol-mode')
  const captureMotion = plan.tasks.some(task => task.kind === 'vtol-mode' && task.approach === 'bounded-approach-v1')
  let transitionObservation: VehicleVtolTransitionObservation | null = null
  const actuators = structuredClone(profileInput.actuators), fence = structuredClone(profileInput.authorityFence)
  const session = profileInput.createSession(), navigation = session.createNavigation?.()
  const targetHeading = session.targetHeadingRad?.bind(session)
  const linkProvider = session.linkObservation, renderMeasurement = session.renderMeasurement.bind(session)
  const missionPolicy = session.missionAction?.bind(session)
  const observeIndependent = session.observeIndependent?.bind(session), updateNavigation = navigation?.update.bind(navigation)
  if (vehicle === 'subsea' && !navigation) throw new TypeError('Subsea profile requires owned pressure/DVL navigation')
  const engine = createVehicleMissionEngine(plan), plant = session.createPlant(), controller = session.createController()
  const plantSnapshot = plant.snapshot.bind(plant), stepPlant = plant.step.bind(plant), stepController = controller.step.bind(controller)
  const supervisor = createVehicleAuthoritySupervisor({ ...scope, vehicle: vehicle, actuators, fence })
  const board = createVehicleOutputWatchdog({ ...scope, vehicle: vehicle, actuators })
  const feed = createPhysicsSensorFeed(0, scope.bootId, profileInput.sensorErrors), estimator = createEstimator({ origin: plan.origin, gravityCorrection, positionPrediction })
  const qualifier = createVehicleMeasurementQualifier(vehicle, batteryModel ?? undefined)
  const observedSensors = { imu: 0, gnss: 0 }, sensorSequences = { imu: 0, gnss: 0 }
  let truth = structuredClone(plantSnapshot()), mission = engine.snapshot()
  let estimate: EstimatorSnapshot = estimator.snapshot(0)
  let measurement: VehicleMeasurement | null = null, measurementPose: VehicleMeasurementPose | null = null
  let batteryObservation: VehicleBatteryObservation | null = null
  const queue: { measurement: VehicleMeasurement, pose: VehicleMeasurementPose | null }[] = []
  const requested = new Set<string>()
  let status: 'completed' | 'blocked' | 'host-lost' | 'duration-exhausted' = 'duration-exhausted', fault: string | null = null, hostLostAt: number | null = null
  const path: { atMs: number, positionM: SensorVector | null, truthPositionM: SensorVector, mission: typeof mission, measurement: VehicleMeasurement | null, measurementPose: VehicleMeasurementPose | null, actuators: number[], transitionObservation?: VehicleVtolTransitionObservation | null, backCapture?: VehicleVtolBackCaptureForecast }[] = []
  const transitions: { atMs: number, state: string, taskId: string, reason: string }[] = []
  let previousState = '', previousTask = ''
  const payload = session.createPayload?.()
  const observePayload = payload?.observe?.bind(payload), pollPayload = payload?.poll.bind(payload), requestPayload = payload?.request.bind(payload), closePayload = payload?.close.bind(payload)
  let finalAtMs = 0, nextAtMs = 0, policyAtMs: number | null = null, hostEndAtMs: number | null = null
  let terminal = false, stepping = false
  const interrupted = Symbol('vehicle-session-closed')
  function owned<T>(work: () => T): T {
    if (terminal) throw interrupted
    const value = work()
    if (terminal) throw interrupted
    return value
  }
  function clonePlantState(state: VehiclePlantState): VehiclePlantState {
    return {
      positionM: [state.positionM[0], state.positionM[1], state.positionM[2]],
      velocityMps: [state.velocityMps[0], state.velocityMps[1], state.velocityMps[2]],
      accelerationMps2: [state.accelerationMps2[0], state.accelerationMps2[1], state.accelerationMps2[2]],
      quaternionWxyz: [state.quaternionWxyz[0], state.quaternionWxyz[1], state.quaternionWxyz[2], state.quaternionWxyz[3]],
      angularRateRadS: [state.angularRateRadS[0], state.angularRateRadS[1], state.angularRateRadS[2]],
      onSurface: state.onSurface,
      details: { ...state.details },
    }
  }
  function captured<T>(work: () => T): T { return owned(() => structuredClone(work())) }
  function stepHost(nowMs: number) {
    const faults = captured(() => runtimeFaults(scenario, nowMs, 'host')), boardState = board.tick(nowMs)
    if (nowMs > 600) truth = owned(() => clonePlantState(stepPlant(boardState.actuators, 0.004, { windMps: faults.windMps ?? [0, 0, 0], currentMps: faults.currentMps ?? [0, 0, 0] })))
    if (faults.hostLost) hostLostAt ??= nowMs
    if (nowMs >= 600 && observeIndependent) owned(() => observeIndependent(clonePlantState(truth), nowMs, [...boardState.actuators], hostLostAt === null))
    if (hostLostAt !== null) {
      if (nowMs - hostLostAt >= 100) { status = 'host-lost'; fault = board.snapshot().fault ?? 'host-lost'; return false }
      return true
    }
    feed.capture(truth, nowMs, faults.dropImu, vehicle === 'subsea' || faults.dropPosition)
    const sensors = feed.advanceTo(nowMs)
    for (const kind of ['imu', 'gnss'] as const) {
      const sequence = sensors.sensors.find(sensor => sensor.kind === kind)?.observation?.sequence ?? 0
      if (sequence > sensorSequences[kind]) { observedSensors[kind]++; sensorSequences[kind] = sequence }
    }
    const baseEstimate = estimator.update(sensors)
    if (nowMs % 20 !== 0) {
      estimate = updateNavigation ? captured(() => updateNavigation(baseEstimate, measurement, nowMs)) : baseEstimate
      return true
    }
    const reference = vehicleReference(baseEstimate)
    while (queue[0] && queue[0].measurement.receivedAtMs <= nowMs) { const entry = queue.shift()!; measurement = entry.measurement; measurementPose = entry.pose }
    let qualified: VehicleMeasurement | null = null
    try { qualified = qualifier.qualify(measurement, nowMs, reference) }
    catch (error) { fault ??= error instanceof Error ? error.message : 'vehicle-sensor-envelope'; measurementPose = null }
    measurement = qualified
    if (batteryModel && qualified) {
      batteryObservation = observeVehicleBattery(qualified, batteryModel, nowMs)
      if (batteryObservation.cutoff) fault ??= 'modeled-battery-supply-cutoff'
    }
    estimate = updateNavigation ? captured(() => updateNavigation(baseEstimate, qualified, nowMs)) : baseEstimate
    const imuObservation = sensors.sensors.find(s => s.kind === 'imu')?.observation
    const capturePose = predictVehicleMeasurementPose(estimate, imuObservation, nowMs, { includeMotion: captureMotion })
    if ((capturePose || vehicle === 'subsea') && !faults.dropVehicleSensor) {
      if (queue.length >= 8) throw new RangeError('Vehicle sensor queue exhausted')
      const packet = captured(() => renderMeasurement(truth, nowMs, reference))
      if (packet.capturedAtMs !== nowMs || !Number.isSafeInteger(packet.receivedAtMs) || packet.receivedAtMs < nowMs + 20 || packet.receivedAtMs > nowMs + 100) throw new TypeError('Vehicle renderer must declare capture and bounded receipt epochs')
      queue.push({ measurement: packet, pose: capturePose })
      queue.sort((a, b) => a.measurement.receivedAtMs - b.measurement.receivedAtMs || a.measurement.sequence - b.measurement.sequence)
    }
    let link = linkProvider === undefined ? { capturedAtMs: nowMs, connected: !faults.linkLost } : { capturedAtMs: 0, connected: false }
    if (typeof linkProvider === 'function') {
      try { link = captured(() => captureLinkObservation(linkProvider.call(session, nowMs), nowMs)) }
      catch (error) { if (error === interrupted || terminal) throw error; /* An installed adapter failure is disconnected, never a replacement fixture. */ }
    }
    if (faults.linkLost) link.connected = false
    if (nowMs < 600) return true
    const b = board.snapshot()
    const batteryPercent = batteryModel ? qualified && batteryObservation && !batteryObservation.cutoff ? batteryObservation.remainingPercentLowerBound : 0 : Math.max(0, Math.min(100, 100 - plan.power.maxW * Math.max(0, nowMs - 600) / 3600000 / plan.power.availableWh * 100))
    const observation = { kind: 'simulation' as const, nowMs, estimate,
      runtime: { bootId: b.bootId, capturedAtMs: nowMs, watchdogHealthy: b.fault === null },
      rc: { capturedAtMs: nowMs, connected: true, armSwitch: true, override: faults.rcOverride ?? false },
      interlocks: { capturedAtMs: qualified?.capturedAtMs ?? nowMs - 1000, killActive: faults.kill ?? false, onGround: qualified?.values.onSurface === true, motorsStopped: qualified?.values.stopped === true },
      battery: { capturedAtMs: batteryModel ? qualified?.capturedAtMs ?? nowMs - 1000 : nowMs, remainingPercent: batteryPercent }, link }
    const send = (action: 'arm' | 'engage' | 'renew' | 'disarm', targetM = mission.targetM, yawRad = 0) => {
      const s = supervisor.snapshot()
      return supervisor.update(observation, { version: 1, sessionId: s.sessionId, bootId: s.bootId, epoch: s.epoch, sequence: s.sequence + 1, issuedAtMs: nowMs, action, mode: 'position', leaseMs: 100, target: { positionM: targetM ?? [0, 0, 0], yawRad } })
    }
    supervisor.update(observation)
    if (nowMs === 600) { send('arm'); send('engage', estimate.localPosition ? [...estimate.localPosition.positionM] as SensorVector : plan.rallyM ?? ([0, 0, 0] as SensorVector)) }
    const context: VehicleControllerContext = { nowMs, enabled: supervisor.snapshot().state === 'autonomous', estimate, measurement, measurementPose, mission,
      ...(vehicle === 'vtol' || vehicle === 'quadcopter' || vehicle === 'helicopter' ? { controlRate: capturePose ? { evidence: 'modeled-qualified-imu' as const, reference: capturePose.reference, capturedAtMs: capturePose.gyroCapturedAtMs, angularRateRadS: [...(imuObservation!.value as ImuMeasurement).angularRateRadS] as SensorVector } : null } : {}),
    }
    owned(() => observePayload?.(structuredClone(context)))
    const ack = captured(() => pollPayload?.(nowMs)) ?? null
    const missionObservation = { ...observeMission({ estimate, authority: supervisor.snapshot().state, batteryPercent, onGround: qualified?.values.onSurface === true }, vehicle === 'subsea' ? 'LOCAL_WATER_SURFACE' : 'WGS84_ELLIPSOID'), ...(!estimate.localPosition ? { origin: structuredClone(plan.origin), positionM: null, velocityMps: null } : {}), payloadAck: ack, ...(hasTransitions ? { transition: transitionObservation } : {}) }
    transitionObservation = null
    let action: VehicleMissionAction | undefined = nowMs === 600 ? 'start' : undefined, revision: unknown
    const scheduled = missionActions[missionActionIndex]
    if (scheduled?.atMs === nowMs) { action = scheduled.action; missionActionIndex++ }
    else if (missionPolicy && nowMs > 600) {
      const requested = captured(() => missionPolicy(structuredClone(context)))
      if (requested && typeof requested === 'object' && Object.keys(requested).join() === 'replan') { action = 'replan'; revision = requested.replan }
      else if (requested === undefined || typeof requested === 'string' && ['pause', 'resume', 'abort'].includes(requested)) action = requested
      else throw new TypeError('Invalid vehicle mission policy action')
    }
    mission = engine.step(missionObservation, action, revision)
    if (mission.payloadFailure?.triggeredAtMs === nowMs) owned(() => observePayload?.(structuredClone({ ...context, mission })))
    if (mission.payload && !requested.has(mission.payload.eventId)) {
      if (!payload) { fault ??= 'missing-vehicle-payload-port'; send('disarm') }
      else { owned(() => observePayload?.(structuredClone({ ...context, mission }))); owned(() => requestPayload!(structuredClone(mission.payload!))); requested.add(mission.payload.eventId) }
    }
    const active = mission.state === 'running' || mission.state === 'paused'
    const targetYawRad = targetHeading && active ? captured(() => targetHeading(mission.taskId)) : 0
    if (!Number.isFinite(targetYawRad) || Math.abs(targetYawRad) > Math.PI) throw new RangeError('Invalid simulated task heading')
    if (active && mission.targetM && !fault) send('renew', mission.targetM, targetYawRad)
    else { send('disarm'); board.revoke() }
    const output: VehicleControlOutput = captured(() => stepController({ ...context, enabled: supervisor.snapshot().state === 'autonomous', mission, ...(targetHeading ? { targetYawRad } : {}) }))
    if (hasTransitions && active && !output.inhibited && supervisor.snapshot().state === 'autonomous') transitionObservation = output.transition ? structuredClone(output.transition) : null
    if (active && output.inhibited && supervisor.snapshot().state === 'autonomous') { fault ??= output.reason; send('disarm'); board.revoke() }
    const frame = supervisor.gate(output, nowMs)
    if (frame && !terminal) board.accept(frame, nowMs)
    else board.revoke()
    policyAtMs = nowMs
    path.push({ atMs: nowMs, positionM: estimate.localPosition ? [...estimate.localPosition.positionM] as SensorVector : null, truthPositionM: [...truth.positionM], mission, measurement, measurementPose, actuators: [...board.snapshot().actuators], ...(hasTransitions ? { transitionObservation } : {}), ...(output.backCapture ? { backCapture: output.backCapture } : {}) })
    if (mission.state !== previousState || mission.taskId !== previousTask) { transitions.push({ atMs: nowMs, state: mission.state, taskId: mission.taskId, reason: mission.reason }); previousState = mission.state; previousTask = mission.taskId }
    if (!['ready', 'running', 'paused'].includes(mission.state)) { status = mission.state === 'completed' ? 'completed' : 'blocked'; fault ??= mission.state === 'completed' ? null : mission.reason; return false }
    return true
  }
  function finishHost() {
    if (hostEndAtMs !== null) return
    hostEndAtMs = finalAtMs
    try { closePayload?.() }
    finally { if (status !== 'host-lost') board.revoke() }
  }
  function close() {
    if (terminal) return
    terminal = true
    status = 'blocked'; fault ??= 'simulation-session-closed'
    try { finishHost() }
    finally { board.revoke() }
  }
  function progress(nowMs: number, phase: 'host' | 'independent-tail') {
    return { atMs: nowMs, phase, hostAvailable: phase === 'host' && hostLostAt === null && !terminal, terminal, policyAtMs, reference: vehicleReference(estimate), mission: structuredClone(mission), authority: supervisor.snapshot(), board: board.snapshot() }
  }
  function step(nowMs: number) {
    if (terminal) throw new Error('Vehicle simulation session is closed')
    if (stepping) throw new Error('Vehicle simulation session is already stepping')
    if (!Number.isSafeInteger(nowMs) || nowMs !== nextAtMs) throw new RangeError('Vehicle simulation requires its next 4 ms epoch')
    const phase = hostEndAtMs === null ? 'host' as const : 'independent-tail' as const
    stepping = true
    try {
      finalAtMs = nowMs
      if (phase === 'host') {
        if (!stepHost(nowMs) || nowMs === seconds * 1000) finishHost()
        if (hostEndAtMs !== null && neutralTailMs === 0) terminal = true
      }
      else {
        // No host sensor, estimation, mission or control work runs in this phase.
        const faults = captured(() => runtimeFaults(scenario, nowMs, 'independent-tail')), boardState = board.tick(nowMs)
        truth = captured(() => stepPlant(boardState.actuators, .004, { windMps: faults.windMps ?? [0, 0, 0], currentMps: faults.currentMps ?? [0, 0, 0] }))
        if (observeIndependent) owned(() => observeIndependent(clonePlantState(truth), nowMs, [...boardState.actuators], false))
        if (nowMs === hostEndAtMs! + neutralTailMs) terminal = true
      }
      nextAtMs += 4
      return progress(nowMs, phase)
    }
    catch (error) {
      if (error === interrupted) return progress(nowMs, phase)
      terminal = true; status = 'blocked'; fault ??= 'simulation-step-failed'
      try { finishHost() }
      catch (cleanupError) { throw new AggregateError([error, cleanupError], 'Vehicle simulation step and cleanup failed') }
      finally { board.revoke() }
      throw error
    }
    finally { stepping = false }
  }
  function result() {
    if (!terminal) throw new Error('Vehicle simulation session is still active')
    return { version: 1 as const, evidence: 'owned-vehicle-physics-simulation' as const, physicalFlightEnabled: false as const, boardOutputsInhibited: true as const, vehicle: vehicle, scenario, status, fault, navigationEvidence: { ...(positionPrediction ? { positionPrediction: { ...fixtureInertialModel } } : {}), observedSensors: { ...observedSensors }, datum: estimate.localPosition?.altitudeDatum ?? null, quality: [...estimate.quality], localPositionHealthy: estimate.health.localPosition }, mission: structuredClone(mission), trace: engine.trace(), path: structuredClone(path), transitions: structuredClone(transitions), budget: { worstCaseMs, requiredWh }, authority: supervisor.snapshot(), board: board.snapshot(), finalTruthPositionM: [...truth.positionM] as SensorVector, ...(batteryModel ? { energy: { evidence: 'modeled-vehicle-battery-v1' as const, model: structuredClone(batteryModel), lastObservation: structuredClone(batteryObservation) } } : {}) }
  }
  return { step, result, close }
}
/** Run the same retained session synchronously to its natural terminal result. */
export function runVehicleSimulation(profileInput: VehicleProfile, options: VehicleSimulationOptions = {}) {
  const session = createVehicleSimulationSession(profileInput, options)
  try {
    for (let nowMs = 0; ; nowMs += 4) { if (session.step(nowMs).terminal) return session.result() }
  }
  finally { session.close() }
}
