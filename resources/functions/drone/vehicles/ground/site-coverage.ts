/**
 * Strip coverage of a declared polygonal site in LOCAL_NED metres. Lanes keep an exact clearance from
 * the boundary and from keep-out zones: a lane point is usable only when its distance to every boundary
 * edge is at least the headland and its distance to every keep-out is at least half the swath plus the
 * clearance. Transits between lane pieces are straight where that keeps the clearance and otherwise
 * follow the shortest path through a visibility graph around the keep-outs.
 */
export type SitePoint = [number, number]

export interface SiteCoverageOptions {
  /** Simple polygon of north, east vertices; either winding. */
  boundaryM: SitePoint[]
  swathM: number
  /** Least distance from a lane centerline to the boundary. Raised to half the swath plus clearance when smaller. */
  headlandM: number
  /** Body clearance kept from keep-outs by the swath edge and by transits, and from the boundary by transits. */
  clearanceM: number
  keepOutM?: SitePoint[][]
  /** Lane direction from north toward east. Defaults to the longest boundary edge. */
  laneHeadingRad?: number
  /** Lane pieces shorter than this are dropped. */
  minimumPieceM?: number
}

export interface SiteCoverageLeg { kind: 'lane' | 'transit', pointsM: SitePoint[] }

export const siteCoverageLimits = Object.freeze({ boundaryVertices: 64, keepOuts: 8, keepOutVertices: 16, extentM: 500, pieces: 400 })

const sub = (a: SitePoint, b: SitePoint): SitePoint => [a[0] - b[0], a[1] - b[1]]
const dot = (a: SitePoint, b: SitePoint) => a[0] * b[0] + a[1] * b[1]
const cross = (a: SitePoint, b: SitePoint) => a[0] * b[1] - a[1] * b[0]
const length = (a: SitePoint) => Math.hypot(a[0], a[1])
const edges = (polygon: SitePoint[]) => polygon.map((a, i) => [a, polygon[(i + 1) % polygon.length]!] as const)

export function polygonAreaM2(polygon: SitePoint[]): number {
  return Math.abs(edges(polygon).reduce((sum, [a, b]) => sum + cross(a, b), 0)) / 2
}

export function pointInPolygon(point: SitePoint, polygon: SitePoint[]): boolean {
  let inside = false
  for (const [a, b] of edges(polygon)) {
    if ((a[1] > point[1]) !== (b[1] > point[1]) && point[0] < a[0] + (point[1] - a[1]) * (b[0] - a[0]) / (b[1] - a[1])) inside = !inside
  }
  return inside
}

function pointSegmentDistance(p: SitePoint, a: SitePoint, b: SitePoint): number {
  const ab = sub(b, a), t = Math.max(0, Math.min(1, dot(sub(p, a), ab) / Math.max(dot(ab, ab), 1e-18)))
  return length(sub(p, [a[0] + ab[0] * t, a[1] + ab[1] * t]))
}

function segmentsCross(a: SitePoint, b: SitePoint, c: SitePoint, d: SitePoint): boolean {
  const d1 = cross(sub(b, a), sub(c, a)), d2 = cross(sub(b, a), sub(d, a)), d3 = cross(sub(d, c), sub(a, c)), d4 = cross(sub(d, c), sub(b, c))
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0))
}

export function segmentSegmentDistance(a: SitePoint, b: SitePoint, c: SitePoint, d: SitePoint): number {
  if (segmentsCross(a, b, c, d)) return 0
  return Math.min(pointSegmentDistance(a, c, d), pointSegmentDistance(b, c, d), pointSegmentDistance(c, a, b), pointSegmentDistance(d, a, b))
}

