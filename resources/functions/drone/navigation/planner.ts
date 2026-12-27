import type { SensorVector } from '../sensors/types'
import { validVector } from '../controls/model'
import type { NavigationMap } from './perception'
import { validateNavigationMap } from './perception'
export const navigationPolicy = Object.freeze({ speedMps: 0.6, brakingMps2: 0.5, controlDelayMs: 250, bodyRadiusM: 0.3, trackingMarginM: 0.2, maxRangeAgeMs: 200, planPeriodMs: 200, schedulerGapMs: 40 })
export function navigationEnvelope(input: { speedMps: number, ageMs: number, uncertaintyM: number }) {
  if (![input.speedMps, input.ageMs, input.uncertaintyM].every(Number.isFinite) || input.speedMps < 0 || input.speedMps > 3 || input.ageMs < 0 || input.ageMs > navigationPolicy.maxRangeAgeMs || input.uncertaintyM < 0 || input.uncertaintyM > 1) throw new RangeError('Invalid navigation braking envelope')
  const reactionM = input.speedMps * (input.ageMs + navigationPolicy.controlDelayMs) / 1000
  const brakingM = input.speedMps ** 2 / (2 * navigationPolicy.brakingMps2)
  return { reactionM, brakingM, clearanceM: reactionM + brakingM + input.uncertaintyM + navigationPolicy.bodyRadiusM + navigationPolicy.trackingMarginM }
}
/** A round no-go area at every height. */
export interface ExclusionColumn { northM: number, eastM: number, radiusM: number }
function segmentClear(a: SensorVector, b: SensorVector, columns: readonly ExclusionColumn[], marginM: number | readonly number[]): boolean {
  for (let i = 0; i < columns.length; i++) {
    const c = columns[i]!
    const required = typeof marginM === 'number' ? marginM : marginM[i]!
    const x = b[0] - a[0], y = b[1] - a[1]
    const t = Math.max(0, Math.min(1, ((c.northM - a[0]) * x + (c.eastM - a[1]) * y) / (x * x + y * y || 1)))
    if (!(Math.hypot(a[0] + t * x - c.northM, a[1] + t * y - c.eastM) >= c.radiusM + required - 1e-9)) return false
  }
  return true
}
interface ColumnRouteInput {
  columns: readonly ExclusionColumn[]
  startM: SensorVector
  goalM: SensorVector
  marginM: number
  startMarginM?: number
  /** Whether a point may be used at all, with this much room around it. */
  within: (p: SensorVector, marginM: number) => boolean
  /** Possible waypoints lie on rings around each column, as multiples of the tightest one. */
  ringScales?: readonly number[]
  /** Extra length charged for each waypoint, for a vehicle that stops at every one. */
  stopCostM?: number
}
/**
 * Shortest route around columns, from the start to the goal, or null when there is none.
 * A disturbance can push a vehicle slightly inside the planning margin. Down to `startMarginM`, it may
 * still leave, but its first leg never passes closer to an obstacle than it already is.
 */
