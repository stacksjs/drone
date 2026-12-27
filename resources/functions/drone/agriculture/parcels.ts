import type { AgricultureParcel } from './types'
import type { VolumeXY } from '../volumes/types'
import { volumeBounds, volumeBoundsOverlap, volumeCross2D, volumeGeometryEpsilon, volumeInsideRing, volumeIntersectConvex, volumeOnSegment, volumeSamePoint, volumeSegmentsTouch, volumeSignedArea, volumeTriangulateRing } from '../volumes/geometry'

export type ParcelBounds = [number, number, number, number]
/** A convex part of an area. Holes carry weight -1. */
export interface AreaPiece { ring: VolumeXY[], weight: number, bounds?: ParcelBounds }

export function parcelRing(parcel: AgricultureParcel): VolumeXY[] {
  if ('polygonM' in parcel) return parcel.polygonM
  const [n0, e0, n1, e1] = parcel.boundsM
  return [[n0, e0], [n1, e0], [n1, e1], [n0, e1]]
}
/** Points on an edge belong to the parcel, so a point on a shared edge belongs to both. */
export function parcelContains(parcel: AgricultureParcel, point: VolumeXY) {
  if ('polygonM' in parcel) return volumeInsideRing(point, parcel.polygonM)
  return point[0] >= parcel.boundsM[0] && point[1] >= parcel.boundsM[1] && point[0] <= parcel.boundsM[2] && point[1] <= parcel.boundsM[3]
}
/** Why a ring is not one simple polygon, or null when it is. */
export function parcelRingProblem(ring: unknown): string | null {
  if (!Array.isArray(ring) || ring.length < 3 || ring.length > 64 || ring.some(p => !Array.isArray(p) || p.length !== 2 || p.some(n => typeof n !== 'number' || !Number.isFinite(n) || Math.abs(n) > 500))) return 'corners'
  const points = ring as VolumeXY[], next = (i: number) => points[(i + 1) % points.length]!
  if (points.some((p, i) => volumeSamePoint(p, next(i)))) return 'repeated corner'
  for (let i = 0; i < points.length; i++) {
    const prev = points[(i + points.length - 1) % points.length]!, curr = points[i]!, nxt = next(i)
    const edgeScale = Math.max(1, Math.hypot(curr[0] - prev[0], curr[1] - prev[1]), Math.hypot(nxt[0] - curr[0], nxt[1] - curr[1]))
    if (Math.abs(volumeCross2D(prev, curr, nxt)) < volumeGeometryEpsilon * edgeScale && !volumeOnSegment(curr, prev, nxt)) return 'crossing edges'
    for (let j = i + 1; j < points.length; j++) {
      if (j === i + 1 || i === 0 && j === points.length - 1) continue
      if (volumeSegmentsTouch(curr, nxt, points[j]!, next(j))) return 'crossing edges'
    }
  }
  if (Math.abs(volumeSignedArea(points)) < 1e-4) return 'area'
  return null
}
export function areaPieces(boundary: VolumeXY[], holes: VolumeXY[][] = []): AreaPiece[] {
  return [{ ring: boundary, weight: 1 }, ...holes.map(ring => ({ ring, weight: -1 }))].flatMap(({ ring, weight }) => volumeTriangulateRing(ring).map(triangle => ({ ring: triangle, weight, bounds: volumeBounds(triangle) })))
}
/** Exact overlap of two areas made of convex pieces, itself as convex pieces. */
export function intersectPieces(a: AreaPiece[], b: AreaPiece[]): AreaPiece[] {
  if (!a.length || !b.length) return []
  const other = b.map(piece => piece.bounds ? piece : { ...piece, bounds: volumeBounds(piece.ring) })
  const result: AreaPiece[] = []
  for (const piece of a) {
    const bounds = piece.bounds ?? volumeBounds(piece.ring)
    for (const o of other) {
      if (!volumeBoundsOverlap(bounds, o.bounds!)) continue
      const ring = volumeIntersectConvex(piece.ring, o.ring)
      if (ring.length >= 3 && Math.abs(volumeSignedArea(ring)) > 1e-12) result.push({ ring, weight: piece.weight * o.weight, bounds: volumeBounds(ring) })
    }
  }
  return result
}
export const piecesArea = (pieces: AreaPiece[]) => Math.max(0, pieces.reduce((sum, { ring, weight }) => sum + weight * Math.abs(volumeSignedArea(ring)), 0))
