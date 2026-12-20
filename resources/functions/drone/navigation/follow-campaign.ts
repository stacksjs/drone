import type { ImuMeasurement, SensorVector } from '../sensors/types'
import type { Motors } from '../controls/model'
import type { NavigationDecision, NavigationIntent, NavigationTarget } from './navigator'
import type { NavigationMap, NavigationPose } from './perception'
import { createSimulatedMultirotorController } from '../controls/controller'
import { createRigidBody } from '../controls/physics'
import { createPhysicsSensorFeed } from '../controls/sensors'
import { createEstimator } from '../estimation/estimator'
import { observeMission } from '../missions/engine'
import { createNavigator } from './navigator'
import { detectNavigationMap } from './perception'
import { createNavigationSensorFeed } from './sensors'

/**
 * Long selected-person follow and orbit campaigns on the owned physics, estimator, controller, range
 * perception and navigator. People walk declared paths and appear both as tracker observations and as
 * range obstacles. The tracker reports one metric position per track every 100 ms, 100 ms late, with
 * seeded noise. Two declared tracker failures are modeled: an occlusion that drops the selected track,
 * and an identity swap when two people pass within `swapDistanceM`.
 *
 * Authority, board and mission engine are not exercised; the navigator's own selected-target, range,
 * braking and coverage checks are. A blocked decision holds the last commanded position, and because
 * every navigator block latches, following resumes only when the operator re-engages explicitly with a
 * new navigator and the same or a newly selected target.
 */
export const followCampaignScenarios = ['follow-walk', 'orbit-walk', 'occlusion', 'crossing'] as const
export type FollowCampaignScenario = typeof followCampaignScenarios[number]

export const followCampaignModel = Object.freeze({
  walkSpeedMps: 0.4,
  orbitWalkSpeedMps: 0.15,
  personRadiusM: 0.3,
  trackerPeriodMs: 100,
  trackerLatencyMs: 100,
  trackerNoiseM: 0.05,
  swapDistanceM: 0.4,
  takeoffMs: 6000,
  personHeightM: 1.8,
  /** Above head height, so a person walking under a holding vehicle keeps vertical separation. */
  clearanceM: 3,
  /** Behind the person by more than the planner's inflated margin around them, about 2.1 m. */
  followOffsetM: Object.freeze([-3, 0, 0] as const),
  orbit: Object.freeze({ radiusM: 2.5, radiansPerSecond: 0.15 }),
  occlusion: Object.freeze({ fromMs: 60000, toMs: 63000 }),
  /** A navigator block latches; the operator re-engages explicitly this long after the cause clears. */
  reengageAfterMs: 2000,
  /** Midway along person A's first northward leg of the second lap, at (5, 0). */
  crossingAtMs: 69500,
  reselectAtMs: 77500,
})

/**
 * Selected-target guard between the tracker and the navigator. It withholds the selected track, so
 * the navigator holds, when another track comes within `ambiguityM` of it, or when the selected track
 * jumps further than `maxSpeedMps` allows since its last accepted report plus `noiseM`. Ambiguity
 * latches until an explicit operator reselection, so an identity swap is never followed silently.
 */
export const selectedTargetGuardPolicy = Object.freeze({ ambiguityM: 1, maxSpeedMps: 2, noiseM: 0.3 })

export function createSelectedTargetGuard(policy = selectedTargetGuardPolicy) {
  let selectedId: string | null = null, last: { positionM: SensorVector, atMs: number } | null = null, latched: string | null = null
  return {
    select(id: string) { selectedId = id; last = null; latched = null },
    get selectedId() { return selectedId },
    get latched() { return latched },
    /** Returns the selected track, or the reason it is withheld. */
    admit(tracks: readonly { id: string, positionM: SensorVector, capturedAtMs: number }[]): { track: { id: string, positionM: SensorVector, capturedAtMs: number } | null, reason: string } {
      if (selectedId === null) return { track: null, reason: 'no-selection' }
      if (latched) return { track: null, reason: latched }
      const track = tracks.find(t => t.id === selectedId)
      if (!track) return { track: null, reason: 'selected-track-missing' }
      if (tracks.some(t => t.id !== selectedId && Math.hypot(t.positionM[0] - track.positionM[0], t.positionM[1] - track.positionM[1]) < policy.ambiguityM)) {
        latched = 'selected-track-ambiguous'
        return { track: null, reason: latched }
      }
      if (last && track.capturedAtMs > last.atMs) {
        const jump = Math.hypot(track.positionM[0] - last.positionM[0], track.positionM[1] - last.positionM[1])
        if (jump > policy.maxSpeedMps * (track.capturedAtMs - last.atMs) / 1000 + policy.noiseM) return { track: null, reason: 'selected-track-jump' }
      }
      last = { positionM: [...track.positionM] as SensorVector, atMs: track.capturedAtMs }
      return { track, reason: 'admitted' }
    },
  }
}