function validPolygon(polygon: unknown, maximumVertices: number): polygon is SitePoint[] {
  if (!Array.isArray(polygon) || polygon.length < 3 || polygon.length > maximumVertices) return false
  if (!polygon.every(p => Array.isArray(p) && p.length === 2 && p.every(n => Number.isFinite(n) && Math.abs(n) <= siteCoverageLimits.extentM))) return false
  const sides = edges(polygon as SitePoint[])
  if (sides.some(([a, b]) => length(sub(b, a)) < 1e-6) || polygonAreaM2(polygon as SitePoint[]) < 1e-6) return false
  // Simple polygons only: no two non-adjacent edges may touch.
  for (let i = 0; i < sides.length; i++) {
    for (let j = i + 1; j < sides.length; j++) {
      if (j === i + 1 || (i === 0 && j === sides.length - 1)) continue
      if (segmentSegmentDistance(sides[i]![0], sides[i]![1], sides[j]![0], sides[j]![1]) < 1e-9) return false
    }
  }
  return true
}

type Interval = [number, number]

/** Parameters along the unit line origin + t * direction that lie inside the polygon. */
function insideIntervals(origin: SitePoint, direction: SitePoint, polygon: SitePoint[]): Interval[] {
  const crossings: number[] = []
  for (const [a, b] of edges(polygon)) {
    const sa = cross(direction, sub(a, origin)), sb = cross(direction, sub(b, origin))
    // Half-open side rule: a vertex on the line counts once, so crossings always pair up.
    if ((sa > 0) === (sb > 0)) continue
    const k = sa / (sa - sb), point: SitePoint = [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k]
    crossings.push(dot(sub(point, origin), direction))
  }
  crossings.sort((x, y) => x - y)
  const result: Interval[] = []
  for (let i = 0; i + 1 < crossings.length; i += 2) if (crossings[i + 1]! > crossings[i]!) result.push([crossings[i]!, crossings[i + 1]!])
  return result
}

/** Open interval of the unit line strictly closer than `radius` to segment ab, or null. */
function capsuleInterval(origin: SitePoint, direction: SitePoint, a: SitePoint, b: SitePoint, radius: number): Interval | null {
  const parts: Interval[] = []
  for (const center of [a, b]) {
    const offset = sub(origin, center), half = dot(direction, offset), c = dot(offset, offset) - radius ** 2, disc = half ** 2 - c
    if (disc > 0) parts.push([-half - Math.sqrt(disc), -half + Math.sqrt(disc)])
  }
  const ab = sub(b, a), span = length(ab), e: SitePoint = [ab[0] / span, ab[1] / span]
  // Slab: 0 <= along <= span and |across| < radius, each linear in t.
  let low = -Infinity, high = Infinity
  for (const [value, rate, min, max] of [[dot(sub(origin, a), e), dot(direction, e), 0, span], [cross(e, sub(origin, a)), cross(e, direction), -radius, radius]] as const) {
    if (Math.abs(rate) < 1e-12) { if (value <= min + 1e-9 || value >= max - 1e-9) { low = Infinity; break } continue }
    const t1 = (min - value) / rate, t2 = (max - value) / rate
    low = Math.max(low, Math.min(t1, t2)); high = Math.min(high, Math.max(t1, t2))
  }
  if (high - low > 1e-12) parts.push([low, high])
  if (!parts.length) return null
  // A capsule is convex, so its intersection with a line is the hull of the parts.
  return [Math.min(...parts.map(p => p[0])), Math.max(...parts.map(p => p[1]))]
}

function subtract(keep: Interval[], blocked: Interval[]): Interval[] {
  const merged = [...blocked].sort((x, y) => x[0] - y[0]).reduce<Interval[]>((all, next) => {
    const last = all.at(-1)
    if (last && next[0] <= last[1]) last[1] = Math.max(last[1], next[1])
    else all.push([...next])
    return all
  }, [])
  const result: Interval[] = []
  for (const [start, end] of keep) {
    let cursor = start
    for (const [b0, b1] of merged) {
      if (b1 <= cursor || b0 >= end) continue
      if (b0 > cursor) result.push([cursor, b0])
      cursor = Math.max(cursor, b1)
    }
    if (cursor < end) result.push([cursor, end])
  }
  return result
}

