import { defineCommand } from '@stacksjs/cli'
import { reviewTrialFolder } from '../../resources/functions/drone/agriculture/trial-folder'
import { reportBytes } from '../../resources/functions/drone/agriculture/trial-summary'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { reviewGroundReturns } from '../../resources/functions/drone/agriculture/ground-returns'
import { reviewTrial } from '../../resources/functions/drone/agriculture/grower-trial'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:trial <report>',
  description: 'Review a private grower walkthrough of synthetic farm tasks',
  options: { '--group': 'Summarize a private folder of matching walkthroughs', '--kit <path>': 'Original ground practice folder', '--returns <path>': 'Private participant downloads' },
  async handle(options, report) {
    try {
      if (options.group) {
        const { summary, reviewComplete } = await reviewTrialFolder(report, options.kit, options.returns)
        await printAsync(JSON.stringify(summary))
        process.exitCode = reviewComplete ? 0 : 2
        return
      }
      const result = reviewTrial(JSON.parse(await readMissionFile(report, { maxBytes: reportBytes, preserveBom: true })))
      const returns = options.kit === undefined && options.returns === undefined
        ? undefined
        : await reviewGroundReturns(result, options.kit, options.returns)
      await printAsync(JSON.stringify({ ...result, returns }))
      process.exitCode = result.complete && (!returns || returns.allFilesMatch) ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync(options.group ? 'Use only 2 to 100 distinct walkthrough JSON files with matching mode, tasks and revision. For ground files, provide both the kit and a returns folder with one matching directory per report.' : 'Cannot read this walkthrough. Check the report and any paired kit and returns folders.') }
      catch { /* Keep the failure status. */ }
    }
  },
})
