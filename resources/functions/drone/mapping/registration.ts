import type { VolumeXY } from '../volumes/types'
import type { LandmarkGrid } from './landmark-reach'
import { landmarkReach } from './landmark-reach'
import { id, int, record } from '../agriculture/patrol-input'
import { volumeCross2D, volumeInsideRing, volumeSignedArea } from '../volumes/geometry'

function invalid(): never { throw new TypeError('Invalid planar registration evidence') }
function scalar(value: unknown, low: number, high: number) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high) invalid()
  return value
}

function normalize(points: VolumeXY[]) {
  const x = points.reduce((sum, p) => sum + p[0], 0) / 4, y = points.reduce((sum, p) => sum + p[1], 0) / 4
  const scale = Math.max(...points.map(p => Math.max(Math.abs(p[0] - x), Math.abs(p[1] - y))))
  if (scale < 1) invalid()
  const values: VolumeXY[] = points.map(p => [(p[0] - x) / scale, (p[1] - y) / scale])
  const sign = Math.sign(volumeCross2D(values[0]!, values[1]!, values[2]!))
  for (let i = 0; i < 4; i++) {
    if (sign * volumeCross2D(values[i]!, values[(i + 1) % 4]!, values[(i + 2) % 4]!) < 1e-5) invalid()
  }
  return { x, y, scale, sign, values }
}

// Map a convex quadrilateral to its corresponding image quadrilateral.
// Both frames have positive y down. Solve in dimensionless centred coordinates.
export function fitQuadrilateral(source: VolumeXY[], target: VolumeXY[]) {
  const a = normalize(source), b = normalize(target)
  if (a.sign !== b.sign) invalid()
  const rows = a.values.flatMap(([x, y], i) => {
    const [u, v] = b.values[i]!
    return [[x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]]
  })
  for (let column = 0; column < 8; column++) {
    let best = column
    for (let i = column + 1; i < 8; i++) if (Math.abs(rows[i]![column]!) > Math.abs(rows[best]![column]!)) best = i
    const pivot = rows[best]!, divisor = pivot[column]!
    if (Math.abs(divisor) < 1e-9) invalid()
    rows[best] = rows[column]!
    rows[column] = pivot
    for (let j = column; j <= 8; j++) pivot[j] = pivot[j]! / divisor
    for (const row of rows) {
      if (row === pivot) continue
      const factor = row[column]!
      for (let j = column; j <= 8; j++) row[j] = row[j]! - factor * pivot[j]!
    }
  }
  const h = rows.map(row => row[8]!)
  const project = (point: VolumeXY): VolumeXY => {
    const x = (point[0] - a.x) / a.scale, y = (point[1] - a.y) / a.scale
    const w = 1 + h[6]! * x + h[7]! * y
    if (!(w > 1e-6)) invalid()
    return [b.x + b.scale * (h[0]! * x + h[1]! * y + h[2]!) / w, b.y + b.scale * (h[3]! * x + h[4]! * y + h[5]!) / w]
  }
  for (const [i, p] of source.entries()) {
    const result = project(p)
    if (!(Math.hypot(result[0] - target[i]![0], result[1] - target[i]![1]) < 1e-5)) invalid()
  }
  return project
}

export interface PlanarMark {
  eastMm: number
  northMm: number
  x: number
  y: number
}

/** Raw inverse residuals only. This diagnostic cannot produce a registered plane or a map. */
export function measurePlanarOffsets(control: PlanarMark[], checks: PlanarMark[]) {
  if (control.length !== 4 || !checks.length || checks.length > 128) invalid()
  const positions = new Set<string>(), pixels = new Set<string>()
  function mark(p: PlanarMark) {
    const position: VolumeXY = [int(p.eastMm, 100000000, 900000000), -int(p.northMm, 0, 1e10)]
    const pixel: VolumeXY = [scalar(p.x, 0, 16384), scalar(p.y, 0, 16384)]
    if (positions.has(position.join()) || pixels.has(pixel.join())) invalid()
    positions.add(position.join())
    pixels.add(pixel.join())
    return { position, pixel }
  }
  const corners = control.map(mark)
  const ground = corners.map(p => p.position), image = corners.map(p => p.pixel)
  const reverse = fitQuadrilateral(image, ground)
  return checks.map(p => checkOffset(mark(p), ground, image, reverse))
}

function checkOffset(p: { position: VolumeXY, pixel: VolumeXY }, ground: VolumeXY[], image: VolumeXY[], reverse: (pixel: VolumeXY) => VolumeXY) {
  if (!volumeInsideRing(p.position, ground) || !volumeInsideRing(p.pixel, image)) invalid()
  const [east, south] = reverse(p.pixel)
  const errorMm = Math.hypot(east - p.position[0], south - p.position[1])
  if (!Number.isFinite(errorMm)) invalid()
  return { eastMm: east - p.position[0], northMm: p.position[1] - south, errorMm }
}

