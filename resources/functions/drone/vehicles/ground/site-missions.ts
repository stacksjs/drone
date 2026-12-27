import type { VehicleMissionPlan } from '../types'
import { validateVehicleMission, vehicleMissionLimits } from '../../missions/vehicle'
import type { planSiteCoverage, SitePoint } from './site-coverage'
import { pointInPolygon, segmentSegmentDistance } from './site-coverage'

type SiteCoverage = ReturnType<typeof planSiteCoverage>

export interface SiteMissionOptions {
  /** Mission id prefix; each mission is `<prefix>-<n>`. */
  idPrefix: string
  /** Longest straight run between waypoints, metres. Longer legs are split evenly. */
  maxLegM?: number
  /** Planning speed for waypoint timeouts, m/s. */
  planningSpeedMps?: number
  /** The site's keep-out polygons and clearance. The straight legs from and back to the origin rally point must clear them. */
  keepOutM?: SitePoint[][]
  clearanceM?: number
}

export const siteMissionDefaults = Object.freeze({ maxLegM: 4, planningSpeedMps: 0.25, turnAllowanceMs: 4000, tasks: 32 })

interface SiteWaypoint { pointM: SitePoint, legM: number, kind: 'lane' | 'transit' }

const distance = (a: SitePoint, b: SitePoint) => Math.hypot(b[0] - a[0], b[1] - a[1])

/** Every waypoint the coverage visits in order, with long legs (including the origin approach) split. */
function siteWaypoints(coverage: SiteCoverage, maxLegM: number): SiteWaypoint[] {
  const first = coverage.legs[0]?.pointsM[0]
  if (!first) throw new RangeError('Site coverage has no legs')
  const waypoints: SiteWaypoint[] = []
  const approachLength = Math.hypot(...first)
  const approachParts = Math.max(1, Math.ceil(approachLength / maxLegM - 1e-9))
  for (let k = 1; k <= approachParts; k++) {
    waypoints.push({ pointM: [first[0] * k / approachParts, first[1] * k / approachParts], legM: approachLength / approachParts, kind: 'transit' })
  }
  let at = first
  for (const leg of coverage.legs) {
    for (const point of leg.pointsM.slice(1)) {
      const length = distance(at, point), parts = Math.max(1, Math.ceil(length / maxLegM - 1e-9))
      for (let k = 1; k <= parts; k++) waypoints.push({ pointM: [at[0] + (point[0] - at[0]) * k / parts, at[1] + (point[1] - at[1]) * k / parts], legM: length / parts, kind: leg.kind })
      at = point
    }
  }
  return waypoints
}

/**
 * Splits a site coverage plan into a chain of ground missions that each pass the vehicle mission
 * validator: at most 32 tasks and the worst-case time limit. Every mission enables the implement,
 * drives its share of waypoints, and disables it. Intermediate missions stop where they end, so the
 * next one starts from there; the last returns to the rally point at the origin.
 *
 * The implement stays enabled on transits between lanes inside a mission, as in the retained mowing
 * mission. Missions must run in order from the previous stop; nothing here checks the vehicle is there.
 */
