import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { reviewGroundReturns } from '../../resources/functions/drone/agriculture/ground-returns'
import { reviewTrial } from '../../resources/functions/drone/agriculture/grower-trial'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:trial <report>',
  description: 'Review a private grower walkthrough of synthetic farm tasks',
  options: { '--kit <path>': 'Original ground practice folder', '--returns <path>': 'Private participant downloads' },
  async handle(options, report) {
    try {
      const result = reviewTrial(JSON.parse(await readMissionFile(report, { maxBytes: 16384, preserveBom: true })))
      const returns = options.kit === undefined && options.returns === undefined
        ? undefined
        : await reviewGroundReturns(result, options.kit, options.returns)
      await printAsync(JSON.stringify({ ...result, returns }))
      process.exitCode = result.complete && (!returns || returns.allFilesMatch) ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Cannot read this walkthrough. Check the report and any paired kit and returns folders.') }
      catch { /* Keep the failure status. */ }
    }
  },
})