/** Position along a closed polyline walked at a speed, with a pause at each corner. */
function walkLoop(corners: readonly (readonly [number, number])[], speedMps: number, pauseS: number, startS = 0) {
  const legs = corners.map((c, i) => { const n = corners[(i + 1) % corners.length]!; return { from: c, to: n, lengthM: Math.hypot(n[0] - c[0], n[1] - c[1]) } })
  const cycleS = legs.reduce((s, l) => s + l.lengthM / speedMps + pauseS, 0)
  return (tS: number): SensorVector => {
    let t = (Math.max(0, tS - startS)) % cycleS
    for (const leg of legs) {
      const walk = leg.lengthM / speedMps
      if (t <= walk) { const f = t / walk; return [leg.from[0] + f * (leg.to[0] - leg.from[0]), leg.from[1] + f * (leg.to[1] - leg.from[1]), 0] }
      t -= walk
      if (t <= pauseS) return [leg.to[0], leg.to[1], 0]
      t -= pauseS
    }
    return [corners[0]![0], corners[0]![1], 0]
  }
}

function seededNoise(seed: number) {
  let state = seed >>> 0
  const uniform = () => { state = (state + 0x6D2B79F5) >>> 0; let t = state; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
  return () => Math.sqrt(-2 * Math.log(Math.max(1e-12, uniform()))) * Math.cos(2 * Math.PI * uniform())
}

export function runFollowCampaign(options: { scenario?: FollowCampaignScenario, seconds?: number, identityGuard?: boolean, seed?: number } = {}) {
  const scenario = options.scenario ?? 'follow-walk', seconds = options.seconds ?? 240, guarded = options.identityGuard ?? true, seed = options.seed ?? 1
  if (!followCampaignScenarios.includes(scenario) || !Number.isInteger(seconds) || seconds < 30 || seconds > 600 || typeof guarded !== 'boolean' || !Number.isSafeInteger(seed) || seed < 0) throw new RangeError('Invalid follow campaign: known scenario, 30..600 s, boolean guard, non-negative seed')
  const k = followCampaignModel, orbit = scenario === 'orbit-walk'
  // Person A walks a 6 by 4 m loop with corner pauses; the orbit case walks it slowly.
  const personA = walkLoop([[2, 0], [8, 0], [8, 4], [2, 4]], orbit ? k.orbitWalkSpeedMps : k.walkSpeedMps, 3)
  // Person B is in the scene for 24 s, walking east across A's northward path and meeting A at the crossing time.
  const meet = personA(k.crossingAtMs / 1000), crossingS = k.crossingAtMs / 1000
  const personB = (tS: number): SensorVector => [meet[0], meet[1] + k.walkSpeedMps * (tS - crossingS), 0]
  const present = (tS: number) => scenario === 'crossing' && Math.abs(tS - crossingS) <= 12
  const people = (tS: number) => present(tS) ? [{ id: 'person-a', positionM: personA(tS) }, { id: 'person-b', positionM: personB(tS) }] : [{ id: 'person-a', positionM: personA(tS) }]

  const body = createRigidBody({ positionM: [0, 0, 0] })
  const feed = createPhysicsSensorFeed(0), rangeFeed = createNavigationSensorFeed(60)
  const estimator = createEstimator({ origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, gravityCorrection: 'initialization-only' })
  const controller = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north' })
  let navigator = createNavigator({ fenceRadiusM: 15, minDownM: -6 }), reengagements = 0
  const reengage = () => { navigator = createNavigator({ fenceRadiusM: 15, minDownM: -6 }); reengagements++ }
  const guard = createSelectedTargetGuard()
  guard.select('person-a')
  const noise = seededNoise(seed)
  type SelectedIntent = Extract<NavigationIntent, { mode: 'follow' | 'orbit' }>
  let intent: SelectedIntent = orbit
    ? { mode: 'orbit', targetId: 'person-a', radiusM: k.orbit.radiusM, radiansPerSecond: k.orbit.radiansPerSecond, phaseRad: Math.PI, startedAtMs: k.takeoffMs, clearanceM: k.clearanceM }
    : { mode: 'follow', targetId: 'person-a', offsetM: [...k.followOffsetM] as SensorVector, clearanceM: k.clearanceM }
  let truth = body.snapshot(), estimate = estimator.snapshot(0), sensors = feed.advanceTo(0), command: Motors = [0, 0, 0, 0]
  let map: NavigationMap | null = null, lastRangeSequence = 0, swapped = false
  let holdM: SensorVector = [0, 0, -k.clearanceM], decision: NavigationDecision | null = null
  const reports: { capturedAtMs: number, tracks: { id: string, positionM: SensorVector, capturedAtMs: number }[] }[] = []
  let delivered: { id: string, positionM: SensorVector, capturedAtMs: number }[] = []
  const reasons = new Map<string, number>(), blocks: { atMs: number, reason: string }[] = []
  let navigatingMs = 0, wrongPersonMs = 0, minPersonClearanceM = Infinity, lastReason = ''
  const errors: number[] = []
  let resumeAtMs = k.takeoffMs + 10000
  for (let nowMs = 0; nowMs <= seconds * 1000; nowMs += 4) {
    const tS = nowMs / 1000
    if (nowMs > 0) truth = body.step(command, 0.004)
    feed.capture(truth, nowMs)
    sensors = feed.advanceTo(nowMs)
    estimate = estimator.update(sensors)
    const now = people(tS)
    // Separation from a person is horizontal outside their radius, or vertical above their head.
    if (nowMs > k.takeoffMs) for (const p of now) minPersonClearanceM = Math.min(minPersonClearanceM, Math.max(Math.hypot(truth.positionM[0] - p.positionM[0], truth.positionM[1] - p.positionM[1]) - k.personRadiusM, -truth.positionM[2] - k.personHeightM))
    if (estimate.localPosition && estimate.attitude && estimate.health.tilt && estimate.health.localPosition) {
      const pose: NavigationPose = { reference: `${estimate.bootId}:${Object.values(estimate.resets).join(',')}`, atMs: nowMs, positionM: [...estimate.localPosition.positionM] as SensorVector, quaternionWxyz: [...estimate.attitude.quaternionWxyz], positionSigmaM: 0.02 }
      rangeFeed.capture(nowMs, truth, pose, { obstacles: now.map(p => ({ id: p.id, northM: p.positionM[0], eastM: p.positionM[1], radiusM: k.personRadiusM })), groundNorthSlope: 0, landingM: [40, 40, 0] })
    }
    const packet = rangeFeed.advanceTo(nowMs)
    if (packet && packet.packet.sequence !== lastRangeSequence) {
      lastRangeSequence = packet.packet.sequence
      try { map = detectNavigationMap(packet.packet, packet.pose) }
      catch { map = null }
    }
    // Tracker: capture every period, deliver one latency later.
    if (nowMs % k.trackerPeriodMs === 0) {
      const occluded = scenario === 'occlusion' && nowMs >= k.occlusion.fromMs && nowMs < k.occlusion.toMs
      if (now.length === 2 && !swapped && Math.hypot(now[0]!.positionM[0] - now[1]!.positionM[0], now[0]!.positionM[1] - now[1]!.positionM[1]) < k.swapDistanceM) swapped = true
      const tracks = now.filter(p => !(occluded && p.id === 'person-a')).map(p => ({ id: swapped ? (p.id === 'person-a' ? 'person-b' : 'person-a') : p.id, positionM: [p.positionM[0] + k.trackerNoiseM * noise(), p.positionM[1] + k.trackerNoiseM * noise(), 0] as SensorVector, capturedAtMs: nowMs }))
      reports.push({ capturedAtMs: nowMs, tracks })
    }
    while (reports[0] && reports[0].capturedAtMs + k.trackerLatencyMs <= nowMs) delivered = reports.shift()!.tracks
    if (nowMs % 20 !== 0) continue
    // The operator reselects explicitly after a crossing, choosing the track that is truly person A.
    if (scenario === 'crossing' && nowMs === k.reselectAtMs && guarded) {
      const id = swapped ? 'person-b' : 'person-a'
      guard.select(id)
      intent = { ...intent, targetId: id }
      reengage()
      resumeAtMs = nowMs + 10000
    }
    if (scenario === 'occlusion' && nowMs === k.occlusion.toMs + k.reengageAfterMs) {
      reengage()
      resumeAtMs = nowMs + 10000
    }
    let target: NavigationTarget | undefined
    const selected = guarded ? guard.admit(delivered) : { track: delivered.find(t => t.id === intent.targetId) ?? null, reason: 'unguarded' }
    if (selected.track) target = { id: selected.track.id, reference: `${estimate.bootId}:${Object.values(estimate.resets).join(',')}`, positionM: [...selected.track.positionM] as SensorVector, capturedAtMs: selected.track.capturedAtMs, validUntilMs: selected.track.capturedAtMs + 200 }
    if (nowMs >= k.takeoffMs) {
      const o = observeMission({ estimate, authority: 'autonomous', batteryPercent: 100, onGround: truth.groundContact })
      decision = navigator.step(o, map, intent, target)
      const reason = decision.state === 'navigating' ? 'navigating' : `${decision.reason}${selected.track ? '' : `:${selected.reason}`}`
      reasons.set(reason, (reasons.get(reason) ?? 0) + 20)
      if (reason !== lastReason) { blocks.push({ atMs: nowMs, reason }); lastReason = reason }
      if (decision.state === 'navigating' && decision.targetM) {
        holdM = [...decision.targetM] as SensorVector
        navigatingMs += 20
        // Error against the truly selected person's goal, once the follow has settled.
        const a = personA(tS), goal = a.map((n, i) => n + k.followOffsetM[i]!)
        // Follow error is to the offset goal; orbit error is radial, from the orbit circle.
        if (nowMs >= resumeAtMs) errors.push(orbit ? Math.abs(Math.hypot(truth.positionM[0] - a[0], truth.positionM[1] - a[1]) - k.orbit.radiusM) : Math.hypot(truth.positionM[0] - goal[0]!, truth.positionM[1] - goal[1]!))
        if (present(tS)) {
          const b = personB(tS), toA = Math.hypot(truth.positionM[0] - a[0] - k.followOffsetM[0], truth.positionM[1] - a[1] - k.followOffsetM[1]), toB = Math.hypot(truth.positionM[0] - b[0] - k.followOffsetM[0], truth.positionM[1] - b[1] - k.followOffsetM[1])
          if (toB + 1 < toA) wrongPersonMs += 20
        }
      }
      else if (decision.state !== 'navigating' && nowMs >= resumeAtMs) resumeAtMs = Number.POSITIVE_INFINITY
      if (decision.state === 'navigating' && resumeAtMs === Number.POSITIVE_INFINITY) resumeAtMs = nowMs + 10000
    }
    const imu = sensors.sensors.find(s => s.kind === 'imu')?.observation
    const output = controller.step({ kind: 'simulation', enabled: true, nowMs, estimate, angularRateRadS: (imu?.value as ImuMeasurement | undefined)?.angularRateRadS ?? [0, 0, 0], rateCapturedAtMs: imu?.estimatedCaptureMs ?? -Infinity, target: { positionM: holdM, yawRad: 0, issuedAtMs: nowMs } })
    command = output.motorsN
  }
  const sorted = [...errors].sort((x, y) => x - y), at = (q: number) => sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]! : null
  return {
    evidence: 'owned-follow-campaign-simulation' as const, physicalFlightEnabled: false as const, scenario, seconds, identityGuard: guarded, seed,
    model: followCampaignModel, guardPolicy: selectedTargetGuardPolicy,
    tracker: { reengagements, swapped, finalSelection: guarded ? guard.selectedId : intent.targetId, latched: guarded ? guard.latched : null },
    metrics: {
      navigatingS: navigatingMs / 1000, wrongPersonS: wrongPersonMs / 1000, minPersonClearanceM,
      followErrorM: sorted.length ? { median: at(0.5), p95: at(0.95), max: sorted.at(-1)! } : null,
      decisionSeconds: Object.fromEntries([...reasons].map(([reason, ms]) => [reason, ms / 1000])),
    },
    transitions: blocks,
    finalTruthPositionM: [...truth.positionM],
  }
}
