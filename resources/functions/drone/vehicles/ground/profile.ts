import type { VehicleControllerContext, VehicleControlOutput, VehicleMissionPlan, VehiclePayloadAck, VehiclePayloadPort, VehicleProfile, VehicleSession } from '../types'
import { createVehicleControllerClock } from '../clock'
import { createGroundPlant, groundModel } from './plant'
import { createGroundOdometry, differentialOdometryChassis, groundStoppingEnvelope } from './odometry'
import { ackermannModel, ackermannMowingMission, ackermannPath, ackermannOdometryChassis, createAckermannPlant, createAckermannSteering, renderAckermannSensors } from './ackermann'
import { planGroundCoverage } from './coverage'

export const groundScenarios = ['nominal', 'logistics', 'low-traction', 'obstacle', 'people', 'manual', 'localization-loss', 'emergency', 'implement-open', 'sensor-loss', 'host-loss'] as const
export type GroundScenario = typeof groundScenarios[number]
const clip = (n: number, max: number) => Math.max(-max, Math.min(max, n))
const angle = (n: number) => Math.atan2(Math.sin(n), Math.cos(n))

export function groundMission(mode: 'mowing' | 'logistics' = 'mowing'): VehicleMissionPlan {
  const move = (id: string, positionM: [number, number, number], next: string) => ({ id, kind: 'waypoint' as const, positionM, acceptanceM: 0.22, maxArrivalSpeedMps: 0.08, settleMs: 300, timeoutMs: 22000, next })
  const coverage = planGroundCoverage({ lengthM: 3, lanes: 2, swathM: 0.8 })
  const coverageTasks = coverage.pointsM.map((point, i) => move(`coverage-${i}`, point, i === coverage.pointsM.length - 1 ? 'disable' : `coverage-${i + 1}`))
  return { version: 2, vehicle: 'ground', id: mode === 'mowing' ? 'ground-mowing-coverage' : 'ground-materials-logistics', frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'DECLARED_MODEL_SURFACE', origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, fence: { radiusM: 12, minDownM: -0.3, maxDownM: 0.3 }, rallyM: [0, 0, 0], power: { availableWh: 100, maxW: 250, reservePercent: 30 }, start: 'start', tasks: mode === 'mowing' ? [
    { id: 'start', kind: 'start', next: 'enable' },
    { id: 'enable', kind: 'payload', operation: 'mower-enable', containerId: null, timeoutMs: 1000, next: 'coverage-0' },
    ...coverageTasks,
    { id: 'disable', kind: 'payload', operation: 'mower-disable', containerId: null, timeoutMs: 1000, next: 'home' },
    { id: 'home', kind: 'return', acceptanceM: 0.22, maxArrivalSpeedMps: 0.08, settleMs: 300, timeoutMs: 22000, next: 'stop' },
    { id: 'stop', kind: 'stop', positionM: [0, 0, 0], acceptanceM: 0.25, maxArrivalSpeedMps: 0.1, settleMs: 300, timeoutMs: 3000 },
  ] : [
    { id: 'start', kind: 'start', next: 'depot' }, move('depot', [3, 1, 0], 'drop'),
    { id: 'drop', kind: 'payload', operation: 'material-drop', containerId: 'tray-1', timeoutMs: 1000, next: 'home' },
    { id: 'home', kind: 'return', acceptanceM: 0.22, maxArrivalSpeedMps: 0.08, settleMs: 300, timeoutMs: 22000, next: 'stop' },
    { id: 'stop', kind: 'stop', positionM: [0, 0, 0], acceptanceM: 0.25, maxArrivalSpeedMps: 0.1, settleMs: 300, timeoutMs: 3000 },
  ] }
}

export const groundChassis = ['differential', 'ackermann'] as const
export type GroundChassis = typeof groundChassis[number]

