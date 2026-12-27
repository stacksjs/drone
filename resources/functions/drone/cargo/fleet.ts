import type { SensorVector } from '../sensors/types'
import type { PointLoadAttachment } from '../controls/physics'
import type { VehiclePayloadCommand, VehiclePayloadPort, VehiclePlant, VehicleMissionPlan, VehicleSession } from '../vehicles/types'
import type { ModeledCargoIntakeGrant } from './intake'
import { createRigidBody, createReceivingRigidBody } from '../controls/physics'
import { createMultirotorPlant, createMultirotorProfile } from '../vehicles/multirotor/profile'
import { createRedundantVehicleLinks } from '../vehicles/links'
import type { VehicleLinkScope, VehicleLinkSource } from '../vehicles/links'
import { createVehicleSimulationSession } from '../vehicles/runtime'
import { createCargoStationHandler } from './station'
import { createCargoDeliveryCoordinator } from './coordinator'
import { createCargoIntakeCoordinator } from './intake'
import { cargoNavigationErrors } from './delivery'
import { planCargoDelivery } from './plan'
import { createCarrierReportLink, createCarrierTraffic, ownCarrierState, waypointChain } from './traffic'

type Progress = ReturnType<ReturnType<typeof createVehicleSimulationSession>['step']>
type Station = ReturnType<typeof createCargoStationHandler>
type Release = ReturnType<ReturnType<typeof createReceivingRigidBody>['separateCarriedLoad']>
type Departure = Extract<ReturnType<Station['takeReadyParcel']>, { outcome: 'departed' }>
type Owner = 'source-body' | 'station-actor' | 'receiver-body' | 'final-parcel-actor' | 'loose-parcel'
export interface CargoFleetOperatorDecision {
  version: 1
  evidence: 'modeled-cargo-transport-decision-v1'
  contextId: string
  bootId: bigint
  sessionId: bigint
  sequence: number
  issuedAtMs: number
  reference: string
  sourceEventId: string
  action: 'cancel' | 'resume'
}
export const cargoFleetScenarios = ['nominal', 'receiver-host-loss-before-intake', 'intake-receipt-loss', 'receiver-primary-link-loss', 'receiver-both-links-loss', 'receiver-joint-shift-before-intake', 'receiver-navigation-loss-during-rail', 'source-kill-after-station-receipt', 'receiver-kill-after-intake', 'receiver-pad-motion-during-rail', 'receiver-containment-breach-after-intake-receipt', 'receiver-navigation-degraded', 'source-holds-after-delivery', 'source-silent-after-receiver-departs', 'source-blocks-delivery-route', 'source-blocks-route-in-flight'] as const
/**
 * Distance the receiver keeps from the source while either could move, and how reports travel. A carrier can bow about
 * half a meter off a straight leg in this model, so a way round keeps a further `detourMarginM`.
 */
export const cargoFleetSeparation = Object.freeze({ protectedM: 2.5, reportEveryMs: 100, reportDelayMs: 40, sourceHoldMs: 15000, sourceBlockMs: 55000, rerouteAfterMs: 3000, detourMarginM: 1 })
export type CargoFleetScenario = typeof cargoFleetScenarios[number]
export const cargoCarrierFailureKinds = ['kill', 'host-loss', 'position-loss', 'rc-override'] as const
const failureFaults = { 'kill': { kill: true }, 'host-loss': { hostLost: true }, 'position-loss': { dropPosition: true }, 'rc-override': { rcOverride: true } } as const
/**
 * One carrier is lost to the software for good at one moment of the nominal handover, whatever it is doing then.
 * With `rc-override` a pilot takes over. The model has no pilot, so nothing flies the carrier after that.
 */
export interface CargoCarrierFailure { carrier: 'source' | 'receiver', kind: typeof cargoCarrierFailureKinds[number], atMs: number }
function captureFailure(input: unknown): CargoCarrierFailure {
  try {
    if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== 3) throw new TypeError()
    const [carrier, kind, atMs] = ['carrier', 'kind', 'atMs'].map((key) => {
      const d = Object.getOwnPropertyDescriptor(input, key)
      if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw new TypeError()
      return d.value as unknown
    })
    if ((carrier !== 'source' && carrier !== 'receiver') || !cargoCarrierFailureKinds.some(name => name === kind) || !Number.isSafeInteger(atMs) || (atMs as number) < 0 || (atMs as number) > 180000 || (atMs as number) % 4 !== 0) throw new TypeError()
    return Object.freeze({ carrier, kind: kind as CargoCarrierFailure['kind'], atMs: atMs as number })
  }
  catch { throw new TypeError('cargo-fleet-failure') }
}
function captureScenario(input: unknown): CargoFleetScenario {
  try {
    if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).some(key => key !== 'scenario')) throw new TypeError()
    const d = Object.getOwnPropertyDescriptor(input, 'scenario')
    if (d && (!d.enumerable || !Object.hasOwn(d, 'value') || !cargoFleetScenarios.some(name => name === d.value))) throw new TypeError()
    return (d?.value ?? 'nominal') as CargoFleetScenario
  }
  catch { throw new TypeError('cargo-fleet-arguments') }
}
export const cargoTransfers = ['station', 'intake', 'delivery'] as const
export const cargoReceiptFaultKinds = ['late', 'foreign', 'replayed'] as const
/**
 * What goes wrong with the receipt of one transfer in the nominal handover. The parcel itself moves as usual. A late
 * receipt arrives `delayMs` after it should. A foreign one names another transfer instead. A replayed one names an
 * earlier transfer until the real receipt exists.
 */