function signedArea(polygon: SitePoint[]) { return edges(polygon).reduce((sum, [a, b]) => sum + cross(a, b), 0) / 2 }

/**
 * Candidate transit corners: convex keep-out vertices pushed outward and reflex boundary vertices
 * pushed inward, each along the corner bisector far enough to keep the clearance from both edges. A
 * tip too sharp for one such point gets a fan of points around it instead.
 */
function cornerNodes(polygon: SitePoint[], distance: number, outward: boolean): SitePoint[] {
  const ccw = signedArea(polygon) > 0, nodes: SitePoint[] = []
  for (let i = 0; i < polygon.length; i++) {
    const previous = polygon[(i + polygon.length - 1) % polygon.length]!, vertex = polygon[i]!, next = polygon[(i + 1) % polygon.length]!
    const turn = cross(sub(vertex, previous), sub(next, vertex))
    const convex = ccw ? turn > 0 : turn < 0
    if (convex !== outward) continue
    // Outward normals of the two edges for this winding.
    const normal = (a: SitePoint, b: SitePoint): SitePoint => { const d = sub(b, a), n = length(d); return ccw ? [d[1] / n, -d[0] / n] : [-d[1] / n, d[0] / n] }
    const n1 = normal(previous, vertex), n2 = normal(vertex, next), bisector: SitePoint = [n1[0] + n2[0], n1[1] + n2[1]], size = length(bisector)
    if (size < 1e-9) continue
    const cosHalf = size / 2, sign = outward ? 1 : -1, reach = distance / cosHalf
    if (reach > distance * 4) {
      const from = Math.atan2(n1[1], n1[0]), turn = Math.atan2(cross(n1, n2), dot(n1, n2)), steps = Math.ceil(Math.abs(turn) / 0.6)
      // Straight lines between points this far out still pass outside the clearance.
      const radius = distance / Math.cos(turn / steps / 2) * 1.001
      for (let k = 0; k <= steps; k++) nodes.push([vertex[0] + sign * Math.cos(from + turn * k / steps) * radius, vertex[1] + sign * Math.sin(from + turn * k / steps) * radius])
      continue
    }
    nodes.push([vertex[0] + sign * bisector[0] / size * reach, vertex[1] + sign * bisector[1] / size * reach])
  }
  return nodes
}