export function createGroundSession(scenario: GroundScenario = 'nominal', chassis: GroundChassis = 'differential', plan: VehicleMissionPlan = groundMission(scenario === 'logistics' ? 'logistics' : 'mowing'), startM?: [number, number]): VehicleSession {
  if (!groundScenarios.includes(scenario)) throw new RangeError('Unknown ground scenario')
  if (!groundChassis.includes(chassis)) throw new RangeError('Unknown ground chassis')
  const ackermann = chassis === 'ackermann', odometryChassis = ackermann ? ackermannOdometryChassis : differentialOdometryChassis, bodyRadiusM = ackermann ? ackermannModel.bodyRadiusM : groundModel.bodyRadiusM
  let sequence = 0, mowerEnabled = false, context: VehicleControllerContext | null = null, closed = false, lastPoll = -Infinity, payloadHealthy = false
  const queue: { deliverAtMs: number, ack: VehiclePayloadAck }[] = [], seen = new Set<string>(), consumedContainers = new Set<string>(), payloadOdometry = createGroundOdometry(odometryChassis)
  function payloadPort(): VehiclePayloadPort {
    return {
      observe(next) { context = structuredClone(next); payloadHealthy = payloadOdometry.step(context.measurement, context.estimate, context.nowMs).healthy },
      request(command) {
        if (closed || seen.has(command.eventId) || seen.size >= 32 || queue.length > 0) throw new Error('Ground payload event already consumed or closed')
        if (!/^[A-Za-z0-9:,_-]{1,200}$/.test(command.eventId) || !/^[A-Za-z0-9:_-]{1,120}$/.test(command.taskId) || !Number.isSafeInteger(command.issuedAtMs) || command.issuedAtMs < 0 || !Number.isSafeInteger(command.expiresAtMs) || command.expiresAtMs <= command.issuedAtMs || command.expiresAtMs - command.issuedAtMs > 5000 || !Array.isArray(command.positionM) || command.positionM.length !== 3 || !command.positionM.every(Number.isFinite)) throw new TypeError('Invalid ground payload command')
        seen.add(command.eventId)
        const c = context, v = c?.measurement?.values
        const qualified = payloadHealthy
        const fresh = !!c && !!c.measurement && c.enabled && c.nowMs >= command.issuedAtMs && c.nowMs <= command.expiresAtMs && c.measurement.reference === command.reference && c.nowMs - c.measurement.capturedAtMs <= 140 && c.measurement.receivedAtMs <= c.nowMs
        const stationary = !!c?.estimate.localPosition && Math.hypot(...c.estimate.localPosition.velocityMps) <= 0.16 && v?.stopped === true
        const located = !!c?.estimate.localPosition && Math.hypot(...command.positionM.map((n, i) => n - c.estimate.localPosition!.positionM[i]!)) <= 0.25
        const pending = c?.mission.payload
        const scoped = c?.mission.state === 'running' && c.mission.taskKind === 'payload' && c.mission.taskId === command.taskId && pending?.eventId === command.eventId && pending.reference === command.reference && pending.operation === command.operation && pending.containerId === command.containerId && pending.issuedAtMs === command.issuedAtMs && pending.expiresAtMs === command.expiresAtMs && pending.positionM.every((n, i) => n === command.positionM[i])
        const safe = scoped && located && qualified && fresh && stationary && v?.onSurface === true && v?.guardClosed === true && v?.emergency === false && v?.bumper === false && Number(v?.personMm) > 2000 && Number(v?.obstacleMm) > 1000
        const supported = (command.operation === 'mower-enable' || command.operation === 'mower-disable') ? command.containerId === null : command.operation === 'material-drop' && command.containerId === 'tray-1' && !consumedContainers.has(command.containerId) && !mowerEnabled
        const confirmed = safe && supported && c!.nowMs + 60 < command.expiresAtMs
        if (confirmed && command.operation === 'material-drop') consumedContainers.add(command.containerId!)
        if (confirmed && command.operation === 'mower-enable') mowerEnabled = true
        if (command.operation === 'mower-disable') mowerEnabled = false
        const capturedAtMs = c?.nowMs ?? command.issuedAtMs
        queue.push({ deliverAtMs: capturedAtMs + 60, ack: { eventId: command.eventId, taskId: command.taskId, operation: command.operation, containerId: command.containerId, reference: command.reference, capturedAtMs, positionM: c?.estimate.localPosition ? [...c.estimate.localPosition.positionM] as [number, number, number] : [...command.positionM], outcome: confirmed ? 'confirmed' : 'rejected', metadata: { modeledOnly: true, implement: command.operation, container: command.containerId ?? 'none' } } })
      },
      poll(nowMs) {
        if (!Number.isSafeInteger(nowMs) || nowMs < 0 || nowMs < lastPoll) throw new RangeError('Ground payload clock must be monotonic')
        lastPoll = nowMs
        return queue[0] && queue[0].deliverAtMs <= nowMs ? structuredClone(queue.shift()!.ack) : null },
      close() { closed = true; mowerEnabled = false; queue.length = 0; context = null },
    }
  }
  return {
    createPlant: () => ackermann ? createAckermannPlant({ friction: scenario === 'low-traction' ? 0.015 : ackermannModel.grip }) : createGroundPlant({ friction: scenario === 'low-traction' ? 0.015 : groundModel.grip, ...(startM ? { startM } : {}) }),
    createPayload: payloadPort,
    createController() {
      const odometry = createGroundOdometry(odometryChassis), steering = ackermann ? createAckermannSteering() : null
      const clock = createVehicleControllerClock(40)
      let latch: string | null = null
      function output(c: VehicleControllerContext, actuators: number[], inhibited: boolean, reason: string): VehicleControlOutput { return { kind: 'simulated-vehicle-control', vehicle: 'ground', atMs: c.nowMs, actuators, inhibited, reason, physicalFlightEnabled: false, boardOutputsInhibited: true } }
      return { step(c) {
        const tick = clock.step(c.nowMs, c.enabled)
        if (!tick.ok) latch ??= 'ground-controller-gap'
        const o = odometry.step(c.measurement, c.estimate, c.nowMs)
        if (!c.enabled) { mowerEnabled = false; steering?.reset(); return output(c, [0, 0, 0, 1], true, latch ?? 'ground-authority-inhibited') }
        if (!o.healthy) latch ??= o.reason
        else if (o.emergency) latch ??= 'ground-emergency-stop'
        else if (!o.onSurface || !o.guardClosed) latch ??= 'ground-implement-interlock'
        else {
          let stoppingM: number | null = null
          try { stoppingM = groundStoppingEnvelope(o.speedMps, c.nowMs - c.measurement!.capturedAtMs + 1, o.uncertaintyM, bodyRadiusM) }
          catch { latch ??= 'ground-speed-envelope' }
          if (stoppingM !== null) {
            if (o.personM <= Math.max(2, stoppingM)) latch ??= 'ground-person-proximity'
            else if (o.obstacleM <= stoppingM) latch ??= 'ground-obstacle-stopping-envelope'
          }
        }
        if (latch) { mowerEnabled = false; steering?.reset(); return output(c, [0, 0, 0, 1], true, latch) }
        const goal = c.mission.targetM
        if (!goal || !['running', 'paused'].includes(c.mission.state)) { mowerEnabled = false; steering?.reset(); return output(c, [0, 0, 0, 1], false, 'ground-no-task') }
        if (steering) {
          const command = steering.step(o, Number(c.measurement!.values.steeringRad), ackermannPath(plan, c.mission.taskId, [goal[0], goal[1], goal[2]]))
          return output(c, [command.drive, command.steering, mowerEnabled ? 1 : 0, command.brake], false, command.reversing ? 'ground-ackermann-reverse-maneuver' : 'ground-ackermann-pursuit')
        }
        const dn = goal[0] - o.positionM[0], de = goal[1] - o.positionM[1], distance = Math.hypot(dn, de)
        const error = distance > 0.1 ? angle(Math.atan2(de, dn) - o.yawRad) : 0
        const targetSpeed = distance < 0.12 ? 0 : Math.min(0.65, distance * 0.7) * Math.max(0, Math.cos(error)) * (Math.abs(error) > 0.7 ? 0 : 1)
        const desiredYawRate = distance < 0.12 ? 0 : clip(error * 1.5, 0.8)
        const drive = clip(1.3 * (targetSpeed - o.speedMps) + 0.12 * targetSpeed, 0.65)
        const turn = clip(0.7 * (desiredYawRate - o.yawRateRadS), 0.5)
        return output(c, [clip(drive + turn, 1), clip(drive - turn, 1), mowerEnabled ? 1 : 0, distance < 0.12 ? 1 : 0], false, 'ground-estimator-wheel-control')
      } }
    },
    renderMeasurement(state, atMs, reference) {
      const active = atMs >= 4000
      return { version: 1, evidence: 'modeled-vehicle-sensors', vehicle: 'ground', sequence: ++sequence, reference, capturedAtMs: atMs, receivedAtMs: atMs + 40, values: {
        calibration: 'ground-4096-015-060-v1', clockUncertaintyMs: 1,
        encoderCounts: [Number(state.details.leftAngleRad), Number(state.details.rightAngleRad)].map(v => Math.round(v * groundModel.encoderCountsPerRev / (2 * Math.PI))),
        ...(ackermann ? renderAckermannSensors(state) : {}),
        onSurface: state.onSurface, stopped: Math.hypot(...state.velocityMps) < 0.12,
        obstacleMm: scenario === 'obstacle' && active ? 700 : 20000,
        personMm: scenario === 'people' && active ? 1500 : 20000,
        guardClosed: !(scenario === 'implement-open' && active), emergency: scenario === 'emergency' && active, bumper: false,
      } }
    },
  }
}

