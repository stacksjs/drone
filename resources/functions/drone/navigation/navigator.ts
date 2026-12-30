import type { SensorVector } from '../sensors/types'
import type { MissionObservation } from '../missions/engine'
import { validVector } from '../controls/model'
import type { NavigationMap } from './perception'
import { terrainDownAt, validateNavigationMap } from './perception'
import { navigationEnvelope, navigationPolicy, navigationSegmentClear, planNavigationPath } from './planner'
import type { TerrainGrid } from './terrain'
import { planTerrainFollowing, terrainGridHighestDownValidated, validateTerrainGrid } from './terrain'
/**
 * Declared gridded terrain for route altitude. When set, every replanned route is resampled every
 * `sampleM` and given the grade-limited terrain-following profile: it keeps the intent clearance above
 * the highest ground within `footprintM` of the path. Landing keeps the planar map terrain checks.
 */
export interface NavigatorTerrain { grid: TerrainGrid, footprintM: number, maximumGrade: number }
export const navigatorTerrainSampleM = 0.5
export type NavigationIntent =
  | { mode: 'route', goalM: SensorVector, clearanceM: number }
  | { mode: 'rtl', goalM: SensorVector, clearanceM: number }
  | { mode: 'land', siteId: string, expectedM: SensorVector }
  | { mode: 'follow', targetId: string, offsetM: SensorVector, clearanceM: number }
  | { mode: 'orbit', targetId: string, radiusM: number, radiansPerSecond: number, phaseRad: number, startedAtMs: number, clearanceM: number }