export function siteCoverageMissions(coverage: SiteCoverage, options: SiteMissionOptions): VehicleMissionPlan[] {
  const maxLegM = options.maxLegM ?? siteMissionDefaults.maxLegM, speed = options.planningSpeedMps ?? siteMissionDefaults.planningSpeedMps
  if (typeof options.idPrefix !== 'string' || !/^[a-z][a-z0-9-]{0,34}$/.test(options.idPrefix) || !Number.isFinite(maxLegM) || maxLegM < 0.5 || maxLegM > 20 || !Number.isFinite(speed) || speed < 0.05 || speed > 2)
    throw new RangeError('Invalid site missions: lowercase id prefix, 0.5..20 m legs and 0.05..2 m/s planning speed')
  const timeout = (legM: number) => Math.ceil(legM / speed * 1000) + siteMissionDefaults.turnAllowanceMs
  if (timeout(maxLegM) > 60000) throw new RangeError('Invalid site missions: maxLegM at planningSpeedMps exceeds the 60000 ms per-task timeout limit')
  const waypoints = siteWaypoints(coverage, maxLegM)
  const reach = Math.max(...waypoints.map(w => Math.hypot(...w.pointM)))
  const fence = { radiusM: Math.ceil(reach + 2), minDownM: -0.3, maxDownM: 0.3 }
  if (fence.radiusM > 5000) throw new RangeError('Site coverage reaches beyond the mission fence limit')
  // The approach from the origin and the final return are straight; the planner routes only between lanes.
  const keepOuts = options.keepOutM ?? [], clearanceM = options.clearanceM ?? 0
  if (!Array.isArray(keepOuts) || !Number.isFinite(clearanceM) || clearanceM < 0 || clearanceM > 5
    || keepOuts.some(zone => !Array.isArray(zone) || zone.length < 3 || zone.some(pt => !Array.isArray(pt) || pt.length !== 2 || !Number.isFinite(pt[0]) || !Number.isFinite(pt[1]))))
    throw new RangeError('Invalid site mission keep-outs or clearance')
  const clear = (a: SitePoint, b: SitePoint) => keepOuts.every(zone => !pointInPolygon(a, zone) && !pointInPolygon(b, zone)
    && zone.every((p, i) => segmentSegmentDistance(a, b, p, zone[(i + 1) % zone.length]!) >= clearanceM - 1e-6))
  const firstCoveragePoint = coverage.legs[0]!.pointsM[0]!
  if (!clear([0, 0], firstCoveragePoint)) throw new RangeError('The straight approach from the origin crosses a keep-out')
  if (!clear(waypoints.at(-1)!.pointM, [0, 0])) throw new RangeError('The straight return to the origin crosses a keep-out')
  const move = { acceptanceM: 0.22, maxArrivalSpeedMps: 0.08, settleMs: 300 }
  const fixedMs = 20 + 1000 + 1000 + 3000
  const returnDistM = Math.hypot(...waypoints.at(-1)!.pointM)
  const maxReturnLegM = Math.max(0.5, (60000 - siteMissionDefaults.turnAllowanceMs) / 1000 * speed * 0.999)
  const returnParts = timeout(returnDistM) <= 60000 ? 1 : Math.max(1, Math.ceil(returnDistM / maxReturnLegM))
  const returnLegTimeoutMs = timeout(returnDistM / returnParts)
  const homeMs = returnParts * returnLegTimeoutMs
  if (fixedMs + homeMs > vehicleMissionLimits.maximumMs) throw new RangeError('The return from the last site waypoint alone exceeds the mission time limit')
  const fits = (chunk: SiteWaypoint[], home: boolean) => 4 + (home ? returnParts : 0) + chunk.length <= siteMissionDefaults.tasks
    && fixedMs + (home ? homeMs : 0) + chunk.reduce((sum, w) => sum + timeout(w.legM), 0) <= vehicleMissionLimits.maximumMs
  // The final mission is filled backwards from the end with its return budgeted; the rest is packed forwards.
  let split = waypoints.length
  while (split > 0 && fits(waypoints.slice(split - 1), true)) split--
  if (split === waypoints.length) {
    const taskOverflow = 4 + returnParts + 1 > siteMissionDefaults.tasks
    throw new RangeError(taskOverflow ? 'The return exceeds the mission task limit; increase planningSpeedMps or reduce distance from origin' : 'The last site leg and the return exceed the mission time limit; lower maxLegM')
  }
  const chunks: SiteWaypoint[][] = []
  let index = 0
  while (index < split) {
    let size = 0
    while (index + size < split && fits(waypoints.slice(index, index + size + 1), false)) size++
    if (!size) throw new RangeError('A single site leg exceeds the mission time limit; lower maxLegM')
    chunks.push(waypoints.slice(index, index + size)); index += size
  }
  chunks.push(waypoints.slice(split))
  const missions: VehicleMissionPlan[] = []
  for (const [n, chunk] of chunks.entries()) {
    const last = n === chunks.length - 1, id = `${options.idPrefix}-${n + 1}`
    const end = chunk.at(-1)!.pointM
    const returnSteps: VehicleMissionPlan['tasks'] = !last
      ? []
      : [
          ...Array.from({ length: returnParts - 1 }, (_, i) => {
            const frac = (i + 1) / returnParts
            return {
              id: `return-${i}`,
              kind: 'waypoint' as const,
              positionM: [end[0] * (1 - frac), end[1] * (1 - frac), 0] as [number, number, number],
              ...move,
              timeoutMs: returnLegTimeoutMs,
              next: i === returnParts - 2 ? 'home' : `return-${i + 1}`,
            }
          }),
          { id: 'home', kind: 'return' as const, ...move, timeoutMs: returnLegTimeoutMs, next: 'stop' },
        ]
    const afterDisable = !last ? 'stop' : returnParts > 1 ? 'return-0' : 'home'
    const tasks: VehicleMissionPlan['tasks'] = [
      { id: 'start', kind: 'start', next: 'enable' },
      { id: 'enable', kind: 'payload', operation: 'mower-enable', containerId: null, timeoutMs: 1000, next: 'site-0' },
      ...chunk.map((w, i) => ({ id: `site-${i}`, kind: 'waypoint' as const, positionM: [w.pointM[0], w.pointM[1], 0] as [number, number, number], ...move, timeoutMs: timeout(w.legM), next: i === chunk.length - 1 ? 'disable' : `site-${i + 1}` })),
      { id: 'disable', kind: 'payload', operation: 'mower-disable', containerId: null, timeoutMs: 1000, next: afterDisable },
      ...returnSteps,
      { id: 'stop', kind: 'stop', positionM: last ? [0, 0, 0] : [end[0], end[1], 0], acceptanceM: 0.25, maxArrivalSpeedMps: 0.1, settleMs: 300, timeoutMs: 3000 },
    ]
    const plan: VehicleMissionPlan = { version: 2, vehicle: 'ground', id, frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'DECLARED_MODEL_SURFACE', origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, fence, rallyM: [0, 0, 0], power: { availableWh: 100, maxW: 250, reservePercent: 30 }, start: 'start', tasks }
    missions.push(validateVehicleMission(plan).plan)
  }
  return missions
}
