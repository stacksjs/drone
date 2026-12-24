import type { SensorVector } from '../sensors/types'
import type { VehicleMissionPlan, VehicleSession } from '../vehicles/types'
import { createRigidBody } from '../controls/physics'
import { createMultirotorPlant, createMultirotorProfile } from '../vehicles/multirotor/profile'
import { createVehicleSimulationSession } from '../vehicles/runtime'
import { createCarrierReportLink, createCarrierTraffic, ownCarrierState } from './traffic'

export const carrierCrossingScenarios = ['nominal', 'unmanaged', 'report-gap', 'reports-lost', 'crossing-blocked', 'crossing-rerouted', 'priority-carrier-lost'] as const
export type CarrierCrossingScenario = typeof carrierCrossingScenarios[number]

/** Declared distances and times. Reports are sent every 100 ms and arrive 40 ms later. */
export const carrierCrossing = Object.freeze({ protectedM: 1.5, reportEveryMs: 100, reportDelayMs: 40, gapFromMs: 5000, gapUntilMs: 15000, blockedForMs: 30000, rerouteAfterMs: 3000 })

const origin = { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }
const spatial = { acceptanceM: .2, maxArrivalSpeedMps: .18, settleMs: 300, timeoutMs: 20000 }
const shared = { version: 2 as const, vehicle: 'quadcopter' as const, frame: 'LOCAL_NED' as const, altitude: 'ORIGIN_RELATIVE_DOWN' as const, terrain: 'DECLARED_MODEL_SURFACE' as const, origin, fence: { radiusM: 12, minDownM: -5, maxDownM: 0 }, power: { availableWh: 40, maxW: 600, reservePercent: 30 }, start: 'start' }

/** Flies north through the middle and never yields. */
function priorityMission(): VehicleMissionPlan {
  return { ...shared, id: 'crossing-priority', rallyM: [5, 0, -1], tasks: [
    { id: 'start', kind: 'start', next: 'depart' },
    { id: 'depart', kind: 'takeoff', positionM: [-5, 0, -1], ...spatial, next: 'cross' },
    { id: 'cross', kind: 'waypoint', positionM: [5, 0, -1], ...spatial, next: 'land' },
    { id: 'land', kind: 'land', positionM: [5, 0, 0], ...spatial },
  ] }
}
/** Flies east through the same middle. If it cannot cross, it lands west of its start. */
function yieldingMission(): VehicleMissionPlan {
  return { ...shared, id: 'crossing-yielding', rallyM: [0, 5, -1], tasks: [
    { id: 'start', kind: 'start', next: 'depart' },
    { id: 'depart', kind: 'takeoff', positionM: [0, -5, -1], ...spatial, next: 'cross' },
    { id: 'cross', kind: 'waypoint', positionM: [0, 5, -1], ...spatial, next: 'land', onFailure: 'alternate-approach' },
    { id: 'land', kind: 'land', positionM: [0, 5, 0], ...spatial },
    { id: 'alternate-approach', kind: 'waypoint', positionM: [0, -7, -1], ...spatial, next: 'alternate-land' },
    { id: 'alternate-land', kind: 'land', positionM: [0, -7, 0], ...spatial },
  ] }
}
/** The rest of the yielding mission flown west of the middle, behind the carrier that stopped there. */
function detourMission(): VehicleMissionPlan {
  const plan = yieldingMission(), onFailure = 'alternate-approach'
  return { ...plan, start: 'detour-start', tasks: [
    { id: 'detour-start', kind: 'start', next: 'detour-south' },
    { id: 'detour-south', kind: 'waypoint', positionM: [-4, -2, -1], ...spatial, next: 'detour-north', onFailure },
    { id: 'detour-north', kind: 'waypoint', positionM: [-4, 2, -1], ...spatial, next: 'detour-end', onFailure },
    { id: 'detour-end', kind: 'waypoint', positionM: [0, 5, -1], ...spatial, next: 'land', onFailure },
    ...plan.tasks.filter(task => ['land', 'alternate-approach', 'alternate-land'].includes(task.id)),
  ] }
}
/** The end of the leg each waiting place leads to. */
const yieldingLegs: Record<string, SensorVector> = { 'cross': [0, 5, -1], 'detour-start': [-4, -2, -1], 'detour-south': [-4, -2, -1], 'detour-north': [-4, 2, -1], 'detour-end': [0, 5, -1] }
/**
 * Two owned carriers whose routes cross at one point and time. The yielding one sees the other only through
 * delayed reports of its estimate and next leg. Distances in the result come from the physics, not the reports.
 */