export interface CargoReceiptFault { transfer: typeof cargoTransfers[number], kind: typeof cargoReceiptFaultKinds[number], delayMs: number }
function captureReceiptFault(input: unknown): CargoReceiptFault {
  try {
    if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== 3) throw new TypeError()
    const [transfer, kind, delayMs] = ['transfer', 'kind', 'delayMs'].map((key) => {
      const d = Object.getOwnPropertyDescriptor(input, key)
      if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw new TypeError()
      return d.value as unknown
    })
    if (!cargoTransfers.some(name => name === transfer) || !cargoReceiptFaultKinds.some(name => name === kind) || !Number.isSafeInteger(delayMs) || (delayMs as number) > 60000 || (kind === 'late' ? (delayMs as number) < 1 : delayMs !== 0)) throw new TypeError()
    return Object.freeze({ transfer, kind, delayMs }) as CargoReceiptFault
  }
  catch { throw new TypeError('cargo-fleet-receipt') }
}
const origin = { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }
const point = { id: 'parcel-a', massKg: .1, forwardM: .08 }
const receiverPadM: SensorVector = [3, 2, -.1]
const stationSite = { id: 'handover-station', recipientId: 'station-operator', containerId: point.id, positionM: [3, 0, 0] as SensorVector, radiusM: .35 }
const nearSite = { id: 'final-site', recipientId: 'final-recipient', containerId: point.id, positionM: [6, 2, 0] as SensorVector, radiusM: .35 }
/** Far enough away that a carrier can stand in the middle of the route and still leave room at both ends. */
const farSite = { ...nearSite, positionM: [10, 2, 0] as SensorVector }
const blockingM: SensorVector = [6.5, 0, -1]
/** Well clear of the route, and one short leg from where the source then blocks it. */
const standbyM: SensorVector = [6.5, -3, -1]
const blockingScenarios: readonly CargoFleetScenario[] = ['source-blocks-delivery-route', 'source-blocks-route-in-flight']
const spatial = { acceptanceM: .18, maxArrivalSpeedMps: .15, settleMs: 300, timeoutMs: 20000 }
function receiverMission(siteM: SensorVector): VehicleMissionPlan {
  return { version: 2, vehicle: 'quadcopter', id: 'cargo-fleet-receiver', frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'DECLARED_MODEL_SURFACE', origin, fence: { radiusM: 12, minDownM: -5, maxDownM: 0 }, rallyM: [3, 2, -1], power: { availableWh: 40, maxW: 600, reservePercent: 30 }, start: 'start', tasks: [
    { id: 'start', kind: 'start', next: 'intake' },
    { id: 'intake', kind: 'payload', operation: 'material-receive', containerId: point.id, positionM: [...receiverPadM], timeoutMs: 60000, next: 'depart', onFailure: 'alternate-approach' },
    { id: 'depart', kind: 'takeoff', positionM: [3, 2, -1], ...spatial, next: 'site' },
    { id: 'site', kind: 'waypoint', positionM: [siteM[0], siteM[1], -1], ...spatial, settleMs: 800, next: 'release', onFailure: 'alternate-approach' },
    { id: 'release', kind: 'payload', operation: 'material-drop', containerId: point.id, timeoutMs: 1500, next: 'home', onFailure: 'alternate-approach' },
    { id: 'home', kind: 'return', ...spatial, next: 'land' },
    { id: 'land', kind: 'land', positionM: [3, 2, 0], ...spatial },
    { id: 'alternate-approach', kind: 'waypoint', positionM: [5, 3, -1], ...spatial, next: 'alternate-land' },
    { id: 'alternate-land', kind: 'land', positionM: [5, 3, 0], ...spatial },
  ] }
}
/** The rest of the delivery and the way back, flown along a planned way round in both directions. It starts on the pad or in the air. */
function receiverDetour(outM: SensorVector[], backM: SensorVector[], grounded: boolean): VehicleMissionPlan {
  const plan = receiverMission(outM.at(-1)!), onFailure = 'alternate-approach', leg = { ...spatial, settleMs: 800, timeoutMs: 12000 }
  // The return itself flies the last leg home.
  const back = waypointChain('detour-back', backM.slice(0, -1), leg, 'home', onFailure)
  return { ...plan, start: 'detour-start', tasks: [
    { id: 'detour-start', kind: 'start', next: grounded ? 'detour-depart' : 'detour-out-1' },
    ...(grounded ? [{ id: 'detour-depart', kind: 'takeoff' as const, positionM: [3, 2, -1] as SensorVector, ...spatial, next: 'detour-out-1' }] : []),
    ...waypointChain('detour-out', outM, leg, 'detour-release', onFailure),
    { id: 'detour-release', kind: 'payload', operation: 'material-drop', containerId: point.id, timeoutMs: 1500, next: back[0]?.id ?? 'home', onFailure },
    ...back,
    ...plan.tasks.filter(task => ['home', 'land', 'alternate-approach', 'alternate-land'].includes(task.id)),
  ] }
}
/**
 * What the source's own operator tells it after the handover: go to a place, wait there, and only then fly home. A plan
 * can take up the task it interrupts, but not one the source left earlier, so the second plan names its own way home.
 */
function sourceWaitingMission(plan: VehicleMissionPlan, id: 'standby' | 'block', homeId: 'home' | 'home-after-block'): VehicleMissionPlan {
  return { ...plan, start: `${id}-start`, tasks: [
    { id: `${id}-start`, kind: 'start', next: id },
    { id, kind: 'waypoint', positionM: [...(id === 'block' ? blockingM : standbyM)], ...spatial, timeoutMs: 60000, next: homeId },
    { id: homeId, kind: 'return', ...spatial, next: 'land' },
    ...plan.tasks.filter(task => task.id === 'land'),
  ] }
}
function hasAuthority(p: Progress | null, command: VehiclePayloadCommand, nowMs: number, bootId: bigint, sessionId: bigint) {
  return !!p && p.atMs === nowMs && p.hostAvailable && !p.terminal && p.phase === 'host' && p.policyAtMs !== null && p.policyAtMs <= nowMs && nowMs - p.policyAtMs < 20
    && p.reference === command.reference && p.authority.bootId === bootId && p.authority.sessionId === sessionId && p.authority.state === 'autonomous'
    && p.authority.lastCheckedAtMs !== null && nowMs - p.authority.lastCheckedAtMs < 20 && p.authority.leaseUntilMs !== null && p.authority.leaseUntilMs > nowMs && p.board.fault === null
    && p.mission.state === 'running' && p.mission.payload?.eventId === command.eventId && JSON.stringify(p.mission.payload) === JSON.stringify(command) && command.expiresAtMs > nowMs
}

