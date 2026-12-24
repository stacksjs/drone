import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { reviewCommissioningFolder } from '../../resources/functions/drone/diagnostics/commissioning-files'

export default defineCommand({
  name: 'commissioning:review <folder> <planSha256>',
  description: 'Compare measured commissioning results and evidence files with a fixed plan; never enables hardware',
  async handle(_options, folder, planSha256) {
    try {
      const report = await reviewCommissioningFolder(folder, planSha256)
      await printAsync(JSON.stringify(report, null, 2))
      if (!report.recordComplete) process.exitCode = 2
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
