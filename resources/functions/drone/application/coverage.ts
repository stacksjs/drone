import type { ApplicationConfig, ApplicationRelease, ApplicationReport } from './types'
import type { RecordedApplicationRun } from './runtime-types'
import type { VolumeXY } from '../volumes/types'
import { gridCellBounds, gridExtentCount, volumeBounds, volumeBoundsOverlap, volumeClipHalfPlane, volumeCross2D, volumeIntersectConvex, volumeSignedArea, volumeTriangulateRing } from '../volumes/geometry'
import { validateApplicationConfig } from './planner'
import { validateApplicationRun } from './evidence'

export const applicationCoverageLimits = Object.freeze({ releases: 10001, cells: 512, pieces: 65536, operations: 12000000 })
const epsilon = 1e-12
interface Polygon { points: VolumeXY[], bounds: [number, number, number, number] }
function polygon(points: VolumeXY[]): Polygon | null { return points.length >= 3 && Math.abs(volumeSignedArea(points)) > epsilon ? { points, bounds: volumeBounds(points) } : null }
function releaseFields(value: unknown, fields: readonly string[]) {
  if (!value || typeof value !== 'object' || Object.getPrototypeOf(value) !== Object.prototype) throw new TypeError('Invalid application release record')
  let count = 0
  for (const key in value) if (!fields.includes(key) || ++count > fields.length) throw new TypeError('Invalid application release fields')
  for (const key of fields) { const descriptor = Object.getOwnPropertyDescriptor(value, key); if (!descriptor || !descriptor.enumerable || !('value' in descriptor)) throw new TypeError('Application release accessors or missing fields') }
  if (count !== fields.length || Object.getOwnPropertyNames(value).length !== fields.length || Object.getOwnPropertySymbols(value).length) throw new TypeError('Unsupported application release fields')
}
function tuple(value: unknown, size: number): value is number[] {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype || value.length !== size || Object.getOwnPropertyNames(value).length !== size + 1 || Object.getOwnPropertySymbols(value).length) return false
  for (let i = 0; i < size; i++) { const descriptor = Object.getOwnPropertyDescriptor(value, String(i)); if (!descriptor || !('value' in descriptor) || typeof descriptor.value !== 'number' || !Number.isFinite(descriptor.value) || Math.abs(descriptor.value) > 10000) return false }
  return true
}
/** Exact finite uniform-kernel audit of independently modeled emitted material. No host-estimate or sensor truth is inferred. */
export function processApplicationReleases(input: ApplicationConfig, source: readonly ApplicationRelease[], endAtMs: number, onExclusion?: (landedAtMs: number, cumulative: number) => void): ApplicationReport {
  const config = validateApplicationConfig(input)
  if (!Number.isSafeInteger(endAtMs) || endAtMs < 0 || endAtMs > 200000 || !Array.isArray(source) || source.length > applicationCoverageLimits.releases) throw new RangeError('Application release duration or resource bound')
  if (Object.getPrototypeOf(source) !== Array.prototype || Object.getOwnPropertyNames(source).length !== source.length + 1 || Object.getOwnPropertySymbols(source).length) throw new TypeError('Invalid application release array')
  const releases: ApplicationRelease[] = []
  let previous = -1
  for (let i = 0; i < source.length; i++) {
    const descriptor = Object.getOwnPropertyDescriptor(source, String(i))
    if (!descriptor || !('value' in descriptor)) throw new TypeError('Application release array accessors or gaps')
    const release = descriptor.value as ApplicationRelease
    const hasVelocity = !!release && Object.hasOwn(release, 'releaseVelocityMps')
    releaseFields(release, ['atMs', 'amount', 'positionM', 'yawRad', 'windMps', 'taskId', 'hostAvailable', 'positionEvidence', ...(hasVelocity ? ['releaseVelocityMps'] : [])])
    if (hasVelocity && !tuple(release.releaseVelocityMps, 2)) throw new TypeError('Invalid modeled release velocity')
    if (!Number.isSafeInteger(release.atMs) || release.atMs < 0 || release.atMs <= previous || release.atMs > endAtMs || typeof release.amount !== 'number' || !Number.isFinite(release.amount) || release.amount < 0 || release.amount > 1000 || !tuple(release.positionM, 3) || !tuple(release.windMps, 2) || typeof release.yawRad !== 'number' || !Number.isFinite(release.yawRad) || Math.abs(release.yawRad) > 1000 || (release.taskId !== null && (typeof release.taskId !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(release.taskId))) || typeof release.hostAvailable !== 'boolean' || release.positionEvidence !== 'modeled-plant-truth') throw new TypeError('Invalid modeled application release quantities or scope')
    releases.push(structuredClone(release)); previous = release.atMs
  }
  let operations = 0, storedPieces = 0
  function operation() { if (++operations > applicationCoverageLimits.operations) throw new RangeError('Exact application geometry operation budget exhausted') }
  function intersect(a: Polygon, b: Polygon): Polygon | null {
    operation()
    return volumeBoundsOverlap(a.bounds, b.bounds) ? polygon(volumeIntersectConvex(a.points, b.points)) : null
  }
  function subtract(subject: Polygon, clip: Polygon): Polygon[] {
    operation()
    if (!volumeBoundsOverlap(subject.bounds, clip.bounds)) return [subject]
    const result: Polygon[] = [], orientation = volumeSignedArea(clip.points) >= 0 ? 1 : -1
    let inside: Polygon | null = subject
    for (let i = 0; i < clip.points.length && inside; i++) {
      const a = clip.points[i]!, b = clip.points[(i + 1) % clip.points.length]!
      const outside = polygon(volumeClipHalfPlane(inside.points, p => -orientation * volumeCross2D(a, b, p)))
      if (outside) result.push(outside)
      inside = polygon(volumeClipHalfPlane(inside.points, p => orientation * volumeCross2D(a, b, p)))
    }
    return result
  }
  function containsConvex(outer: Polygon, inner: Polygon): boolean {
    if (inner.bounds[0] < outer.bounds[0] - 1e-12 || inner.bounds[1] < outer.bounds[1] - 1e-12
      || inner.bounds[2] > outer.bounds[2] + 1e-12 || inner.bounds[3] > outer.bounds[3] + 1e-12) return false
    const pts = outer.points, orient = volumeSignedArea(pts) >= 0 ? 1 : -1
    for (const p of inner.points) {
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i]!, b = pts[(i + 1) % pts.length]!
        if (orient * volumeCross2D(a, b, p) < -1e-12) return false
      }
    }
    return true
  }
  function unionAdd(union: Polygon[], value: Polygon) {
    for (const existing of union) {
      if (containsConvex(existing, value)) return
    }
    let pending = [value]
    for (const existing of union) {
      const next: Polygon[] = []
      for (const piece of pending) {
        if (!containsConvex(existing, piece)) next.push(...subtract(piece, existing))
      }
      pending = next
      if (!pending.length) break
      if (pending.length + storedPieces > applicationCoverageLimits.pieces) throw new RangeError('Exact application geometry fragment budget exhausted')
    }
    storedPieces += pending.length
    if (storedPieces > applicationCoverageLimits.pieces) throw new RangeError('Exact application geometry fragment budget exhausted')
    union.push(...pending)
  }
  const field = volumeTriangulateRing(config.boundary).map(points => polygon(points)).filter((p): p is Polygon => p !== null)
  const exclusions = config.exclusions.flatMap(ring => volumeTriangulateRing(ring).map(points => polygon(points)).filter((p): p is Polygon => p !== null))
  function support(value: Polygon) {
    let fieldArea = 0, excludedArea = 0
    for (const triangle of field) {
      const clipped = intersect(value, triangle)
      if (!clipped) continue
      fieldArea += Math.abs(volumeSignedArea(clipped.points))
      for (const excluded of exclusions) { const area = intersect(clipped, excluded); if (area) excludedArea += Math.abs(volumeSignedArea(area.points)) }
    }
    return { fieldArea, excludedArea, treatableArea: Math.max(0, fieldArea - excludedArea) }
  }
  const zones = config.prescription.map(zone => ({ zone, polygons: volumeTriangulateRing(zone.polygon).map(points => polygon(points)).filter((p): p is Polygon => p !== null) }))
  const [nMin, eMin, nMax, eMax] = volumeBounds(config.boundary), resolution = config.gridResolutionM
  const rows = gridExtentCount(nMin, nMax, resolution), columns = gridExtentCount(eMin, eMax, resolution)
  if (rows * columns > applicationCoverageLimits.cells) throw new RangeError('Application coverage exceeds 512 cells')
  const cells: { report: ApplicationReport['cells'][number], rectangle: Polygon, empty: boolean, fullyTreatable: boolean, passes: Map<string, Polygon[]>, unknown: Polygon[] }[] = []
  let fieldAreaM2 = 0, treatableAreaM2 = 0
  for (let row = 0; row < rows; row++) for (let column = 0; column < columns; column++) {
    const [northMin, eastMin, northMax, eastMax] = gridCellBounds(nMin, eMin, nMax, eMax, resolution, row, column, rows, columns)
    const rectangle = polygon([[northMin, eastMin], [northMax, eastMin], [northMax, eastMax], [northMin, eastMax]])!, area = support(rectangle)
    const rectArea = Math.abs(volumeSignedArea(rectangle.points))
    const empty = area.fieldArea <= epsilon
    const fullyTreatable = !empty && area.excludedArea <= epsilon && Math.abs(area.fieldArea - rectArea) <= epsilon
    let prescribedAmount = 0
    const prescriptionIds: string[] = []
    if (!empty) {
      for (const zone of zones) {
        let zoneArea = 0
        for (const triangle of zone.polygons) {
          const clipped = intersect(rectangle, triangle)
          if (clipped) zoneArea += fullyTreatable ? Math.abs(volumeSignedArea(clipped.points)) : support(clipped).treatableArea
        }
        if (zoneArea > epsilon) { prescribedAmount += zoneArea * zone.zone.ratePerHa / 10000; prescriptionIds.push(zone.zone.id) }
      }
    }
    cells.push({ rectangle, empty, fullyTreatable, passes: new Map(), unknown: [], report: { id: `cell-${row}-${column}`, boundsM: [northMin, eastMin, northMax, eastMax], areaM2: area.fieldArea, excludedAreaM2: area.excludedArea, coveredAreaM2: 0, overlapAreaM2: 0, depositedAmount: 0, excludedAmount: 0, prescribedAmount, dosePerHa: null, prescriptionIds } })
    fieldAreaM2 += area.fieldArea; treatableAreaM2 += area.treatableArea
  }
  let emittedAmount = 0, inFieldAmount = 0, excludedAmount = 0, outsideAmount = 0, inFlightAmount = 0
  const kernelArea = config.implement.swathM * config.implement.footprintLengthM
  for (const release of releases) {
    emittedAmount += release.amount
    if (release.amount === 0) continue
    if (release.atMs + config.implement.fallTimeS * 1000 > endAtMs) { inFlightAmount += release.amount; continue }
    const fall = config.implement.fallTimeS
    const north = release.positionM[0] + (release.windMps[0] + (release.releaseVelocityMps?.[0] ?? 0)) * fall
    const east = release.positionM[1] + (release.windMps[1] + (release.releaseVelocityMps?.[1] ?? 0)) * fall
    const cos = Math.cos(release.yawRad), sin = Math.sin(release.yawRad)
    const halfLength = config.implement.footprintLengthM / 2, halfWidth = config.implement.swathM / 2
    const kernel = polygon(([[-halfLength, -halfWidth], [halfLength, -halfWidth], [halfLength, halfWidth], [-halfLength, halfWidth]] as VolumeXY[]).map(([along, across]) => [north + along * cos - across * sin, east + along * sin + across * cos]))!
    const area = support(kernel), density = release.amount / kernelArea
    inFieldAmount += density * area.treatableArea; excludedAmount += density * area.excludedArea; outsideAmount += density * Math.max(0, kernelArea - area.fieldArea)
    if (area.excludedArea > 0) onExclusion?.(release.atMs + fall * 1000, excludedAmount)
    const [kMinN, kMinE, kMaxN, kMaxE] = kernel.bounds
    const rowStart = Math.max(0, Math.floor((nMax - kMaxN) / resolution))
    const rowEnd = Math.min(rows - 1, Math.floor((nMax - kMinN) / resolution))
    const colStart = Math.max(0, Math.floor((kMinE - eMin) / resolution))
    const colEnd = Math.min(columns - 1, Math.floor((kMaxE - eMin) / resolution))
    for (let row = rowStart; row <= rowEnd; row++) for (let column = colStart; column <= colEnd; column++) {
      const cell = cells[row * columns + column]!
      if (cell.empty) continue
      const clipped = intersect(kernel, cell.rectangle)
      if (!clipped) continue
      if (cell.fullyTreatable) {
        cell.report.depositedAmount += density * Math.abs(volumeSignedArea(clipped.points))
      }
      else {
        const landed = support(clipped)
        cell.report.depositedAmount += density * landed.treatableArea
        cell.report.excludedAmount += density * landed.excludedArea
      }
      if (release.taskId?.startsWith('apply-')) {
        const pass = cell.passes.get(release.taskId) ?? []
        unionAdd(pass, clipped); cell.passes.set(release.taskId, pass)
      }
      else unionAdd(cell.unknown, clipped)
    }
  }
  let coveredAreaM2 = 0, overlapAreaM2 = 0
  for (const cell of cells) {
    if (cell.empty) continue
    const union: Polygon[] = [], overlap: Polygon[] = []
    let cellSourcePieces = cell.unknown.length
    for (const pass of cell.passes.values()) {
      cellSourcePieces += pass.length
      for (const piece of pass) {
        for (const previousPiece of union) { const intersection = intersect(piece, previousPiece); if (intersection) unionAdd(overlap, intersection) }
      }
      for (const piece of pass) unionAdd(union, piece)
    }
    for (const piece of cell.unknown) unionAdd(union, piece)
    if (cell.fullyTreatable) {
      for (const piece of union) cell.report.coveredAreaM2 += Math.abs(volumeSignedArea(piece.points))
      for (const piece of overlap) cell.report.overlapAreaM2 += Math.abs(volumeSignedArea(piece.points))
    }
    else {
      for (const piece of union) cell.report.coveredAreaM2 += support(piece).treatableArea
      for (const piece of overlap) cell.report.overlapAreaM2 += support(piece).treatableArea
    }
    // Release finished cell fragments and reclaim their live piece budget.
    storedPieces = Math.max(0, storedPieces - cellSourcePieces - union.length - overlap.length)
    cell.passes.clear()
    cell.unknown.length = 0
    const treatable = Math.max(0, cell.report.areaM2 - cell.report.excludedAreaM2)
    if (treatable > epsilon) cell.report.dosePerHa = cell.report.depositedAmount * 10000 / treatable
    coveredAreaM2 += cell.report.coveredAreaM2; overlapAreaM2 += cell.report.overlapAreaM2
  }
  return { version: 1, unit: config.material.unit, fieldAreaM2, treatableAreaM2, coveredAreaM2, missedAreaM2: Math.max(0, treatableAreaM2 - coveredAreaM2), overlapAreaM2, emittedAmount, inFieldAmount, excludedAmount, outsideAmount, inFlightAmount, conservationError: emittedAmount - inFieldAmount - excludedAmount - outsideAmount - inFlightAmount, cells: cells.map(cell => cell.report), coverageEvidence: 'modeled-deposition-truth', physicalApplicationVerified: false,
    limitations: [
      'Uniform rectangular deposition kernels use independent modeled release pose and yaw, advected by declared wind times fixed fall time. No measured deposition, droplet/granule distribution, evaporation, turbulence or physical drift has been validated.',
      'Positive material still in transport at the audit epoch is in-flight. Treatable in-field, excluded and outside amounts remain disjoint and are never discarded from conservation.',
      'Coverage is exact clipped polygon union within floating-point tolerance. Overlap is union support reached by at least two distinct apply-* task IDs, not repeated 20 ms stamps of the same pass. Unknown, return and dry task scope does not invent a new pass.',
      'Cell area includes field support; excludedArea is its excluded subset. Dose uses treatable support only. Prescription amount is clipped zone support times explicit rate; unprescribed and missed support remain visible.',
      'These are independent simulation-truth coverage and amounts, separate from the quantized host measured-flow ledger. They do not authenticate sensor production, physical delivery or field dose.',
      'Exact geometry has explicit operation and fragment limits and fails on exhaustion. Polygons below 1e-12 square metres are below numerical resolution.',
    ] }
}
export function processApplication(input: RecordedApplicationRun, onExclusion?: (landedAtMs: number, cumulative: number) => void): ApplicationReport {
  const run = validateApplicationRun(input)
  return processApplicationReleases(run.config, run.releases, run.shutdown.finalAtMs, onExclusion)
}
