import type { VolumeXY } from './types'

// Local metre arithmetic, anchored shoelace area and explicit operation budgets avoid map-coordinate cancellation.
export const volumeGeometryEpsilon = 1e-9
export function volumeCross2D(a: VolumeXY, b: VolumeXY, c: VolumeXY): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
}
export function volumeSignedArea(points: VolumeXY[]): number {
  const a = points[0]!
  let sum = 0
  for (let i = 1; i + 1 < points.length; i++) sum += volumeCross2D(a, points[i]!, points[i + 1]!) / 2
  return sum
}
export function volumeSamePoint(a: VolumeXY, b: VolumeXY): boolean {
  return Math.abs(a[0] - b[0]) <= volumeGeometryEpsilon && Math.abs(a[1] - b[1]) <= volumeGeometryEpsilon
}
export function volumeOnSegment(p: VolumeXY, a: VolumeXY, b: VolumeXY): boolean {
  return Math.abs(volumeCross2D(a, b, p)) <= volumeGeometryEpsilon * Math.max(1, Math.hypot(b[0] - a[0], b[1] - a[1]))
    && p[0] >= Math.min(a[0], b[0]) - volumeGeometryEpsilon && p[0] <= Math.max(a[0], b[0]) + volumeGeometryEpsilon
    && p[1] >= Math.min(a[1], b[1]) - volumeGeometryEpsilon && p[1] <= Math.max(a[1], b[1]) + volumeGeometryEpsilon
}
export function volumeSegmentsTouch(a: VolumeXY, b: VolumeXY, c: VolumeXY, d: VolumeXY): boolean {
  const abC = volumeCross2D(a, b, c), abD = volumeCross2D(a, b, d), cdA = volumeCross2D(c, d, a), cdB = volumeCross2D(c, d, b)
  return ((abC > 0 && abD < 0 || abC < 0 && abD > 0) && (cdA > 0 && cdB < 0 || cdA < 0 && cdB > 0))
    || volumeOnSegment(c, a, b) || volumeOnSegment(d, a, b) || volumeOnSegment(a, c, d) || volumeOnSegment(b, c, d)
}
export function volumeInsideRing(p: VolumeXY, ring: VolumeXY[]): boolean {
  let inside = false
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i]!, b = ring[j]!
    if (volumeOnSegment(p, a, b)) return true
    if ((a[1] > p[1]) !== (b[1] > p[1]) && p[0] < (b[0] - a[0]) * (p[1] - a[1]) / (b[1] - a[1]) + a[0]) inside = !inside
  }
  return inside
}
export function volumeCleanPolygon(input: VolumeXY[]): VolumeXY[] {
  const out: VolumeXY[] = []
  for (const p of input) if (!out.length || !volumeSamePoint(p, out[out.length - 1]!)) out.push(p)
  if (out.length > 1 && volumeSamePoint(out[0]!, out[out.length - 1]!)) out.pop()
  return out
}
export function volumeTriangulateRing(input: VolumeXY[]): VolumeXY[][] {
  const ring = input.map(p => [...p] as VolumeXY)
  if (volumeSignedArea(ring) < 0) ring.reverse()
  // Collinear boundary vertices do not create positive-area ears.
  function pruneCollinear() {
    let changed = true
    while (changed && ring.length > 3) {
      changed = false
      for (let i = 0; i < ring.length; i++) {
        if (volumeOnSegment(ring[i]!, ring[(i + ring.length - 1) % ring.length]!, ring[(i + 1) % ring.length]!)) {
          ring.splice(i, 1); changed = true; break
        }
      }
    }
  }
  pruneCollinear()
  const triangles: VolumeXY[][] = []
  while (ring.length > 3) {
    let found = false
    for (let i = 0; i < ring.length; i++) {
      const prevIdx = (i + ring.length - 1) % ring.length, nextIdx = (i + 1) % ring.length
      const a = ring[prevIdx]!, b = ring[i]!, c = ring[nextIdx]!
      const abLen = Math.hypot(b[0] - a[0], b[1] - a[1]), bcLen = Math.hypot(c[0] - b[0], c[1] - b[1]), caLen = Math.hypot(a[0] - c[0], a[1] - c[1])
      const earTol = volumeGeometryEpsilon * Math.max(1, abLen, bcLen, caLen)
      if (volumeCross2D(a, b, c) <= earTol) continue
      const tolAb = -volumeGeometryEpsilon * Math.max(1, abLen)
      const tolBc = -volumeGeometryEpsilon * Math.max(1, bcLen)
      const tolCa = -volumeGeometryEpsilon * Math.max(1, caLen)
      if (ring.some((p, index) => index !== i && index !== prevIdx && index !== nextIdx
        && volumeCross2D(a, b, p) >= tolAb && volumeCross2D(b, c, p) >= tolBc && volumeCross2D(c, a, p) >= tolCa)) continue
      triangles.push([a, b, c]); ring.splice(i, 1); found = true; break
    }
    if (!found) throw new Error('Volume boundary cannot be triangulated within numerical resolution')
    pruneCollinear()
  }
  if (ring.length === 3 && Math.abs(volumeSignedArea(ring)) > 1e-15) {
    triangles.push(ring)
  }
  if (!triangles.length) throw new Error('Volume boundary cannot be triangulated within numerical resolution')
  return triangles
}
export function volumeClipHalfPlane(input: VolumeXY[], value: (point: VolumeXY) => number): VolumeXY[] {
  const out: VolumeXY[] = []
  for (let i = 0; i < input.length; i++) {
    const a = input[i]!, b = input[(i + 1) % input.length]!, da = value(a), db = value(b)
    if (da >= 0) out.push(a)
    if (da >= 0 !== db >= 0) {
      const t = da / (da - db)
      out.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])])
    }
  }
  return volumeCleanPolygon(out)
}
export function volumeIntersectConvex(subject: VolumeXY[], clip: VolumeXY[]): VolumeXY[] {
  let out = subject
  const orientation = volumeSignedArea(clip) >= 0 ? 1 : -1
  for (let i = 0; i < clip.length && out.length >= 3; i++) {
    const a = clip[i]!, b = clip[(i + 1) % clip.length]!
    out = volumeClipHalfPlane(out, p => orientation * volumeCross2D(a, b, p))
  }
  return out.length >= 3 ? out : []
}
export function volumeBounds(points: VolumeXY[]): [number, number, number, number] {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity
  for (const p of points) { minX = Math.min(minX, p[0]); minY = Math.min(minY, p[1]); maxX = Math.max(maxX, p[0]); maxY = Math.max(maxY, p[1]) }
  return [minX, minY, maxX, maxY]
}
export function volumeBoundsOverlap(a: [number, number, number, number], b: [number, number, number, number], tolerance = 0): boolean {
  return a[0] <= b[2] + tolerance && b[0] <= a[2] + tolerance && a[1] <= b[3] + tolerance && b[1] <= a[3] + tolerance
}
/** Partition count along one axis, guarding against IEEE-754 overshoot (e.g. 0.3 / 0.1 -> 3.0000000000000004). */
export function gridExtentCount(min: number, max: number, resolution: number): number {
  return Math.max(1, Math.ceil((max - min) / resolution - 1e-12))
}
/** Cell bounds [northMin, eastMin, northMax, eastMax] clamped on the final row/column to exact extent limits. */
export function gridCellBounds(
  northMin: number,
  eastMin: number,
  northMax: number,
  eastMax: number,
  resolution: number,
  row: number,
  column: number,
  rows: number,
  columns: number,
): [number, number, number, number] {
  const n1 = northMax - row * resolution
  const n0 = row === rows - 1 ? northMin : Math.max(northMin, n1 - resolution)
  const e0 = eastMin + column * resolution
  const e1 = column === columns - 1 ? eastMax : Math.min(eastMax, e0 + resolution)
  return [n0, e0, n1, e1]
}
