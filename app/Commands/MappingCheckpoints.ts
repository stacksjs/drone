import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { checkElevationGrid, checkpointLimits } from '../../resources/functions/drone/mapping/checkpoints'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { readGeoTiffFile } from '../../resources/functions/drone/volumes/files'
import { surfaceImportLimits } from '../../resources/functions/drone/volumes/import'

export default defineCommand({
  name: 'mapping:checkpoints <grid> <metadata> <checkpoints>',
  description: 'Compare a declared elevation grid with held-out survey points offline',
  options: { '--format <name>': 'Required grid format, asc or geotiff' },
  async handle(options, grid, metadata, checkpoints) {
    try {
      if (options.format !== 'asc' && options.format !== 'geotiff') throw new TypeError('Invalid format')
      const text = (path: string, maxBytes: number) => readMissionFile(path, { maxBytes, preserveBom: true })
      const result = await checkElevationGrid(
        options.format === 'asc' ? await text(grid, surfaceImportLimits.textBytes) : await readGeoTiffFile(grid),
        await text(metadata, checkpointLimits.metadataBytes),
        await text(checkpoints, checkpointLimits.bytes),
      )
      await printAsync(JSON.stringify(result))
      process.exitCode = result.counts.within === result.total ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Elevation check unavailable. Check files, format, hashes, reference and survey declarations.') }
      catch { /* Keep failure status when the diagnostic stream closes. */ }
    }
  },
})
