import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { writeIndexMap } from '../../resources/functions/drone/agriculture/index-map'

export default defineCommand({
  name: 'agriculture:index <metadata> <directory>',
  description: 'Map a registered red and near-infrared band pair to a numeric NDVI GeoTIFF',
  async handle(_options, metadata, directory) {
    try {
      const report = await writeIndexMap(metadata, directory)
      await printAsync(JSON.stringify(report))
      process.exitCode = report.unknown ? 2 : 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Index unavailable. Check the band declarations, digests, raster data and new output directory.') }
      catch { /* Preserve failure status. */ }
    }
  },
})
