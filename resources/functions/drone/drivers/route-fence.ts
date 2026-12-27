import type { MissionItem } from './mission-items'
import type { DriverPosition, GeofenceRegion } from './plan-items'
import type { AutopilotDriverId } from './profiles'
import { missionItems } from './mission-items'
import { fenceItems, fenceRegions } from './plan-items'

/** A straight part of the route. `null` is the place where the vehicle starts. */
export interface RouteLeg { fromIndex: number | null, toIndex: number }
export interface BlockedLeg extends RouteLeg {
  /** Position of the region in the given fence. */
  region: number
  /** How far the leg stays from the edge, on the allowed side. Zero when it is ever on the wrong side. */
  clearanceM: number
}
export interface UncheckedLeg {
  fromIndex: number | null
  toIndex: number
  /** A return takes a path the autopilot chooses. Turns fly a circle. Long legs are not straight enough here. */
  reason: 'return' | 'turns' | 'length'
}
export interface RouteFenceReport {
  /** True only when the plan has legs, every one was checked, and each keeps the margin from every region. */
  clear: boolean
  marginM: number
  checkedLegs: number
  blocked: BlockedLeg[]
  unchecked: UncheckedLeg[]
}

type Point = readonly [north: number, east: number]
const metersPerDegree = Math.PI * 6371000 / 180
/** Up to this length a leg and its distances stay within about half a metre of the flat map used here. */
const longestLegM = 2000, highestLatitudeDeg = 70
/** Rounding leaves less than this when a leg runs through a corner or along an edge. */
const touchingM = 0.001

function flatMap(reference: DriverPosition) {
  const scale = metersPerDegree * Math.cos(reference.latitudeDeg * Math.PI / 180)
  return (place: DriverPosition): Point => [
    (place.latitudeDeg - reference.latitudeDeg) * metersPerDegree,
    (((place.longitudeDeg - reference.longitudeDeg) % 360 + 540) % 360 - 180) * scale,
  ]
}
function pointToSegment(p: Point, a: Point, b: Point) {
  const north = b[0] - a[0], east = b[1] - a[1], length = north ** 2 + east ** 2
  const t = length === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * north + (p[1] - a[1]) * east) / length))
  return Math.hypot(p[0] - a[0] - north * t, p[1] - a[1] - east * t)
}
const side = (a: Point, b: Point, p: Point) => Math.sign((b[0] - a[0]) * (p[1] - a[1]) - (b[1] - a[1]) * (p[0] - a[0]))
/** A leg through a corner crosses neither edge here. Its distance to that corner is zero instead. */
const crosses = (a: Point, b: Point, c: Point, d: Point) => side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0
function insidePolygon(p: Point, corners: readonly Point[]) {
  let inside = false
  corners.forEach((a, i) => {
    const b = corners[(i + 1) % corners.length]!
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside
  })
  return inside
}
/** The smallest distance from the leg to the edge of the region, or zero when any of it is on the wrong side. */
function clearance(region: GeofenceRegion, a: Point, b: Point, map: (place: DriverPosition) => Point) {
  const stayInside = region.rule === 'stay-inside'
  if (region.kind === 'circle') {
    const center = map(region.center)
    return Math.max(0, stayInside
      ? region.radiusM - Math.max(Math.hypot(a[0] - center[0], a[1] - center[1]), Math.hypot(b[0] - center[0], b[1] - center[1]))
      : pointToSegment(center, a, b) - region.radiusM)
  }
  const corners = region.vertices.map(map)
  if (insidePolygon(a, corners) !== stayInside) return 0
  return Math.min(...corners.map((c, i) => {
    const d = corners[(i + 1) % corners.length]!
    return crosses(a, b, c, d) ? 0 : Math.min(pointToSegment(a, c, d), pointToSegment(b, c, d), pointToSegment(c, a, b), pointToSegment(d, a, b))
  }))
}

/** Positions of the regions whose rule a place breaks: outside one to stay inside, or inside a closed one. */
export function regionsBrokenAt(place: DriverPosition, regions: readonly GeofenceRegion[]): number[] {
  const map = flatMap(place), here: Point = [0, 0]
  return regions.flatMap((region, index) => {
    const inside = region.kind === 'circle' ? Math.hypot(...map(region.center)) < region.radiusM : insidePolygon(here, region.vertices.map(map))
    return inside === (region.rule === 'stay-inside') ? [] : [index]
  })
}