/** One modeled parcel, two retained raw-sensor/estimator/authority runtimes, and finite station physics. */
export function createCargoFleetSession(input: unknown = {}, ...extra: unknown[]) {
  if (extra.length) throw new TypeError('cargo-fleet-arguments')
  return openCargoFleetWorld(captureScenario(input), crypto.randomUUID())
}
/** Everything chosen to go wrong in one nominal handover. */
export interface CargoFleetFaults { failures: readonly CargoCarrierFailure[], receipt: CargoReceiptFault | null }
const noFaults: CargoFleetFaults = Object.freeze({ failures: Object.freeze([]), receipt: null })
function captureFaults(input: unknown): CargoFleetFaults {
  let failures: unknown, receipt: unknown
  try {
    if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== 2) throw new TypeError();
    [failures, receipt] = ['failures', 'receipt'].map((key) => {
      const d = Object.getOwnPropertyDescriptor(input, key)
      if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw new TypeError()
      return d.value as unknown
    })
    if (!Array.isArray(failures) || failures.length > 2 || (failures.length === 0 && receipt === null)) throw new TypeError()
  }
  catch { throw new TypeError('cargo-fleet-faults') }
  const captured = Array.from(failures as unknown[], captureFailure)
  // The same failure of the same carrier twice is one failure, so it is more likely a mistake.
  if (captured.length === 2 && captured[0]!.carrier === captured[1]!.carrier && captured[0]!.kind === captured[1]!.kind) throw new TypeError('cargo-fleet-faults')
  return Object.freeze({ failures: Object.freeze(captured), receipt: receipt === null ? null : captureReceiptFault(receipt) })
}
/** The same world under a known context, so that a saved one can be opened again. */
export function openCargoFleetWorld(scenario: CargoFleetScenario, operatorContextId: string, chosen: CargoFleetFaults = noFaults) {
  const { failures, receipt: receiptFault } = chosen
  const faultInjection: { scenario: Exclude<CargoFleetScenario, 'nominal'>, anchoredAtMs: number | null, triggeredAtMs: number | null, forceN?: SensorVector, forceRampMs?: number } | null = scenario === 'nominal' ? null : { scenario, anchoredAtMs: null, triggeredAtMs: null, ...(['receiver-pad-motion-during-rail', 'receiver-containment-breach-after-intake-receipt'].includes(scenario) ? { forceN: [scenario === 'receiver-pad-motion-during-rail' ? 4 : 8, 0, 0] as SensorVector, ...(scenario === 'receiver-containment-breach-after-intake-receipt' ? { forceRampMs: 2000 } : {}) } : {}) }
  const finalSite = blockingScenarios.includes(scenario) ? farSite : nearSite
  const bodyA = createRigidBody({ positionM: [0, 0, -.1], groundDownM: -.1, carriedPointLoad: point })
  const bodyB = createReceivingRigidBody({ positionM: [...receiverPadM], groundDownM: -.1, expectedPointLoad: point })
  const initialA = bodyA.loadSnapshot(), initialB = bodyB.loadSnapshot()
  let station: Station | null = null, recipient: Station | null = null, loose: Station | null = null
  const physical: { owner: Owner } = { owner: 'source-body' }
  const operatorEvents: { atMs: number, sequence: number, action: 'cancel' | 'resume', outcome: 'accepted' | 'refused', reason: string }[] = []
  let operatorSequence = 0, operatorHold = false, currentAtMs: number | null = null, nextAtMs = 0, terminal = false, closed = false, stepping = false
  let maximumMassErrorKg = 0, massSamples = 0
  const transitions: { atMs: number, from: Owner, to: Owner }[] = []
  let sourceRelease: { atMs: number, eventId: string, event: Release } | null = null, finalRelease: { atMs: number, eventId: string, event: Release } | null = null
  let stationDeparture: Departure | null = null
  let intake: { atMs: number, grant: ModeledCargoIntakeGrant, attachment: PointLoadAttachment, source: Progress, receiver: Progress } | null = null
  let intakeEvidence: { atMs: number, eventId: string, sourceEventId: string, outcome: string, massKg: number } | null = null
  const commands: { source: VehiclePayloadCommand | null, receiver: VehiclePayloadCommand | null, intake: ModeledCargoIntakeGrant | null } = { source: null, receiver: null, intake: null }
  let progressA: Progress | null = null, progressB: Progress | null = null
  const sourceCoordinator = createCargoDeliveryCoordinator({ origin, site: stationSite, releaseHeightM: 1 }, {
    evidence: 'modeled-cargo-mechanism', request(command) { commands.source = structuredClone(command) }, cancel(eventId) { if (commands.source?.eventId === eventId) commands.source = null },
  })
  const deliveryCoordinator = createCargoDeliveryCoordinator({ origin, site: finalSite, releaseHeightM: 1 }, {
    evidence: 'modeled-cargo-mechanism', request(command) { commands.receiver = structuredClone(command) }, cancel(eventId) { if (commands.receiver?.eventId === eventId) commands.receiver = null },
  })
  const intakeCoordinator = createCargoIntakeCoordinator({ origin, padM: receiverPadM, receiverId: 'carrier-b', containerId: point.id, massKg: point.massKg, bootId: 102n, sessionId: 202n }, {
    evidence: 'modeled-cargo-intake-mechanism', request(grant) { commands.intake = structuredClone(grant); if (faultInjection && ['receiver-host-loss-before-intake', 'receiver-joint-shift-before-intake'].includes(faultInjection.scenario)) faultInjection.anchoredAtMs = grant.issuedAtMs }, cancel(eventId) { if (commands.intake?.command.eventId === eventId) commands.intake = null },
  })
  let activeBPort: VehiclePayloadPort | null = null
  const receiverPort: VehiclePayloadPort = {
    observe(c) { intakeCoordinator.port.observe!(c); deliveryCoordinator.port.observe!(c) },
    request(command) { activeBPort = command.operation === 'material-receive' ? intakeCoordinator.port : deliveryCoordinator.port; activeBPort.request(command) },
    poll(nowMs) { const ack = activeBPort?.poll(nowMs) ?? null; if (ack) activeBPort = null; return ack },
    close() { activeBPort = null; intakeCoordinator.port.close(); deliveryCoordinator.port.close() },
  }
  function linksFor(scope: VehicleLinkScope, receiver: boolean) {
    const monitor = createRedundantVehicleLinks(scope), queue: { sourceId: VehicleLinkSource, sequence: number, capturedAtMs: number, receivedAtMs: number }[] = []
    let sequence = 0, last = monitor.snapshot(0)
    const events: typeof last[] = []
    return {
      observe(nowMs: number) {
        sequence++
        if (receiver && faultInjection && ['receiver-primary-link-loss', 'receiver-both-links-loss'].includes(faultInjection.scenario) && faultInjection.anchoredAtMs === null && station?.snapshot().phase === 'held') faultInjection.anchoredAtMs = nowMs
        for (const sourceId of ['primary', 'backup'] as const) {
          if (receiver && faultInjection && ['receiver-primary-link-loss', 'receiver-both-links-loss'].includes(faultInjection.scenario) && (sourceId === 'primary' || faultInjection.scenario === 'receiver-both-links-loss') && faultInjection.anchoredAtMs !== null && nowMs >= faultInjection.anchoredAtMs) { faultInjection.triggeredAtMs ??= nowMs; continue }
          if (queue.length >= 8) throw new RangeError('cargo-fleet-link-queue')
          queue.push({ sourceId, sequence, capturedAtMs: nowMs, receivedAtMs: nowMs + (sourceId === 'primary' ? 20 : 40) })
        }
        queue.sort((a, b) => a.receivedAtMs - b.receivedAtMs)
        while (queue[0] && queue[0].receivedAtMs <= nowMs) monitor.ingest({ ...scope, ...queue.shift()!, clockUncertaintyMs: 1, connected: true }, nowMs)
        last = monitor.snapshot(nowMs)
        const previous = events.at(-1)
        if (!previous || last.selectedSource !== previous.selectedSource || last.latchedLoss !== previous.latchedLoss) { if (events.length >= 16) throw new RangeError('cargo-fleet-link-events'); events.push(structuredClone(last)) }
        return { ...last.authority }
      },
      snapshot: () => structuredClone(last), events: () => structuredClone(events),
    }
  }
  const linksA = linksFor({ vehicleId: 'carrier-a', bootId: 101, sessionId: 201 }, false), linksB = linksFor({ vehicleId: 'carrier-b', bootId: 102, sessionId: 202 }, true)
  const profileA = createMultirotorProfile(), profileB = createMultirotorProfile(), createA = profileA.createSession, createB = profileB.createSession
  profileA.mission = planCargoDelivery({ version: 1, id: 'cargo-fleet-source', delivery: { origin, site: stationSite, releaseHeightM: 1 }, load: { massKg: point.massKg, forwardM: point.forwardM }, alternateM: [1.5, -2, 0], power: { availableWh: 40, maxW: 600, reservePercent: 30 } }).mission
  profileB.mission = receiverMission(finalSite.positionM)
  // A carrier can wait a minute on its pad. Tilt from alignment alone drifts too far in that time to take off.
  profileA.gravityCorrection = 'gnss-acceleration'
  // The containment case predicts position from its own IMU model, which does not combine with that correction.
  if (scenario !== 'receiver-containment-breach-after-intake-receipt') profileB.gravityCorrection = 'gnss-acceleration'
  if (scenario === 'receiver-containment-breach-after-intake-receipt') profileB.positionPrediction = 'fixture-imu'
  if (scenario === 'receiver-navigation-degraded') {
    // The receiver flies the whole handover on usable but noisy, biased sensors.
    profileB.sensorErrors = cargoNavigationErrors['navigation-degraded']
    faultInjection!.anchoredAtMs = 0; faultInjection!.triggeredAtMs = 0
  }
  const baseFaultsA = profileA.faults
  if (scenario === 'source-kill-after-station-receipt') {
    profileA.scenario = scenario; profileA.scenarios = [scenario]
    profileA.faults = (selected, atMs, phase) => {
      if (selected !== scenario) throw new TypeError('cargo-fleet-scenario-changed')
      const killed = faultInjection!.anchoredAtMs !== null && atMs > faultInjection!.anchoredAtMs
      if (killed && phase === 'host') faultInjection!.triggeredAtMs ??= atMs
      return { ...baseFaultsA('nominal', atMs, phase), kill: killed }
    }
  }
  const baseFaultsB = profileB.faults
  profileB.scenario = scenario; profileB.scenarios = [scenario]
  profileB.faults = (selected, atMs, phase) => {
    if (selected !== scenario) throw new TypeError('cargo-fleet-scenario-changed')
    const active = faultInjection?.scenario === 'receiver-host-loss-before-intake' && faultInjection.anchoredAtMs !== null && atMs >= faultInjection.anchoredAtMs + 4
    if (active && phase === 'host') faultInjection!.triggeredAtMs ??= atMs
    const navigationLost = faultInjection?.scenario === 'receiver-navigation-loss-during-rail' && faultInjection.anchoredAtMs !== null && atMs > faultInjection.anchoredAtMs
    if (navigationLost && phase === 'host') faultInjection!.triggeredAtMs ??= atMs
    const killed = faultInjection?.scenario === 'receiver-kill-after-intake' && faultInjection.anchoredAtMs !== null && atMs > faultInjection.anchoredAtMs
    if (killed && phase === 'host') faultInjection!.triggeredAtMs ??= atMs
    return { ...baseFaultsB('nominal', atMs, phase), hostLost: active, dropPosition: navigationLost, kill: killed }
  }
  for (const failure of failures) {
    const profile = failure.carrier === 'source' ? profileA : profileB, faults = profile.faults
    profile.faults = (selected, atMs, phase) => ({ ...faults(selected, atMs, phase), ...(atMs >= failure.atMs ? failureFaults[failure.kind] : {}) })
  }
  const link = createCarrierReportLink({ carrierId: 'carrier-a', everyMs: cargoFleetSeparation.reportEveryMs, delayMs: cargoFleetSeparation.reportDelayMs })
  const traffic = createCarrierTraffic({ ownId: 'carrier-b', otherId: 'carrier-a', protectedM: cargoFleetSeparation.protectedM })
  const nearestFlying: { distanceM: number | null, atMs: number | null } = { distanceM: null, atMs: null }
  /** The first leg away from the pad, for each way the receiver can leave it. */
  const finalApproachM: SensorVector = [finalSite.positionM[0], finalSite.positionM[1], -1]
  const departures: Record<string, SensorVector> = { 'depart': finalApproachM, 'alternate-approach': [5, 3, -1] }
  /** Legs on which the receiver may still stop and wait in the air. */
  const waitingLegs: Record<string, SensorVector> = { site: finalApproachM }
  let rerouted = false, sourceCalled = false
  const plantA = createMultirotorPlant(bodyA), adaptedB = createMultirotorPlant(bodyB)
  let receiverPhysicalAtMs = 600
  const plantB: VehiclePlant = { snapshot: adaptedB.snapshot, step(actuators, dtS, environment) {
    if (dtS !== .004) throw new RangeError('cargo-fleet-receiver-step')
    receiverPhysicalAtMs += 4
    const shift = faultInjection?.scenario === 'receiver-joint-shift-before-intake' && faultInjection.anchoredAtMs !== null && receiverPhysicalAtMs === faultInjection.anchoredAtMs + 4
    if (shift) faultInjection!.triggeredAtMs = receiverPhysicalAtMs
    const containment = faultInjection && ['receiver-pad-motion-during-rail', 'receiver-containment-breach-after-intake-receipt'].includes(faultInjection.scenario) && faultInjection.anchoredAtMs !== null && receiverPhysicalAtMs > faultInjection.anchoredAtMs
    if (containment) faultInjection!.triggeredAtMs ??= receiverPhysicalAtMs
    bodyB.step(actuators as [number, number, number, number], dtS, { windMps: environment.windMps, ...(shift || containment ? { forceN: shift ? [.4, 0, 0] as SensorVector : faultInjection!.forceN!.map(n => n * Math.min(1, (receiverPhysicalAtMs - faultInjection!.anchoredAtMs!) / (faultInjection!.forceRampMs ?? 4))) as SensorVector } : {}) })
    return adaptedB.snapshot()
  } }
  let receiptDueAtMs: number | null = null
  /** The event a transfer's receipt names, after the chosen fault. Empty means there is no receipt yet. */
  function receiptEvent(transfer: CargoReceiptFault['transfer'], eventId: string, atMs: number) {
    if (receiptFault?.transfer !== transfer) return eventId
    if (eventId === '') return receiptFault.kind === 'replayed' ? 'an-earlier-transfer' : ''
    receiptDueAtMs ??= atMs + receiptFault.delayMs
    return receiptFault.kind === 'foreign' ? 'another-transfer' : atMs < receiptDueAtMs ? '' : eventId
  }
  function releaseValues(which: 'source' | 'receiver', atMs: number) {
    const released = which === 'source' ? sourceRelease : finalRelease, target = which === 'source' ? station : recipient, site = which === 'source' ? stationSite : finalSite
    const impact = target?.snapshot().impact
    const captured = !!impact && impact.positionM[2] === site.positionM[2] && Math.hypot(impact.positionM[0] - site.positionM[0], impact.positionM[1] - site.positionM[1]) <= site.radiusM
    return { siteId: site.id, recipientId: site.recipientId, siteClear: true, recipientPresent: true, loadAttached: which === 'source' ? bodyA.loadSnapshot().properties.phase === 'attached' : bodyB.loadSnapshot().properties.phase === 'attached', mechanismOpen: released?.event.outcome === 'separated', mechanismJammed: false, mechanismEventId: released?.eventId ?? '', receiptEventId: receiptEvent(which === 'source' ? 'station' : 'delivery', captured ? released?.eventId ?? '' : '', atMs), receiptContainerId: point.id }
  }
  profileA.createSession = (): VehicleSession => {
    const base = createA()
    return { ...base, linkObservation: linksA.observe, createPlant: () => plantA, createPayload: () => sourceCoordinator.port, missionAction(c) {
      const own = link.observe(c)
      if (blockingScenarios.includes(scenario)) {
        const standingAt = (placeM: SensorVector, withinM: number) => !!own && Math.hypot(own.positionM[0] - placeM[0], own.positionM[1] - placeM[1]) <= withinM && Math.hypot(...own.velocityMps) <= .15
        const { taskId, state } = c.mission, waitingSinceMs = faultInjection!.triggeredAtMs
        if (taskId === 'home' && state === 'running' && faultInjection!.anchoredAtMs === null) { faultInjection!.anchoredAtMs = c.nowMs; return 'pause' }
        if (taskId === 'home' && state === 'paused') return { replan: sourceWaitingMission(profileA.mission, scenario === 'source-blocks-route-in-flight' ? 'standby' : 'block', 'home') }
        if ((taskId === 'standby-start' || taskId === 'block-start') && state === 'paused') return 'resume'
        // It waits clear of the route, and is called into it once the receiver flies its delivery leg.
        sourceCalled ||= progressB?.mission.taskId === 'site' && progressB.mission.state === 'running'
        if (taskId === 'standby' && state === 'running') return standingAt(standbyM, spatial.acceptanceM) ? 'pause' : undefined
        // A new plan starts its leg at once. Resuming the old one would first settle at the waiting place again.
        if (taskId === 'standby' && state === 'paused') return sourceCalled ? { replan: sourceWaitingMission(profileA.mission, 'block', 'home-after-block') } : undefined
        if (taskId === 'block' && state === 'running' && waitingSinceMs === null && standingAt(blockingM, .15)) { faultInjection!.triggeredAtMs = c.nowMs; return 'pause' }
        return taskId === 'block' && state === 'paused' && c.nowMs - waitingSinceMs! >= cargoFleetSeparation.sourceBlockMs ? 'resume' : undefined
      }
      // A slow source is still flying when the receiver leaves, so its silence matters.
      if (scenario !== 'source-holds-after-delivery' && scenario !== 'source-silent-after-receiver-departs') return undefined
      if (faultInjection!.anchoredAtMs === null && c.mission.taskKind === 'return' && c.mission.state === 'running') { faultInjection!.anchoredAtMs = c.nowMs; if (scenario === 'source-holds-after-delivery') faultInjection!.triggeredAtMs = c.nowMs; return 'pause' }
      return c.mission.state === 'paused' && c.nowMs - faultInjection!.anchoredAtMs! >= cargoFleetSeparation.sourceHoldMs ? 'resume' : undefined
    }, renderMeasurement(state, atMs, reference) { const packet = base.renderMeasurement(state, atMs, reference); return { ...packet, values: { ...packet.values, ...releaseValues('source', atMs) } } } }
  }
  profileB.createSession = (): VehicleSession => {
    const base = createB()
    return { ...base, linkObservation: linksB.observe, createPlant: () => plantB, createPayload: () => receiverPort, missionAction(c) {
      link.deliver(c.nowMs, traffic)
      const own = ownCarrierState(c)
      if (!own) return undefined
      // Waiting on the pad costs nothing, so it leaves only once the way out is clear.
      const { taskId } = c.mission, grounded = c.measurement?.values.onSurface === true && !!departures[taskId]
      const legM = grounded ? departures[taskId] : waitingLegs[taskId]
      if (!legM) return undefined
      const action = traffic.decide({ ...own, enRoute: true, grounded, targetM: legM })
      if (action || rerouted || taskId !== (grounded ? 'depart' : 'site')) return action
      // The other carrier stands still in the way. Go round it, there and back, if there is room.
      const legs = traffic.wayRound(own, [finalApproachM, [receiverPadM[0], receiverPadM[1], -1]], { stillForMs: cargoFleetSeparation.rerouteAfterMs, marginM: cargoFleetSeparation.detourMarginM, areaRadiusM: profileB.mission.fence.radiusM - 1 })
      if (!legs) return undefined
      const [outM, backM] = legs as [SensorVector[], SensorVector[]]
      rerouted = true
      departures['detour-start'] = departures['detour-depart'] = waitingLegs['detour-start'] = outM[0]!
      outM.forEach((target, i) => { waitingLegs[`detour-out-${i + 1}`] = target })
      backM.slice(0, -1).forEach((target, i) => { waitingLegs[`detour-back-${i + 1}`] = target })
      return { replan: receiverDetour(outM, backM, grounded) }
    }, renderMeasurement(state, atMs, reference) {
      const packet = base.renderMeasurement(state, atMs, reference)
      const suppressReceipt = faultInjection?.scenario === 'intake-receipt-loss' && intakeEvidence !== null
      if (suppressReceipt) faultInjection!.triggeredAtMs ??= atMs
      const named = receiptEvent('intake', intakeEvidence?.eventId ?? '', atMs)
      const earlier = { atMs: 0, sourceEventId: named, outcome: 'attached', massKg: point.massKg }
      const evidence = suppressReceipt || named === '' ? null : { ...(intakeEvidence ?? earlier), eventId: named }
      return { ...packet, values: { ...packet.values, ...releaseValues('receiver', atMs), receiverId: 'carrier-b', stationReady: station?.snapshot().phase === 'ready', stationContainerId: point.id, stationSourceEventId: sourceRelease?.eventId ?? '',
        intakeAtMs: evidence?.atMs ?? -1, intakeEventId: evidence?.eventId ?? '', intakeSourceEventId: evidence?.sourceEventId ?? '', intakeOutcome: evidence?.outcome ?? '', intakeMassKg: evidence?.massKg ?? 0 } }
    } }
  }
  const a = createVehicleSimulationSession(profileA, { seconds: 180, neutralTailMs: 1000, scope: { bootId: 101n, sessionId: 201n } })
  const b = createVehicleSimulationSession(profileB, { seconds: 180, neutralTailMs: 1000, scope: { bootId: 102n, sessionId: 202n } })
  function changeOwner(next: Owner, nowMs: number) { transitions.push({ atMs: nowMs, from: physical.owner, to: next }); physical.owner = next }
  function totalMass() { return bodyA.loadSnapshot().properties.totalMassKg + bodyB.loadSnapshot().properties.totalMassKg + (station?.snapshot().ownedMassKg ?? 0) + (recipient?.snapshot().ownedMassKg ?? 0) + (loose?.snapshot().ownedMassKg ?? 0) }
  function sampleMass() { maximumMassErrorKg = Math.max(maximumMassErrorKg, Math.abs(totalMass() - 3.1)); massSamples++ }
  sampleMass()
  function advance(nowMs: number) {
    if (!progressA?.terminal) progressA = a.step(nowMs)
    const silent = scenario === 'source-silent-after-receiver-departs' && progressB?.mission.taskId === 'depart' && progressB.mission.state === 'running' && traffic.snapshot().events.some(event => event.action === 'resume')
    if (silent) faultInjection!.triggeredAtMs ??= nowMs
    link.send(nowMs, progressA, scenario === 'source-silent-after-receiver-departs' && faultInjection!.triggeredAtMs !== null)
    if (!progressB?.terminal) progressB = b.step(nowMs)
    const pa = bodyA.snapshot().positionM, pb = bodyB.snapshot().positionM, distanceM = Math.hypot(pa[0] - pb[0], pa[1] - pb[1])
    // Both rest at -0.1 m. A carrier on the ground is not one to keep clear of in the air.
    if (pa[2] < -.15 && pb[2] < -.15 && distanceM < (nearestFlying.distanceM ?? Infinity)) { nearestFlying.distanceM = distanceM; nearestFlying.atMs = nowMs }
    if (faultInjection?.scenario === 'source-kill-after-station-receipt' && faultInjection.anchoredAtMs === null) {
      const receipt = sourceCoordinator.snapshot().delivery
      if (receipt.outcome === 'received') faultInjection.anchoredAtMs = receipt.acknowledgedAtMs
    }
    if (faultInjection?.scenario === 'receiver-containment-breach-after-intake-receipt' && faultInjection.anchoredAtMs === null) {
      const receipt = intakeCoordinator.snapshot().custody
      if (receipt.outcome === 'received') faultInjection.anchoredAtMs = receipt.acknowledgedAtMs
    }
    if (station && station.snapshot().atMs < nowMs) station.step(nowMs)
    if (recipient && recipient.snapshot().atMs < nowMs) recipient.step(nowMs)
    if (loose && loose.snapshot().atMs < nowMs) loose.step(nowMs)
    if (commands.source && nowMs > commands.source.issuedAtMs) {
      const command = commands.source; commands.source = null
      if (physical.owner === 'source-body' && hasAuthority(progressA, command, nowMs, 101n, 201n)) {
        const event = bodyA.separateCarriedLoad(); sourceRelease = { atMs: nowMs, eventId: command.eventId, event }
        if (event.outcome === 'separated') {
          station = createCargoStationHandler({ atMs: nowMs, parcel: { id: point.id, ...event.parcel }, pickup: { centerM: stationSite.positionM, radiusM: stationSite.radiusM }, destinationM: bodyB.intakePoint().positionM, maxSpeedMps: .5, maxAccelerationMps2: 1 })
          changeOwner('station-actor', nowMs); sampleMass()
        }
      }
    }
    if (!operatorHold && station?.snapshot().phase === 'held' && sourceCoordinator.snapshot().delivery.outcome === 'received' && progressB?.mission.payload?.operation === 'material-receive' && hasAuthority(progressB, progressB.mission.payload, nowMs, 102n, 202n)) {
      station.start()
      if (faultInjection && ['receiver-navigation-loss-during-rail', 'receiver-pad-motion-during-rail'].includes(faultInjection.scenario)) faultInjection.anchoredAtMs ??= nowMs
    }
    if (station && ['falling', 'held', 'moving', 'ready'].includes(station.snapshot().phase) && progressB && (!progressB.hostAvailable || progressB.authority.state !== 'autonomous')) station.cancel()
    if (commands.intake && nowMs > commands.intake.issuedAtMs) {
      const grant = commands.intake; commands.intake = null
      if (physical.owner === 'station-actor' && station?.snapshot().phase === 'ready' && sourceRelease?.eventId === grant.sourceEventId && grant.receiverId === 'carrier-b' && grant.bootId === 102n && grant.sessionId === 202n && nowMs < grant.expiresAtMs
        && hasAuthority(progressB, grant.command, nowMs, grant.bootId, grant.sessionId) && progressB!.board.actuators.every(n => n === 0) && bodyB.snapshot().motorsN.every(n => n < .01)) {
        const departure = station.takeReadyParcel()
        if (departure.outcome === 'departed') {
          stationDeparture = departure
          const attachment = bodyB.attachParcel(departure.parcel)
          intake = { atMs: nowMs, grant, attachment, source: structuredClone(progressA!), receiver: structuredClone(progressB!) }
          intakeEvidence = { atMs: nowMs, eventId: grant.command.eventId, sourceEventId: grant.sourceEventId, outcome: attachment.outcome, massKg: attachment.outcome === 'attached' ? attachment.parcel.massKg : 0 }
          if (attachment.outcome === 'attached') { loose = null; changeOwner('receiver-body', nowMs); if (faultInjection && ['intake-receipt-loss', 'receiver-kill-after-intake'].includes(faultInjection.scenario)) faultInjection.anchoredAtMs = nowMs }
          else { loose = createCargoStationHandler({ atMs: nowMs, parcel: departure.parcel, pickup: { centerM: [3, 2, 0], radiusM: 2 }, destinationM: [3, 2, 0], maxSpeedMps: .5, maxAccelerationMps2: 1 }); changeOwner('loose-parcel', nowMs) }
          sampleMass()
        }
      }
    }
    if (commands.receiver && nowMs > commands.receiver.issuedAtMs) {
      const command = commands.receiver; commands.receiver = null
      if (physical.owner === 'receiver-body' && hasAuthority(progressB, command, nowMs, 102n, 202n)) {
        const event = bodyB.separateCarriedLoad(); finalRelease = { atMs: nowMs, eventId: command.eventId, event }
        if (event.outcome === 'separated') {
          recipient = createCargoStationHandler({ atMs: nowMs, parcel: { id: point.id, ...event.parcel }, pickup: { centerM: finalSite.positionM, radiusM: finalSite.radiusM }, destinationM: finalSite.positionM, maxSpeedMps: .5, maxAccelerationMps2: 1 })
          changeOwner('final-parcel-actor', nowMs); sampleMass()
        }
      }
    }
    if (nowMs % 20 === 0) sampleMass()
  }
  function close() {
    if (closed) return
    const interrupted = !terminal
    closed = true
    if (interrupted) { terminal = true; station?.cancel(); commands.intake = null }
    try { a.close() }
    finally {
      try { b.close() }
      finally {
        // Closing revokes the boards now. Keep the last observation/policy clocks
        // and physical point, but do not expose their previously powered output.
        if (interrupted) {
          const source = a.result(), receiver = b.result()
          if (progressA) progressA = { ...progressA, hostAvailable: false, terminal: true, board: source.board, authority: source.authority, mission: source.mission }
          if (progressB) progressB = { ...progressB, hostAvailable: false, terminal: true, board: receiver.board, authority: receiver.authority, mission: receiver.mission }
        }
      }
    }
  }
  function step(nowMs: number, ...extra: unknown[]) {
    if (closed || terminal) throw new Error('Cargo fleet session is closed')
    if (stepping) throw new Error('Cargo fleet session is already stepping')
    if (extra.length || !Number.isSafeInteger(nowMs) || nowMs !== nextAtMs || nowMs > 181000) throw new RangeError('cargo-fleet-clock')
    stepping = true
    try {
      currentAtMs = nowMs; advance(nowMs); nextAtMs += 4
      terminal = !!progressA?.terminal && !!progressB?.terminal
      return { atMs: nowMs, terminal }
    }
    catch (error) { close(); throw error }
    finally { stepping = false }
  }
  function snapshot() {
    return structuredClone({ atMs: currentAtMs, terminal, closed, source: progressA, receiver: progressB, station: station?.snapshot() ?? null, stationSourceEventId: sourceRelease?.eventId ?? null, intake: intakeCoordinator.snapshot(),
      ownership: { owner: physical.owner, totalMassKg: totalMass() }, operator: { contextId: operatorContextId, identityAuthenticated: false as const, lastSequence: operatorSequence, hold: operatorHold, events: operatorEvents } })
  }
  function decide(input: unknown, ...extra: unknown[]): { outcome: 'accepted' | 'refused', reason: string } {
    if (closed || terminal || stepping) return { outcome: 'refused', reason: 'session-unavailable' }
    let decision: Record<string, unknown>
    try {
      const fields = ['version', 'evidence', 'contextId', 'bootId', 'sessionId', 'sequence', 'issuedAtMs', 'reference', 'sourceEventId', 'action']
      if (extra.length || !input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== fields.length) throw new TypeError()
      decision = {}
      for (const key of fields) { const d = Object.getOwnPropertyDescriptor(input, key); if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw new TypeError(); decision[key] = d.value }
      if (decision.version !== 1 || decision.evidence !== 'modeled-cargo-transport-decision-v1' || typeof decision.contextId !== 'string' || decision.contextId.length > 80
        || typeof decision.bootId !== 'bigint' || typeof decision.sessionId !== 'bigint' || !Number.isSafeInteger(decision.sequence) || (decision.sequence as number) < 1 || (decision.sequence as number) > 32
        || !Number.isSafeInteger(decision.issuedAtMs) || (decision.issuedAtMs as number) < 0 || typeof decision.reference !== 'string' || decision.reference.length > 120
        || typeof decision.sourceEventId !== 'string' || decision.sourceEventId.length > 160 || !['cancel', 'resume'].includes(decision.action as string)) throw new TypeError()
    }
    catch { throw new TypeError('cargo-fleet-operator-declaration') }
    if (closed || terminal || stepping) return { outcome: 'refused', reason: 'session-unavailable' }
    if (decision.contextId !== operatorContextId || decision.bootId !== 102n || decision.sessionId !== 202n || decision.reference !== progressB?.reference || decision.sourceEventId !== sourceRelease?.eventId) return { outcome: 'refused', reason: 'operator-scope' }
    if (decision.issuedAtMs !== currentAtMs) return { outcome: 'refused', reason: 'operator-clock' }
    if (decision.sequence !== operatorSequence + 1 || operatorEvents.length >= 32) return { outcome: 'refused', reason: 'operator-sequence' }
    operatorSequence = decision.sequence as number
    const action = decision.action as 'cancel' | 'resume'
    const record = (outcome: 'accepted' | 'refused', reason: string) => { operatorEvents.push({ atMs: currentAtMs!, sequence: operatorSequence, action, outcome, reason }); return { outcome, reason } }
    if (physical.owner !== 'station-actor' || !station) return record('refused', 'parcel-not-at-station')
    if (action === 'cancel') {
      const result = station.cancel()
      if (result.outcome === 'refused') return record('refused', 'station-' + result.reason)
      commands.intake = null; operatorHold = true
      return record('accepted', 'transport-cancellation-requested')
    }
    const command = progressB?.mission.payload
    if (!operatorHold || !command || command.operation !== 'material-receive' || !hasAuthority(progressB, command, currentAtMs!, 102n, 202n) || sourceCoordinator.snapshot().delivery.outcome !== 'received') return record('refused', 'recovery-authority-unavailable')
    if (intakeCoordinator.snapshot().custody.grantedAtMs !== null) return record('refused', 'intake-already-attempted')
    const result = station.resume()
    if (result.outcome === 'refused') return record('refused', 'station-' + result.reason)
    operatorHold = false
    return record('accepted', 'transport-resumed')
  }
  /** What a checkpoint needs: the inputs so far, and everything observable that they led to. */
  function record() {
    if (closed || terminal || stepping || currentAtMs === null) throw new Error('Cargo fleet session has no active state')
    if (failures.length || receiptFault) throw new Error('A handover with a chosen fault cannot be saved')
    return structuredClone({ scenario, atMs: currentAtMs, contextId: operatorContextId, decisions: operatorEvents.map(({ atMs, sequence, action }) => ({ atMs, sequence, action })),
      state: { world: snapshot(), bodies: [bodyA.snapshot(), bodyB.snapshot()], loads: [bodyA.loadSnapshot(), bodyB.loadSnapshot()], places: [recipient?.snapshot() ?? null, loose?.snapshot() ?? null], custody: [sourceCoordinator.snapshot(), deliveryCoordinator.snapshot()],
        links: [linksA.snapshot(), linksB.snapshot()], traffic: traffic.snapshot(), reports: link.counts(), nearestFlying, faultInjection, transitions, maximumMassErrorKg, massSamples } })
  }
  function result() {
    if (!terminal) throw new Error('Cargo fleet session is still active')
    const sourceRun = a.result(), receiverRun = b.result(), sourceDelivery = sourceCoordinator.snapshot().delivery, receiverDelivery = deliveryCoordinator.snapshot().delivery, receiverIntake = intakeCoordinator.snapshot()
    const completed = sourceRun.status === 'completed' && receiverRun.status === 'completed' && sourceDelivery.outcome === 'received' && receiverIntake.custody.outcome === 'received' && receiverDelivery.outcome === 'received' && physical.owner === 'final-parcel-actor' && recipient?.snapshot().phase === 'held' && maximumMassErrorKg < 1e-12 && (nearestFlying.distanceM ?? Infinity) >= cargoFleetSeparation.protectedM
    return { version: 1 as const, evidence: 'owned-cargo-fleet-simulation' as const, scenario, faultInjection: structuredClone(faultInjection), carrierFailures: structuredClone(failures), receiptFault, endedAtMs: currentAtMs!, physicalFlightEnabled: false as const, boardOutputsInhibited: true as const, identityAuthenticated: false as const, status: completed ? 'completed' as const : 'unqualified' as const,
      source: { links: linksA.snapshot(), linkEvents: linksA.events(), initialLoad: structuredClone(initialA), finalLoad: bodyA.loadSnapshot(), runtime: sourceRun, delivery: sourceDelivery }, receiver: { links: linksB.snapshot(), linkEvents: linksB.events(), initialLoad: structuredClone(initialB), finalLoad: bodyB.loadSnapshot(), runtime: receiverRun, intake: receiverIntake, delivery: receiverDelivery },
      separation: { protectedM: cargoFleetSeparation.protectedM, nearestFlying: { ...nearestFlying }, reports: link.counts(), traffic: traffic.snapshot() }, transfer: structuredClone({ sourceRelease, stationDeparture, intake, finalRelease }), station: station?.snapshot() ?? null, recipient: recipient?.snapshot() ?? null, loose: loose?.snapshot() ?? null, ownership: { owner: physical.owner, initialMassKg: 3.1, finalMassKg: totalMass(), maximumMassErrorKg, samples: massSamples, transitions: structuredClone(transitions) }, ...(operatorEvents.length ? { operator: { contextId: operatorContextId, identityAuthenticated: false as const, events: structuredClone(operatorEvents) } } : {}) }
  }
  return { step, snapshot, decide, record, result, close }
}