export function planColumnRoute(input: ColumnRouteInput): SensorVector[] | null {
  if (!input || typeof input !== 'object') throw new TypeError('Invalid column route input')
  const { columns, startM, goalM, marginM, startMarginM = marginM, within, ringScales = [1], stopCostM = 0 } = input
  if (!Array.isArray(columns) || !validVector(startM) || !validVector(goalM)
    || !Number.isFinite(marginM) || marginM < 0
    || !Number.isFinite(startMarginM) || startMarginM < 0 || startMarginM > marginM
    || typeof within !== 'function'
    || !Array.isArray(ringScales) || !ringScales.length || !ringScales.every(s => Number.isFinite(s) && s > 0)
    || !Number.isFinite(stopCostM) || stopCostM < 0
    || columns.some(c => !c || !Number.isFinite(c.northM) || !Number.isFinite(c.eastM) || !Number.isFinite(c.radiusM) || c.radiusM < 0)) {
    throw new RangeError('Invalid column route parameters')
  }
  const allowed = (p: SensorVector, margin = marginM) => within(p, margin) && segmentClear(p, p, columns, margin)
  const firstLegMargins = columns.map(c => Math.min(marginM, Math.hypot(startM[0] - c.northM, startM[1] - c.eastM) - c.radiusM))
  if (!allowed(startM, startMarginM) || !allowed(goalM)) return null
  if (segmentClear(startM, goalM, columns, firstLegMargins)) return [[...startM], [...goalM]]
  const vertices: SensorVector[] = [[...startM], [...goalM]]
  for (const column of columns) {
    for (const scale of ringScales) {
      const r = scale * (column.radiusM + marginM + 0.03) / Math.cos(Math.PI / 16)
      for (let i = 0; i < 16; i++) {
        const p: SensorVector = [column.northM + r * Math.cos(i * Math.PI / 8), column.eastM + r * Math.sin(i * Math.PI / 8), goalM[2]]
        if (allowed(p)) vertices.push(p)
      }
    }
  }
  const distance = vertices.map(() => Infinity)
  const previous = vertices.map(() => -1)
  const visited = new Set<number>()
  distance[0] = 0
  for (let count = 0; count < vertices.length; count++) {
    let next = -1
    for (let i = 0; i < vertices.length; i++) if (!visited.has(i) && (next === -1 || distance[i]! < distance[next]!)) next = i
    if (next === -1 || !Number.isFinite(distance[next]!)) return null
    if (next === 1) {
      const route: SensorVector[] = []
      for (let at = 1; at !== -1; at = previous[at]!) route.unshift([...vertices[at]!] as SensorVector)
      return route
    }
    visited.add(next)
    for (let i = 0; i < vertices.length; i++) {
      if (visited.has(i) || !segmentClear(vertices[next]!, vertices[i]!, columns, next === 0 ? firstLegMargins : marginM)) continue
      const candidate = distance[next]! + Math.hypot(...vertices[next]!.map((n, j) => n - vertices[i]![j]!)) + stopCostM
      if (candidate < distance[i]!) { distance[i] = candidate; previous[i] = next }
    }
  }
  return null
}
/** Bounded visibility graph around inflated cylindrical columns. It never routes through unknown coverage. */
export function planNavigationPath(input: { map: NavigationMap, startM: SensorVector, goalM: SensorVector, fenceRadiusM: number, minDownM: number, marginM: number, startMarginM?: number }): SensorVector[] | null {
  const { map, startMarginM = input.marginM, startM, goalM, marginM, fenceRadiusM, minDownM } = input
  validateNavigationMap(map)
  if (!map || map.evidence !== 'modeled-range' || !Array.isArray(map.obstacles) || map.obstacles.length > 8 || !validVector(startM) || !validVector(goalM) || !Number.isFinite(marginM) || marginM < 0.3 || marginM > 4 || !Number.isFinite(startMarginM) || startMarginM < 0.3 || startMarginM > marginM || !Number.isFinite(fenceRadiusM) || fenceRadiusM < 1 || fenceRadiusM > 19 || !Number.isFinite(minDownM) || minDownM < -9.5 || minDownM > -0.5) throw new TypeError('Invalid navigation path request')
  const within = (p: SensorVector, margin: number) => Math.hypot(p[0], p[1]) + margin <= fenceRadiusM && p[2] >= minDownM && p[2] <= 0 && Math.hypot(...p.map((n, i) => n - map.coverage.centerM[i]!)) + margin <= map.coverage.radiusM
  return planColumnRoute({ columns: map.obstacles, startM, goalM, marginM, startMarginM, within })
}

export function navigationSegmentClear(a: SensorVector, b: SensorVector, map: NavigationMap, marginM: number): boolean {
  validateNavigationMap(map)
  if (!validVector(a) || !validVector(b) || !Number.isFinite(marginM) || marginM < 0 || marginM > 4) throw new TypeError('Invalid navigation segment')
  return segmentClear(a, b, map.obstacles, marginM)
}