export interface NavigationTarget { id: string, reference: string, positionM: SensorVector, capturedAtMs: number, validUntilMs?: number }
export interface NavigationDecision {
  state: 'navigating' | 'blocked' | 'released'
  reason: string
  targetM: SensorVector | null
  route: SensorVector[]
  marginM: number | null
  perceptionAgeMs: number | null
  mode: NavigationIntent['mode']
  replans: number
  physicalFlightEnabled: false
}
/** Metric selected-target intents only. Image boxes never enter this interface. */
export function navigationGoal(intent: NavigationIntent, o: MissionObservation, map: NavigationMap, target?: NavigationTarget): SensorVector {
  validateNavigationMap(map)
  if (!intent || !['route', 'rtl', 'land', 'follow', 'orbit'].includes(intent.mode)) throw new TypeError('Invalid navigation intent')
  let goal: SensorVector
  if (intent.mode === 'land') {
    if (!validVector(intent.expectedM) || !map.landing || intent.siteId !== map.landing.id || map.uncertaintyM > 0.1 || Math.hypot(...map.landing.positionM.map((n, i) => n - intent.expectedM[i]!)) > 0.18 || Math.hypot(map.terrain.northSlope, map.terrain.eastSlope) > 0.07) throw new TypeError('Selected landing site unavailable or inconsistent')
    const landingGoal: SensorVector = [...map.landing.positionM]
    landingGoal[2] = Math.min(0, landingGoal[2])
    return landingGoal
  }
  if (!Number.isFinite(intent.clearanceM) || intent.clearanceM < 0.8 || intent.clearanceM > 4) throw new RangeError('Invalid terrain clearance')
  if (intent.mode === 'route' || intent.mode === 'rtl') {
    if (!validVector(intent.goalM)) throw new TypeError('Invalid navigation goal')
    goal = [...intent.goalM]
  }
  else {
    if (typeof intent.targetId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(intent.targetId) || !target || target.id !== intent.targetId || target.reference !== o.reference || !validVector(target.positionM) || !Number.isFinite(target.capturedAtMs) || target.capturedAtMs > o.nowMs || o.nowMs - target.capturedAtMs > 200) throw new TypeError('Selected navigation target lost')
    const validUntilMs = 'validUntilMs' in target ? target.validUntilMs : target.capturedAtMs + 200
    if (typeof validUntilMs !== 'number' || !Number.isFinite(validUntilMs) || validUntilMs < target.capturedAtMs || validUntilMs > Math.min(Number.MAX_SAFE_INTEGER, target.capturedAtMs + 200) || o.nowMs > validUntilMs) throw new TypeError('Selected navigation target lost')
    if (intent.mode === 'follow') {
      if (!validVector(intent.offsetM) || Math.hypot(...intent.offsetM) < 1 || Math.hypot(...intent.offsetM) > 5) throw new RangeError('Invalid selected-target offset')
      goal = target.positionM.map((n, i) => n + intent.offsetM[i]!) as SensorVector
    }
    else {
      if (!Number.isFinite(intent.radiusM) || intent.radiusM < 1 || intent.radiusM > 4 || !Number.isFinite(intent.radiansPerSecond) || Math.abs(intent.radiansPerSecond) > 0.6 / intent.radiusM || !Number.isFinite(intent.phaseRad) || Math.abs(intent.phaseRad) > Math.PI || !Number.isFinite(intent.startedAtMs) || intent.startedAtMs < 0 || intent.startedAtMs > o.nowMs) throw new RangeError('Invalid orbit geometry or speed')
      const angle = intent.phaseRad + (o.nowMs - intent.startedAtMs) / 1000 * intent.radiansPerSecond
      goal = [target.positionM[0] + intent.radiusM * Math.cos(angle), target.positionM[1] + intent.radiusM * Math.sin(angle), target.positionM[2]]
    }
  }
  // Explicit terrain-clearance mode. The flat-plane mission remains the high-level acceptance reference.
  goal[2] = terrainDownAt(map, goal) - intent.clearanceM
  return goal
}
export function createNavigator(input: { fenceRadiusM: number, minDownM: number, terrain?: NavigatorTerrain }) {
  if (!Number.isFinite(input.fenceRadiusM) || input.fenceRadiusM < 1 || input.fenceRadiusM > 19 || !Number.isFinite(input.minDownM) || input.minDownM < -9.5 || input.minDownM > -0.5) throw new RangeError('Invalid navigation fence')
  const options = { fenceRadiusM: input.fenceRadiusM, minDownM: input.minDownM }
  const terrain = input.terrain === undefined ? null : structuredClone(input.terrain)
  if (terrain) {
    validateTerrainGrid(terrain.grid)
    if (!Number.isFinite(terrain.footprintM) || terrain.footprintM < navigatorTerrainSampleM / 2 || terrain.footprintM > 5 || !Number.isFinite(terrain.maximumGrade) || terrain.maximumGrade < 0.05 || terrain.maximumGrade > 1) throw new RangeError('Invalid navigation terrain: 0.25..5 m footprint and 0.05..1 grade')
  }
  /** Terrain-following altitudes along a planned route, kept inside the fence's height band. */
  function followTerrain(points: SensorVector[], clearanceM: number): SensorVector[] | 'unmapped' | 'ceiling' {
    let profile
    try { profile = planTerrainFollowing(terrain!.grid, points.map(p => [p[0], p[1]] as [number, number]), { clearanceM, footprintM: terrain!.footprintM, sampleM: navigatorTerrainSampleM, maximumGrade: terrain!.maximumGrade }) }
    catch { return 'unmapped' }
    // Ground below the origin plane cannot pull a route under it; the minimum of two grade-limited profiles stays grade-limited.
    const route = profile.samples.map(sample => [sample.positionM[0], sample.positionM[1], Math.min(0, sample.positionM[2])] as SensorVector)
    return route.some(p => p[2] < options.minDownM) ? 'ceiling' : route
  }
  let lastCapturedAt = -1
  let originLat: number | null = null
  let originLon: number | null = null
  let originAlt: number | null = null
  let lastNow: number | null = null
  let reference: string | null = null
  let sequence = 0
  let lastMap: NavigationMap | null = null
  let signature: string | null = null
  let fault: string | null = null
  let plannedAt = -Infinity
  let route: SensorVector[] = []
  let command: SensorVector | null = null
  let previousGoal: SensorVector | null = null
  let replans = 0
  return {
    step(o: MissionObservation, map: NavigationMap | null, intent: NavigationIntent, target?: NavigationTarget): NavigationDecision {
      const blocked = (reason: string): NavigationDecision => { fault ??= reason; command = null; route = []; return { state: 'blocked', reason: fault, targetM: null, route: [], marginM: null, perceptionAgeMs: null, mode: intent?.mode, replans, physicalFlightEnabled: false } }
      if (fault) return blocked(fault)
      if (!o || o.kind !== 'simulation' || !Number.isFinite(o.nowMs) || o.nowMs < 0 || (lastNow !== null && (o.nowMs <= lastNow || o.nowMs - lastNow > navigationPolicy.schedulerGapMs))) return blocked('navigation-clock-or-schedule')
      const dt = lastNow === null ? 0 : o.nowMs - lastNow
      lastNow = o.nowMs
      if (!o.healthy || !validVector(o.positionM) || !validVector(o.velocityMps) || o.authority !== 'autonomous') return blocked('navigation-position-or-authority')
      if (reference !== null && reference !== o.reference) return blocked('navigation-reference-changed')
      reference = o.reference
      const origin = o.origin
      if (!origin || !Number.isFinite(origin.latitudeDeg) || !Number.isFinite(origin.longitudeDeg) || !Number.isFinite(origin.ellipsoidHeightM)) return blocked('navigation-origin-changed')
      if (originLat !== null && (origin.latitudeDeg !== originLat || origin.longitudeDeg !== originLon || origin.ellipsoidHeightM !== originAlt)) return blocked('navigation-origin-changed')
      originLat = origin.latitudeDeg; originLon = origin.longitudeDeg; originAlt = origin.ellipsoidHeightM
      if (!map) return blocked('navigation-range-missing')
      try { validateNavigationMap(map) }
      catch { return blocked('navigation-range-invalid') }
      const ageMs = o.nowMs - map.capturedAtMs + map.clockUncertaintyMs
      if (map.reference !== reference || map.capturedAtMs > o.nowMs || map.receivedAtMs > o.nowMs || ageMs < 0 || ageMs > navigationPolicy.maxRangeAgeMs || map.sequence < sequence || (map.sequence > sequence && map.capturedAtMs <= lastCapturedAt)) return blocked('navigation-range-stale-or-replayed')
      if (map.sequence === sequence) {
        signature ??= JSON.stringify(lastMap)
        if (JSON.stringify(map) !== signature) return blocked('navigation-range-stale-or-replayed')
      }
      else {
        sequence = map.sequence; lastMap = structuredClone(map); signature = null; lastCapturedAt = map.capturedAtMs
      }
      let goal: SensorVector
      try { goal = navigationGoal(intent, o, map, target) }
      catch { return blocked('navigation-intent-or-selected-target') }
      if (terrain && intent.mode !== 'land') {
        const groundDown = terrainGridHighestDownValidated(terrain.grid, [goal[0], goal[1]], terrain.footprintM)
        if (groundDown === null) return blocked('navigation-terrain-unmapped')
        goal = [goal[0], goal[1], Math.min(0, groundDown - intent.clearanceM)]
        if (goal[2] < options.minDownM) return blocked('navigation-terrain-ceiling')
      }
      const speed = Math.max(navigationPolicy.speedMps, Math.hypot(...o.velocityMps))
      if (speed > 1.5) return blocked('navigation-speed-envelope')
      const envelope = navigationEnvelope({ speedMps: speed, ageMs, uncertaintyM: map.uncertaintyM })
      const planMarginM = Math.max(envelope.clearanceM, navigationEnvelope({ speedMps: 0.8, ageMs: 200, uncertaintyM: map.uncertaintyM }).clearanceM) + 0.3
      if (planMarginM > 4) return blocked('navigation-envelope-unsupported')
      const observed = (p: SensorVector) => Math.hypot(...p.map((n, i) => n - map.coverage.centerM[i]!)) + envelope.clearanceM <= map.coverage.radiusM
      if (!observed(o.positionM)) return blocked('navigation-observed-coverage')
      const allowedPosition = Math.hypot(o.positionM[0], o.positionM[1]) + envelope.clearanceM <= options.fenceRadiusM && o.positionM[2] >= options.minDownM && o.positionM[2] <= 0
      if (!allowedPosition || !navigationSegmentClear(o.positionM, o.positionM, map, envelope.clearanceM)) return blocked('navigation-braking-envelope')
      if (o.nowMs - plannedAt >= navigationPolicy.planPeriodMs || !previousGoal || Math.hypot(...goal.map((n, i) => n - previousGoal![i]!)) > 0.15 || !route.length || !observed(route[0]!) || !navigationSegmentClear(o.positionM, route[0]!, map, envelope.clearanceM)) {
        const planned = planNavigationPath({ map, startM: o.positionM, goalM: goal, marginM: planMarginM, startMarginM: envelope.clearanceM, ...options })
        if (!planned) {
          // Name the terrain when it is what closes the direct way, instead of the map.
          const direct = terrain && intent.mode !== 'land' ? followTerrain([o.positionM, goal], intent.clearanceM) : null
          return blocked(direct === 'ceiling' ? 'navigation-terrain-ceiling' : direct === 'unmapped' ? 'navigation-terrain-unmapped' : 'navigation-no-observed-route')
        }
        route = planned.slice(1); plannedAt = o.nowMs; previousGoal = [...goal]; replans++
        if (command && (!observed(command) || !navigationSegmentClear(o.positionM, command, map, envelope.clearanceM))) {
          command = [...o.positionM]
        }
        if (terrain && intent.mode !== 'land') {
          const followed = followTerrain([o.positionM, ...route], intent.clearanceM)
          if (followed === 'unmapped') return blocked('navigation-terrain-unmapped')
          if (followed === 'ceiling') return blocked('navigation-terrain-ceiling')
          if (followed.some(point => !observed(point))) return blocked('navigation-observed-coverage')
          if (followed.some((point, idx) => Math.hypot(point[0], point[1]) + envelope.clearanceM > options.fenceRadiusM || point[2] < options.minDownM || point[2] > 0 || (idx > 0 && !navigationSegmentClear(followed[idx - 1]!, point, map, envelope.clearanceM)))) return blocked('navigation-no-observed-route')
          route = followed
        }
      }
      while (route.length > 1 && Math.hypot(...o.positionM.map((n, i) => n - route[0]![i]!)) < 0.18) route.shift()
      const waypoint = route[0] ?? goal
      command ??= [...o.positionM]
      const distance = Math.hypot(...waypoint.map((n, i) => n - command![i]!))
      const scale = distance === 0 ? 1 : Math.min(1, navigationPolicy.speedMps * dt / 1000 / distance)
      const next = waypoint.map((n, i) => command![i]! + (n - command![i]!) * scale) as SensorVector
      if (!observed(next)) return blocked('navigation-observed-coverage')
      if (Math.hypot(next[0], next[1]) + envelope.clearanceM > options.fenceRadiusM || next[2] < options.minDownM || next[2] > 0) return blocked('navigation-braking-envelope')
      if (!navigationSegmentClear(o.positionM, next, map, envelope.clearanceM)) return blocked('navigation-command-segment')
      command = next
      return { state: 'navigating', reason: intent.mode === 'land' ? 'selected-range-landing-site' : 'observed-braking-constrained-route', targetM: [...command], route: route.map(p => [...p]), marginM: envelope.clearanceM, perceptionAgeMs: ageMs, mode: intent.mode, replans, physicalFlightEnabled: false }
    },
  }
}
