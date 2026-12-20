import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { writeCellTrace } from '../../resources/functions/drone/mapping/cell-trace'

export default defineCommand({
  name: 'mapping:trace-cell <maps> <manifestSha256> <sample> <directory>',
  description: 'Verify registered photos and inspect one scouting cell across the baseline and latest visits',
  async handle(_options, maps, manifestSha256, sample, directory) {
    try {
      const report = await writeCellTrace(maps, manifestSha256, sample, directory)
      await printAsync(JSON.stringify(report))
      process.exitCode = report.partial ? 2 : 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Cell review failed. Check the original receipt, two or more visits, cell ID and new output directory.') }
      catch { /* Preserve failure status. */ }
    }
  },
})
