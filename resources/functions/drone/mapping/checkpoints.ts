import { parseJsonSafe } from '../shared/browser-files'
import { sha256Hex } from '../shared/digest'
import { importGeoTiffSurface } from '../volumes/geotiff'
import { importGridSurface } from '../volumes/import'
import { validateSurfaceMetadata, validateSurfaceReference } from '../volumes/validation'

export const checkpointLimits = Object.freeze({ points: 4096, bytes: 1048576, metadataBytes: 32768 })
function invalid(): never { throw new TypeError('Invalid elevation checkpoint evidence') }
const hash = sha256Hex
function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(key => !Object.hasOwn(value, key))) invalid()
}
function metres(value: unknown, min = -100000000, max = 100000000) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) invalid()
  return value
}

// Input positions are survey coordinates, never vehicle NED. A cell edge cannot
// establish which side contains the measured point, even with a zero bound.
function axis(position: number, start: number, step: number, count: number, radius: number) {
  const end = start + count * step
  // Decimal grid edges can round differently from a measured coordinate
  // (e.g. 3 * 0.1 versus 0.3). Never resolve such a tie by picking a side.
  const roundoff = 8 * Number.EPSILON * Math.max(1, Math.abs(start), Math.abs(position), count * step)
  const margin = radius + roundoff
  if (position + margin < start || position - margin > end) return 'outside'
  if (position - margin <= start || position + margin >= end) return 'ambiguous'
  const index = Math.floor((position - start) / step)
  if (index < 0 || index >= count || position - margin <= start + index * step || position + margin >= start + (index + 1) * step) return 'ambiguous'
  return index
}

/** Compare held-out elevations directly to an imported cell-area map. No fitting or resampling. */
export async function evaluateElevationGrid(source: string | Uint8Array, declaration: string, checkpoints: string) {
  if (typeof declaration !== 'string' || Buffer.byteLength(declaration) > checkpointLimits.metadataBytes
    || typeof checkpoints !== 'string' || Buffer.byteLength(checkpoints) > checkpointLimits.bytes) invalid()
  const input: unknown = parseJsonSafe(checkpoints, invalid)
  fields(input, ['version', 'independence', 'evidence', 'metadataSha256', 'reference', 'toleranceM', 'points'])
  if (input.version !== 1 || input.independence !== 'declared-held-out' || input.metadataSha256 !== hash(declaration)
    || !Array.isArray(input.points) || !input.points.length || input.points.length > checkpointLimits.points) invalid()
  const toleranceM = metres(input.toleranceM, 0, 100000)
  const reference = validateSurfaceReference(input.reference)
  const { metadata, geometry: grid } = typeof source === 'string'
    ? await importGridSurface(source, validateSurfaceMetadata(parseJsonSafe(declaration, invalid)))
    : await importGeoTiffSurface(source, declaration)
  const evidence = metadata.provenance.evidence === 'synthetic' ? 'synthetic' : 'operator-declared-survey'
  if (input.evidence !== evidence || grid.kind !== 'cell-grid' || JSON.stringify(reference) !== JSON.stringify(metadata.reference)
    || metadata.provenance.groundClassification.status !== 'declared') invalid()
  if (evidence === 'operator-declared-survey' && (metadata.provenance.acquisition.status !== 'external'
    || metadata.provenance.reconstructionOrMeshing.status !== 'external')) invalid()

  const ids = new Set<string>(), locations = new Set<string>()
  let sum = 0, squared = 0, maximum = 0, compared = 0
  const counts = { outside: 0, ambiguous: 0, nodata: 0, within: 0, exceeds: 0, uncertain: 0 }
  const rows = input.points.map((point: unknown, index: number) => {
    fields(point, ['id', 'eastM', 'northM', 'elevationM', 'horizontalBoundM', 'verticalBoundM'])
    const east = metres(point.eastM), north = metres(point.northM), height = metres(point.elevationM)
    const horizontal = metres(point.horizontalBoundM, 0, 100000), vertical = metres(point.verticalBoundM, 0, 100000)
    const location = `${east},${north}`
    if (typeof point.id !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(point.id) || ids.has(point.id) || locations.has(location)) invalid()
    ids.add(point.id)
    locations.add(location)
    const column = axis(east, grid.westM, grid.cellSizeM, grid.width, horizontal)
    const southRow = axis(north, grid.southM, grid.cellSizeM, grid.height, horizontal)
    function missing(status: 'outside' | 'ambiguous' | 'nodata') {
      counts[status]++
      return { index, status, residualM: null }
    }
    if (column === 'outside' || southRow === 'outside') return missing('outside')
    if (column === 'ambiguous' || southRow === 'ambiguous') return missing('ambiguous')
    const cell = grid.rows[grid.height - 1 - southRow]![column]
    if (cell == null) return missing('nodata')
    const residualM = cell - height, absolute = Math.abs(residualM)
    const status = absolute + vertical <= toleranceM ? 'within' : absolute - vertical > toleranceM ? 'exceeds' : 'uncertain'
    counts[status]++
    compared++
    sum += residualM
    squared += residualM * residualM
    maximum = Math.max(maximum, absolute)
    return { index, status, residualM }
  })
  const report = {
    version: 1, kind: 'elevation-checkpoint-comparison', evidence, independenceVerified: false, physicalAccuracyVerified: false,
    sourceSha256: metadata.provenance.sourceSha256, metadataSha256: input.metadataSha256, checkpointsSha256: hash(checkpoints),
    toleranceM, total: rows.length, compared, counts, rows,
    meanResidualM: compared ? sum / compared : null,
    rmseM: compared ? Math.sqrt(squared / compared) : null,
    maxAbsoluteResidualM: compared ? maximum : null,
  }
  return { grid, report }
}

export async function checkElevationGrid(source: string | Uint8Array, declaration: string, checkpoints: string) {
  return (await evaluateElevationGrid(source, declaration, checkpoints)).report
}
