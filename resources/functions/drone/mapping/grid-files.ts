import { checkpointLimits, evaluateElevationGrid } from './checkpoints'
import { readMissionFile } from '../missions/files'
import { readGeoTiffFile } from '../volumes/files'
import { surfaceImportLimits } from '../volumes/import'

export async function readCheckedGrid(format: string | undefined, grid: string, metadata: string, checkpoints: string) {
  if (format !== 'asc' && format !== 'geotiff') throw new TypeError('Invalid grid format')
  const text = (path: string, maxBytes: number) => readMissionFile(path, { maxBytes, preserveBom: true })
  return evaluateElevationGrid(
    format === 'asc' ? await text(grid, surfaceImportLimits.textBytes) : await readGeoTiffFile(grid),
    await text(metadata, checkpointLimits.metadataBytes),
    await text(checkpoints, checkpointLimits.bytes),
  )
}