function runToEnd(world: ReturnType<typeof openCargoFleetWorld>) {
  try {
    for (let nowMs = 0; ; nowMs += 4) if (world.step(nowMs).terminal) return world.result()
  }
  finally { world.close() }
}
/** Finite one-shot facade over the same retained shared world. */
export function simulateCargoFleet(input: unknown = {}, ...extra: unknown[]) {
  return runToEnd(createCargoFleetSession(input, ...extra))
}
/** The nominal handover with one carrier failing at a chosen moment. It runs to the end and cannot be saved halfway. */
export function simulateCargoFleetFailure(input: unknown, ...extra: unknown[]) {
  if (extra.length) throw new TypeError('cargo-fleet-failure')
  return runToEnd(openCargoFleetWorld('nominal', crypto.randomUUID(), { failures: [captureFailure(input)], receipt: null }))
}
/** The nominal handover with one receipt late, foreign or replayed. It runs to the end and cannot be saved halfway. */
export function simulateCargoFleetReceipt(input: unknown, ...extra: unknown[]) {
  if (extra.length) throw new TypeError('cargo-fleet-receipt')
  return runToEnd(openCargoFleetWorld('nominal', crypto.randomUUID(), { failures: [], receipt: captureReceiptFault(input) }))
}
/** The nominal handover with up to two carrier failures and one spoiled receipt together. It cannot be saved halfway. */
export function simulateCargoFleetFaults(input: unknown, ...extra: unknown[]) {
  if (extra.length) throw new TypeError('cargo-fleet-faults')
  return runToEnd(openCargoFleetWorld('nominal', crypto.randomUUID(), captureFaults(input)))
}