/** Pixel coordinates start at the top-left outer edge. The first sample centre is (0.5, 0.5). */
export function registerPlane(input: unknown, width: number, height: number, toleranceMm: number) {
  const evidence = record(input, 'control checks')
  if (!Array.isArray(evidence.control) || evidence.control.length !== 4 || !Array.isArray(evidence.checks)
    || evidence.checks.length < 3 || evidence.checks.length > 128) invalid()
  const ids = new Set<string>(), points = new Set<string>(), pixels = new Set<string>()
  function read(value: unknown) {
    const p = record(value, 'id eastMm northMm x y boundMm')
    const key = id(p.id), position: VolumeXY = [int(p.eastMm, 100000000, 900000000), -int(p.northMm, 0, 1e10)]
    const pixel: VolumeXY = [scalar(p.x, 0, width), scalar(p.y, 0, height)]
    if (ids.has(key) || points.has(position.join()) || pixels.has(pixel.join())) invalid()
    ids.add(key)
    points.add(position.join())
    pixels.add(pixel.join())
    return { key, position, pixel, boundMm: int(p.boundMm, 0, toleranceMm) }
  }
  const control = evidence.control.map(read), checks = evidence.checks.map(read)
  const ground = control.map(p => p.position), image = control.map(p => p.pixel)
  const forward = fitQuadrilateral(ground, image), reverse = fitQuadrilateral(image, ground)
  const maxControl = Math.max(...control.map(p => p.boundMm))
  // Require a check triangle spanning at least 1% of the fitted footprint.
  let first = checks[0]!.position, second = checks[1]!.position, longest = 0
  for (const [i, a] of checks.entries()) {
    for (let j = i + 1; j < checks.length; j++) {
      const b = checks[j]!.position
      const length = Math.hypot(a.position[0] - b[0], a.position[1] - b[1])
      if (length > longest) { longest = length; first = a.position; second = b }
    }
  }
  const extent = 2 * Math.abs(volumeSignedArea(ground))
  if (!checks.some(p => Math.abs(volumeCross2D(first, second, p.position)) >= 0.01 * extent)) invalid()
  const offsets = checks.map(p => {
    const offset = checkOffset(p, ground, image, reverse)
    if (!(offset.errorMm + p.boundMm + maxControl <= toleranceMm)) invalid()
    return offset
  })
  const residuals = checks.map((p, i) => ({ id: p.key, errorMm: offsets[i]!.errorMm, boundMm: p.boundMm }))
  let minEast = Infinity, maxEast = -Infinity, minSouth = Infinity, maxSouth = -Infinity
  for (const [gx, gy] of ground) {
    if (gx < minEast) minEast = gx
    if (gx > maxEast) maxEast = gx
    if (gy < minSouth) minSouth = gy
    if (gy > maxSouth) maxSouth = gy
  }
  const invMaxSide = 1 / Math.max(width, height)
  function sample(eastMm: number, northMm: number) {
    const southMm = -northMm
    if (eastMm < minEast || eastMm > maxEast || southMm < minSouth || southMm > maxSouth) return null
    const point: VolumeXY = [eastMm, southMm]
    if (!volumeInsideRing(point, ground)) return null
    const [u, v] = forward(point)
    if (u < 0 || u >= width || v < 0 || v >= height) return null
    return { u, v, x: Math.floor(u), y: Math.floor(v), margin: Math.min(u, width - u, v, height - v) * invMaxSide }
  }
  function pixelCentre(x: number, y: number) {
    const [eastMm, southMm] = reverse([x + 0.5, y + 0.5])
    return { eastMm, northMm: -southMm }
  }
  return { sample, pixelCentre, residuals, maxControl, control, checks, offsets }
}

/** Compare the same surveyed location across visits, even under different point IDs. */
export function campaignCheckpoints(toleranceMm: number) {
  type Observation = { visit: number, image: number, check: number, eastMm: number, northMm: number }
  const locations = new Map<string, Observation[]>()
  const repeated = new Set<string>()
  const comparisons = new Map<string, { from: number, to: number, sites: Map<string, VolumeXY>, maxShiftMm: number }>()
  let observations = 0, sumSquares = 0, maxErrorMm = 0, pairs = 0
  let largestShift: { from: Observation, to: Observation, distanceMm: number } | null = null
  function add(plane: ReturnType<typeof registerPlane>, visit: number, image: number) {
    for (const [check, offset] of plane.offsets.entries()) {
      const key = plane.checks[check]!.position.join()
      const prior = locations.get(key) ?? []
      const to = { visit, image, check, eastMm: offset.eastMm, northMm: offset.northMm }
      observations++
      sumSquares += offset.errorMm ** 2
      maxErrorMm = Math.max(maxErrorMm, offset.errorMm)
      for (const from of prior) {
        if (from.visit === visit) continue
        repeated.add(key)
        pairs++
        const distanceMm = Math.hypot(to.eastMm - from.eastMm, to.northMm - from.northMm)
        // Scouting compares cover to visit zero and tracks patches between neighbours.
        if (from.visit === 0 || from.visit === visit - 1) {
          const pair = from.visit + '/' + visit
          const entry = comparisons.get(pair) ?? { from: from.visit, to: visit, sites: new Map<string, VolumeXY>(), maxShiftMm: 0 }
          entry.sites.set(key, plane.checks[check]!.position)
          entry.maxShiftMm = Math.max(entry.maxShiftMm, distanceMm)
          comparisons.set(pair, entry)
        }
        if (!largestShift || distanceMm > largestShift.distanceMm) largestShift = { from, to, distanceMm }
      }
      prior.push(to)
      locations.set(key, prior)
    }
  }
  function report(grid?: LandmarkGrid) {
    return {
      toleranceMm, observations, locations: locations.size, repeatedLocations: repeated.size, pairs,
      observationRmseMm: observations > 0 ? Math.sqrt(sumSquares / observations) : 0, maxErrorMm, largestShift,
      comparisons: Array.from(comparisons.values(), ({ from, to, sites, maxShiftMm }) =>
        ({ from, to, locations: sites.size, maxShiftMm, ...(grid ? { withinReach: landmarkReach(grid, sites.values()) } : {}) })),
    }
  }
  return { add, report }
}
