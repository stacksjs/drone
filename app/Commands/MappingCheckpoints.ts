import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { readCheckedGrid } from '../../resources/functions/drone/mapping/grid-files'

export default defineCommand({
  name: 'mapping:checkpoints <grid> <metadata> <checkpoints>',
  description: 'Compare a declared elevation grid with held-out survey points offline',
  options: { '--format <name>': 'Required grid format, asc or geotiff' },
  async handle(options, grid, metadata, checkpoints) {
    try {
      const { report: result } = await readCheckedGrid(options.format, grid, metadata, checkpoints)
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