export function simulateCarrierCrossing(options: { scenario?: CarrierCrossingScenario } = {}) {
  const scenario = options.scenario ?? 'nominal'
  if (!carrierCrossingScenarios.includes(scenario)) throw new RangeError('Unknown carrier crossing scenario')
  const m = carrierCrossing
  const bodyA = createRigidBody({ positionM: [-5, 0, -.1], groundDownM: -.1 }), bodyB = createRigidBody({ positionM: [0, -5, -.1], groundDownM: -.1 })
  const traffic = createCarrierTraffic({ ownId: 'carrier-b', otherId: 'carrier-a', protectedM: m.protectedM })
  const link = createCarrierReportLink({ carrierId: 'carrier-a', everyMs: m.reportEveryMs, delayMs: m.reportDelayMs })
  let pausedAtMs: number | null = null, atMiddleMs: number | null = null, stoppedSinceMs: number | null = null
  const lost = (nowMs: number) => scenario === 'reports-lost' && nowMs >= m.gapFromMs || scenario === 'report-gap' && nowMs >= m.gapFromMs && nowMs < m.gapUntilMs

  const profileA = createMultirotorProfile(), profileB = createMultirotorProfile()
  profileA.mission = priorityMission(); profileB.mission = yieldingMission()
  // Tilt from alignment alone drifts too far during a long hold.
  profileA.gravityCorrection = 'gnss-acceleration'; profileB.gravityCorrection = 'gnss-acceleration'
  const createA = profileA.createSession, createB = profileB.createSession, faultsA = profileA.faults
  profileA.faults = (name, atMs, phase) => ({ ...faultsA(name, atMs, phase), kill: scenario === 'priority-carrier-lost' && atMiddleMs !== null && atMs > atMiddleMs })
  profileA.createSession = (): VehicleSession => ({ ...createA(), createPlant: () => createMultirotorPlant(bodyA), missionAction(c) {
    const own = link.observe(c)
    if (!own) return undefined
    if (atMiddleMs === null && c.mission.taskId === 'cross' && own.positionM[0] >= -.2) {
      atMiddleMs = c.nowMs
      if (scenario === 'crossing-blocked' || scenario === 'crossing-rerouted') { pausedAtMs = c.nowMs; return 'pause' }
    }
    if (pausedAtMs !== null && c.nowMs - pausedAtMs >= m.blockedForMs) { pausedAtMs = null; return 'resume' }
    return undefined
  } })
  profileB.createSession = (): VehicleSession => ({ ...createB(), createPlant: () => createMultirotorPlant(bodyB), missionAction(c) {
    link.deliver(c.nowMs, traffic)
    const own = ownCarrierState(c)
    if (scenario === 'unmanaged' || !own) return undefined
    // While held its mission target is the hold point. What matters is the leg it still wants to fly.
    const legM = yieldingLegs[c.mission.taskId], action = traffic.decide(legM ? { ...own, enRoute: true, targetM: legM } : own)
    if (scenario !== 'crossing-rerouted' || action || c.mission.taskId !== 'cross' || c.mission.state !== 'paused') return action
    // The declared operator sends a way around once the other carrier has reported standing still for a while.
    const { state, report } = traffic.snapshot()
    if (state !== 'conflict' || !report || Math.hypot(...report.velocityMps) > .1) stoppedSinceMs = null
    else stoppedSinceMs ??= c.nowMs
    return stoppedSinceMs !== null && c.nowMs - stoppedSinceMs >= m.rerouteAfterMs ? { replan: detourMission() } : undefined
  } })
  const a = createVehicleSimulationSession(profileA, { seconds: 120, neutralTailMs: 2000, scope: { bootId: 101n, sessionId: 201n } })
  const b = createVehicleSimulationSession(profileB, { seconds: 120, neutralTailMs: 2000, scope: { bootId: 102n, sessionId: 202n } })
  type Progress = ReturnType<typeof a.step>
  let progressA: Progress | null = null, progressB: Progress | null = null
  const nearest = { distanceM: Infinity, atMs: 0 }
  try {
    for (let nowMs = 0; !progressA?.terminal || !progressB?.terminal; nowMs += 4) {
      if (!progressA?.terminal) progressA = a.step(nowMs)
      link.send(nowMs, progressA, lost(nowMs))
      if (!progressB?.terminal) progressB = b.step(nowMs)
      const pa = bodyA.snapshot().positionM, pb = bodyB.snapshot().positionM, distanceM = Math.hypot(pa[0] - pb[0], pa[1] - pb[1])
      if (distanceM < nearest.distanceM) { nearest.distanceM = distanceM; nearest.atMs = nowMs }
    }
  }
  finally { try { a.close() } finally { b.close() } }
  const runA = a.result(), runB = b.result(), separated = nearest.distanceM >= m.protectedM
  const crossed = runA.status === 'completed' && runB.status === 'completed' && !runB.mission.diversion
  return { version: 1 as const, evidence: 'owned-carrier-crossing-simulation' as const, scenario, physicalFlightEnabled: false as const, boardOutputsInhibited: true as const,
    status: crossed && separated ? 'completed' as const : 'unqualified' as const, separated, protectedM: m.protectedM, nearest, reports: link.counts(), traffic: traffic.snapshot(), priority: runA, yielding: runB }
}

/** Compact result for the command, without the full recordings. */
export function carrierCrossingSummary(run: ReturnType<typeof simulateCarrierCrossing>) {
  const carrier = (r: typeof run.priority) => ({ status: r.status, fault: r.fault, mission: r.mission.state, reason: r.mission.reason, diversion: r.mission.diversion ?? null, ...(r.mission.revision ? { revision: r.mission.revision } : {}), finalPositionM: r.finalTruthPositionM, transitions: r.transitions })
  const { report: _report, ...traffic } = run.traffic
  return { version: run.version, evidence: run.evidence, scenario: run.scenario, status: run.status, physicalFlightEnabled: run.physicalFlightEnabled, boardOutputsInhibited: run.boardOutputsInhibited, separated: run.separated, protectedM: run.protectedM, nearest: run.nearest, reports: run.reports, traffic, priority: carrier(run.priority), yielding: carrier(run.yielding) }
}
