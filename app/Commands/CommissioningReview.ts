import { defineCommand } from '@stacksjs/cli'
import { print, printError } from '@stacksjs/cli/output'
import { reviewCommissioningFolder } from '../../resources/functions/drone/diagnostics/commissioning-files'

export default defineCommand({
  name: 'commissioning:review <folder> <planSha256>',
  description: 'Compare measured commissioning results and evidence files with a fixed plan; never enables hardware',
  async handle(_options, folder, planSha256) {
    try {
      const report = await reviewCommissioningFolder(folder, planSha256)
      print(JSON.stringify(report, null, 2))
      if (!report.recordComplete) process.exitCode = 2
    }
    catch (error) { printError(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