/** Compact actual observations for Buddy/standalone output; never serialize the full runtime journal. */
export function cargoFleetSummary(run: ReturnType<typeof simulateCargoFleet>) {
  function vehicle(runtime: typeof run.source.runtime) {
    const power = runtime.trace.plan.power, usableWh = power.availableWh * (1 - power.reservePercent / 100)
    return { scope: { bootId: String(runtime.board.bootId), sessionId: String(runtime.authority.sessionId) }, status: runtime.status, fault: runtime.fault, missionState: runtime.mission.state, missionReason: runtime.mission.reason, payloadFailure: runtime.mission.payloadFailure ?? null, ...(runtime.mission.revision ? { revision: runtime.mission.revision } : {}),
      finalPositionM: runtime.finalTruthPositionM, sensors: runtime.navigationEvidence.observedSensors, board: { physicalActuationEnabled: runtime.board.physicalActuationEnabled, actuators: runtime.board.actuators, fault: runtime.board.fault, expiresAtMs: runtime.board.expiresAtMs },
      energy: { evidence: 'declared-mission-power-budget', measured: false, electricalModel: false, availableWh: power.availableWh, maxW: power.maxW, reservePercent: power.reservePercent, worstCaseMs: runtime.budget.worstCaseMs, requiredWh: runtime.budget.requiredWh, marginAboveReserveWh: usableWh - runtime.budget.requiredWh } }
  }
  const capturedIntake = run.transfer.intake, attachment = capturedIntake?.attachment
  const release = (event: typeof run.transfer.sourceRelease) => event ? { atMs: event.atMs, eventId: event.eventId, outcome: event.event.outcome } : null
  return { version: run.version, evidence: run.evidence, scenario: run.scenario, status: run.status, physicalFlightEnabled: run.physicalFlightEnabled, boardOutputsInhibited: run.boardOutputsInhibited, identityAuthenticated: run.identityAuthenticated,
    faultInjection: run.faultInjection, ...(run.carrierFailures.length ? { carrierFailures: run.carrierFailures } : {}), ...(run.receiptFault ? { receiptFault: run.receiptFault } : {}), source: { links: run.source.links, linkEvents: run.source.linkEvents, ...vehicle(run.source.runtime), initialLoad: run.source.initialLoad.properties, finalLoad: run.source.finalLoad.properties, delivery: run.source.delivery },
    receiver: { links: run.receiver.links, linkEvents: run.receiver.linkEvents, ...vehicle(run.receiver.runtime), initialLoad: run.receiver.initialLoad.properties, finalLoad: run.receiver.finalLoad.properties, intake: run.receiver.intake.custody, delivery: run.receiver.delivery },
    transfer: { sourceRelease: release(run.transfer.sourceRelease), stationDeparture: run.transfer.stationDeparture, intake: capturedIntake ? { atMs: capturedIntake.atMs, outcome: attachment!.outcome, eventId: capturedIntake.grant.command.eventId, sourceEventId: capturedIntake.grant.sourceEventId,
      receiverScope: { bootId: String(capturedIntake.receiver.authority.bootId), sessionId: String(capturedIntake.receiver.authority.sessionId), epoch: capturedIntake.receiver.authority.epoch, reference: capturedIntake.receiver.reference, policyAtMs: capturedIntake.receiver.policyAtMs },
      massBeforeKg: attachment!.outcome === 'attached' ? attachment!.before.properties.totalMassKg : null, massAfterKg: attachment!.outcome === 'attached' ? attachment!.after.properties.totalMassKg : null } : null, finalRelease: release(run.transfer.finalRelease) },
    separation: { protectedM: run.separation.protectedM, nearestFlying: run.separation.nearestFlying, reports: run.separation.reports, state: run.separation.traffic.state, actions: run.separation.traffic.events.filter(event => event.action !== null).map(({ atMs, state, action }) => ({ atMs, state, action })) },
    station: run.station, recipient: run.recipient, loose: run.loose, ownership: run.ownership, ...(run.operator ? { operator: run.operator } : {}) }
}