/**
 * Checks the straight legs of a plan against a fence before it is uploaded. Both firmwares accept a plan whose
 * places are allowed and whose route is not. This sends nothing and does not stop an upload.
 *
 * `start` is where the vehicle takes off. `marginM` has to cover how far the vehicle strays from a straight
 * line: position error, wind and rounded corners. Height, fence settings and the path of a return are not part of it.
 */
export function checkRouteAgainstFence(items: readonly MissionItem[], regions: readonly GeofenceRegion[], options: { driver: AutopilotDriverId, start: DriverPosition, marginM: number }): RouteFenceReport {
  const { driver, marginM } = options, start = options.start
  if (driver !== 'ardupilot' && driver !== 'px4') throw new TypeError('A route check needs the autopilot that will fly it')
  if (!(marginM >= 0 && marginM <= 1000)) throw new RangeError('A route check needs a margin of 0 to 1000 m')
  if (!start || !(Math.abs(start.latitudeDeg) <= highestLatitudeDeg) || !(Math.abs(start.longitudeDeg) <= 180)) throw new RangeError('A route check needs a start within 70 degrees of the equator')
  // The same rounding and refusals as an upload, so this checks what the vehicle would store.
  const plan = missionItems(items, driver), fence = fenceRegions(fenceItems(regions))
  if (fence.length === 0) throw new RangeError('A route check needs a fence')
  const placeOf = (index: number): DriverPosition | null => {
    const item = plan[index]!
    if (item.command === 195 || !('latitudeDeg' in item)) return null
    // ArduCopter climbs where it stands. PX4 climbs, then flies to the position.
    if (item.command === 22 && driver === 'ardupilot') return null
    return item
  }

  const report: RouteFenceReport = { clear: false, marginM, checkedLegs: 0, blocked: [], unchecked: [] }
  const check = (fromIndex: number | null, toIndex: number) => {
    const from = fromIndex === null ? start : placeOf(fromIndex)!, to = placeOf(toIndex)!
    if (plan[toIndex]!.command === 18 || (fromIndex !== null && plan[fromIndex]!.command === 18)) return report.unchecked.push({ fromIndex, toIndex, reason: 'turns' })
    const [north, east] = flatMap(from)(to)
    if (Math.hypot(north, east) > longestLegM || Math.abs(from.latitudeDeg) > highestLatitudeDeg || Math.abs(to.latitudeDeg) > highestLatitudeDeg) return report.unchecked.push({ fromIndex, toIndex, reason: 'length' })
    // A map around the middle of the leg keeps its error small, however far the rest of the fence is.
    const map = flatMap({ latitudeDeg: (from.latitudeDeg + to.latitudeDeg) / 2, longitudeDeg: from.longitudeDeg + (((to.longitudeDeg - from.longitudeDeg) % 360 + 540) % 360 - 180) / 2 })
    report.checkedLegs++
    fence.forEach((region, index) => {
      const gap = clearance(region, map(from), map(to), map), clearanceM = gap < touchingM ? 0 : gap
      if (clearanceM < marginM || clearanceM === 0) report.blocked.push({ fromIndex, toIndex, region: index, clearanceM })
    })
  }

  // ArduPilot keeps home in the first item and does not fly to it. A jump adds a second way on from its item.
  const seen = new Set<string>(), open: { from: number | null, next: number }[] = [{ from: null, next: driver === 'ardupilot' ? 1 : 0 }]
  while (open.length > 0) {
    const { from, next } = open.pop()!, key = `${from} ${next}`, item = plan[next]
    if (!item || seen.has(key)) continue
    seen.add(key)
    if (item.command === 20) { report.unchecked.push({ fromIndex: from, toIndex: next, reason: 'return' }); continue }
    if (item.command === 177) open.push({ from, next: item.toIndex })
    const placed = placeOf(next) !== null
    if (placed) check(from, next)
    open.push({ from: placed ? next : from, next: next + 1 })
  }
  const inOrder = (a: RouteLeg, b: RouteLeg) => (a.fromIndex ?? -1) - (b.fromIndex ?? -1) || a.toIndex - b.toIndex
  report.blocked.sort((a, b) => inOrder(a, b) || a.region - b.region)
  report.unchecked.sort(inOrder)
  report.clear = report.checkedLegs > 0 && report.blocked.length === 0 && report.unchecked.length === 0
  return report
}