/**
 * `mission` replaces the retained mowing plan, for the differential chassis only; its fence becomes the
 * authority fence. `startM` starts the hull at the previous mission's stop, facing simulation north.
 */
export function createGroundProfile(scenario: string = 'nominal', options: { chassis?: GroundChassis, mission?: VehicleMissionPlan, startM?: [number, number] } = {}): VehicleProfile {
  if (!groundScenarios.includes(scenario as GroundScenario)) throw new RangeError('Unknown ground scenario')
  const chassis = options.chassis ?? 'differential'
  if (!groundChassis.includes(chassis)) throw new RangeError('Unknown ground chassis')
  if (options.startM !== undefined && (options.mission === undefined || !Array.isArray(options.startM) || options.startM.length !== 2 || !options.startM.every(Number.isFinite) || Math.hypot(...options.startM) > options.mission.fence.radiusM)) throw new RangeError('A ground start position needs a replacement mission and must lie inside its fence')
  if (options.mission !== undefined && (chassis !== 'differential' || scenario === 'logistics' || options.mission.vehicle !== 'ground')) throw new RangeError('A replacement ground mission needs the differential chassis and a mowing scenario')
  const base = groundMission(scenario === 'logistics' ? 'logistics' : 'mowing'), mission = options.mission ? structuredClone(options.mission) : chassis === 'ackermann' && scenario !== 'logistics' ? ackermannMowingMission(base) : base
  return {
    scenario, vehicle: 'ground', name: chassis === 'ackermann' ? 'Owned Ackermann ground vehicle' : 'Owned differential ground vehicle', evidence: 'modeled-vehicle-profile', physicalFlightEnabled: false,
    actuators: [...(chassis === 'ackermann' ? [{ name: 'drive-torque', unit: 'normalized' as const, min: -1, max: 1, neutral: 0 }, { name: 'steering', unit: 'normalized' as const, min: -1, max: 1, neutral: 0 }] : [{ name: 'left-wheel-torque', unit: 'normalized' as const, min: -1, max: 1, neutral: 0 }, { name: 'right-wheel-torque', unit: 'normalized' as const, min: -1, max: 1, neutral: 0 }]), { name: 'mower-enable', unit: 'normalized', min: 0, max: 1, neutral: 0 }, { name: 'spring-brake', unit: 'normalized', min: 0, max: 1, neutral: 1 }],
    authorityFence: options.mission ? { ...mission.fence } : { radiusM: 12, minDownM: -0.3, maxDownM: 0.3 }, mission, scenarios: groundScenarios,
    createSession: () => createGroundSession(scenario as GroundScenario, chassis, mission, options.startM ? [options.startM[0], options.startM[1]] : undefined),
    faults(name, atMs) { return atMs < 4000 ? {} : { dropPosition: name === 'localization-loss', dropVehicleSensor: name === 'sensor-loss', hostLost: name === 'host-loss', rcOverride: name === 'manual' } },
  }
}
