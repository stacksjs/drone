import { checkpointLimits, evaluateElevationGrid } from './checkpoints'
import { readMissionFile } from '../missions/files'
import { parseJsonSafe } from '../shared/browser-files'
import { readGeoTiffFile } from '../volumes/files'
import { importGeoTiffSurface } from '../volumes/geotiff'
import { importGridSurface, surfaceImportLimits } from '../volumes/import'
import { validateSurfaceMetadata } from '../volumes/validation'

export async function readCheckedGrid(format: string | undefined, grid: string, metadata: string, checkpoints: string) {
  if (format !== 'asc' && format !== 'geotiff') throw new TypeError('Invalid grid format')
  const text = (path: string, maxBytes: number) => readMissionFile(path, { maxBytes, preserveBom: true })
  return evaluateElevationGrid(
    format === 'asc' ? await text(grid, surfaceImportLimits.textBytes) : await readGeoTiffFile(grid),
    await text(metadata, checkpointLimits.metadataBytes),
    await text(checkpoints, checkpointLimits.bytes),
  )
}

/** Read an elevation grid with its declared reference. Its hash must match the metadata. */
export async function readSurfaceGrid(format: string | undefined, grid: string, metadata: string) {
  if (format !== 'asc' && format !== 'geotiff') throw new TypeError('Invalid grid format')
  const declaration = await readMissionFile(metadata, { maxBytes: checkpointLimits.metadataBytes, preserveBom: true })
  const surface = format === 'asc'
    ? await importGridSurface(await readMissionFile(grid, { maxBytes: surfaceImportLimits.textBytes, preserveBom: true }), validateSurfaceMetadata(parseJsonSafe(declaration, () => { throw new TypeError('Invalid grid metadata JSON') })))
    : await importGeoTiffSurface(await readGeoTiffFile(grid), declaration)
  if (surface.geometry.kind !== 'cell-grid') throw new TypeError('Expected a cell grid')
  return { metadata: surface.metadata, geometry: surface.geometry }
}