export function planSiteCoverage(options: SiteCoverageOptions) {
  const { boundaryM, swathM, clearanceM } = options, keepOuts = options.keepOutM ?? [], minimumPiece = options.minimumPieceM ?? 0.5
  if (!validPolygon(boundaryM, siteCoverageLimits.boundaryVertices) || !Array.isArray(keepOuts) || keepOuts.length > siteCoverageLimits.keepOuts || !keepOuts.every(k => validPolygon(k, siteCoverageLimits.keepOutVertices))
    || !Number.isFinite(swathM) || swathM < 0.3 || swathM > 3 || !Number.isFinite(options.headlandM) || options.headlandM < 0 || options.headlandM > 20 || !Number.isFinite(clearanceM) || clearanceM < 0.05 || clearanceM > 5
    || (options.laneHeadingRad !== undefined && (!Number.isFinite(options.laneHeadingRad) || Math.abs(options.laneHeadingRad) > Math.PI)) || !Number.isFinite(minimumPiece) || minimumPiece < 0 || minimumPiece > 10)
    throw new RangeError('Invalid site coverage: simple polygons within 500m, up to 8 keep-outs, 0.3..3m swath, 0..20m headland and 0.05..5m clearance')
  const headland = Math.max(options.headlandM, swathM / 2 + clearanceM), keepOutRadius = swathM / 2 + clearanceM
  const longest = edges(boundaryM).reduce((best, [a, b]) => length(sub(b, a)) > length(sub(best[1], best[0])) ? [a, b] as const : best)
  const heading = options.laneHeadingRad ?? Math.atan2(longest[1][1] - longest[0][1], longest[1][0] - longest[0][0])
  const direction: SitePoint = [Math.cos(heading), Math.sin(heading)], across: SitePoint = [-Math.sin(heading), Math.cos(heading)]
  const offsets = boundaryM.map(p => dot(p, across))
  const lowest = Math.min(...offsets), highest = Math.max(...offsets)
  const pieces: { lane: number, offsetM: number, from: SitePoint, to: SitePoint }[] = []
  for (let lane = 0, offset = lowest + headland; offset <= highest - headland + 1e-9; lane++, offset = lowest + headland + lane * swathM) {
    const origin: SitePoint = [across[0] * offset, across[1] * offset]
    const blocked: Interval[] = []
    for (const [a, b] of edges(boundaryM)) { const hit = capsuleInterval(origin, direction, a, b, headland); if (hit) blocked.push(hit) }
    for (const zone of keepOuts) {
      blocked.push(...insideIntervals(origin, direction, zone))
      for (const [a, b] of edges(zone)) { const hit = capsuleInterval(origin, direction, a, b, keepOutRadius); if (hit) blocked.push(hit) }
    }
    for (const [t0, t1] of subtract(insideIntervals(origin, direction, boundaryM), blocked)) {
      if (t1 - t0 < minimumPiece) continue
      pieces.push({ lane, offsetM: offset, from: [origin[0] + direction[0] * t0, origin[1] + direction[1] * t0], to: [origin[0] + direction[0] * t1, origin[1] + direction[1] * t1] })
    }
    if (pieces.length > siteCoverageLimits.pieces) throw new RangeError('Site coverage exceeds 400 lane pieces')
  }
  if (!pieces.length) throw new RangeError('Site coverage leaves no usable lane')

  // Transit validity: at least the clearance from every keep-out and from the boundary.
  const tolerance = 1e-6
  const clear = (a: SitePoint, b: SitePoint) => keepOuts.every(zone => !pointInPolygon(a, zone) && !pointInPolygon(b, zone) && edges(zone).every(([c, d]) => segmentSegmentDistance(a, b, c, d) >= clearanceM - tolerance))
    && pointInPolygon([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], boundaryM) && edges(boundaryM).every(([c, d]) => segmentSegmentDistance(a, b, c, d) >= clearanceM - tolerance)
  const nodes = [...keepOuts.flatMap(zone => cornerNodes(zone, clearanceM * 1.05, true)), ...cornerNodes(boundaryM, clearanceM * 1.05, false)]
    .filter(n => pointInPolygon(n, boundaryM) && keepOuts.every(zone => !pointInPolygon(n, zone)))
  const graph = nodes.map((a, i) => nodes.map((b, j) => i !== j && clear(a, b) ? length(sub(b, a)) : Infinity))
  function transit(from: SitePoint, to: SitePoint): SitePoint[] | null {
    if (clear(from, to)) return [from, to]
    const count = nodes.length, all = [...nodes, from, to], start = count, goal = count + 1
    const distance = Array.from({ length: count + 2 }, () => Infinity), previous = Array.from({ length: count + 2 }, () => -1), done = new Set<number>()
    const cost = (i: number, j: number) => i < count && j < count ? graph[i]![j]! : clear(all[i]!, all[j]!) ? length(sub(all[j]!, all[i]!)) : Infinity
    distance[start] = 0
    while (done.size < count + 2) {
      let current = -1
      for (let i = 0; i < count + 2; i++) if (!done.has(i) && (current < 0 || distance[i]! < distance[current]!)) current = i
      if (current < 0 || distance[current] === Infinity) return null
      if (current === goal) break
      done.add(current)
      for (let next = 0; next < count + 2; next++) {
        if (done.has(next) || next === start) continue
        const step = cost(current, next)
        if (distance[current]! + step < distance[next]!) { distance[next] = distance[current]! + step; previous[next] = current }
      }
    }
    const path: SitePoint[] = []
    for (let at = goal; at >= 0; at = previous[at]!) path.unshift(all[at]!)
    return path[0] === from ? path : null
  }

  // Greedy route: from the current point, drive the nearest unvisited piece from its nearer end.
  const legs: SiteCoverageLeg[] = [], remaining = new Set(pieces.map((_, i) => i))
  let position: SitePoint | null = null, laneM = 0, transitM = 0
  while (remaining.size) {
    let best = -1, reverse = false, bestDistance = Infinity
    for (const i of remaining) {
      const piece = pieces[i]!
      for (const [end, flip] of [[piece.from, false], [piece.to, true]] as const) {
        const d = position ? length(sub(end, position)) : (flip ? Infinity : 0)
        if (d < bestDistance - 1e-9) { bestDistance = d; best = i; reverse = flip }
      }
    }
    const piece = pieces[best]!, from = reverse ? piece.to : piece.from, to = reverse ? piece.from : piece.to
    if (position) {
      const path = transit(position, from)
      if (!path) throw new RangeError('Site coverage cannot reach every lane piece with the declared clearance')
      legs.push({ kind: 'transit', pointsM: path })
      transitM += path.slice(1).reduce((sum, p, i) => sum + length(sub(p, path[i]!)), 0)
    }
    legs.push({ kind: 'lane', pointsM: [from, to] })
    laneM += length(sub(to, from))
    position = to
    remaining.delete(best)
  }
  const workableAreaM2 = keepOuts.length === 0 ? polygonAreaM2(boundaryM) : (() => {
    const allPolygons = [boundaryM, ...keepOuts]
    const allEdges = allPolygons.flatMap(edges)
    const xs: number[] = []
    for (const poly of allPolygons) for (const pt of poly) xs.push(pt[0])
    for (let i = 0; i < allEdges.length; i++) {
      const [a, b] = allEdges[i]!, d1 = sub(b, a)
      for (let j = i + 1; j < allEdges.length; j++) {
        const [c, d] = allEdges[j]!, d2 = sub(d, c), denom = cross(d1, d2)
        if (Math.abs(denom) <= 1e-12) continue
        const ca = sub(c, a), t = cross(ca, d2) / denom, u = cross(ca, d1) / denom
        if (t >= 0 && t <= 1 && u >= 0 && u <= 1) xs.push(a[0] + t * d1[0])
      }
    }
    xs.sort((a, b) => a - b)
    let area = 0
    for (let i = 0; i + 1 < xs.length; i++) {
      const dx = xs[i + 1]! - xs[i]!
      if (dx <= 1e-9) continue
      const xm = (xs[i]! + xs[i + 1]!) / 2
      const covered = subtract(
        insideIntervals([xm, 0], [0, 1], boundaryM),
        keepOuts.flatMap(zone => insideIntervals([xm, 0], [0, 1], zone)),
      )
      for (const [y0, y1] of covered) area += dx * (y1 - y0)
    }
    return Math.max(0, area)
  })()
  return {
    laneHeadingRad: heading,
    headlandM: headland,
    pieces: pieces.length,
    lanes: new Set(pieces.map(p => p.lane)).size,
    legs,
    laneM,
    transitM,
    /** Lane length times swath. Ends, overlaps between pieces and turns are not credited. */
    modeledCoveredAreaM2: laneM * swathM,
    workableAreaM2,
    modeledCoverageFraction: workableAreaM2 > 0 ? Math.min(1, laneM * swathM / workableAreaM2) : 0,
    limitations: ['flat-ground-only', 'greedy-piece-order', 'turns-not-planned', 'headland-and-keep-outs-must-be-surveyed', 'actual-coverage-requires-measured-cut-width'],
  }
}
