import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { reviewTrial } from '../../resources/functions/drone/agriculture/grower-trial'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:trial <report>',
  description: 'Review a private grower walkthrough of synthetic farm tasks',
  async handle(_options, report) {
    try {
      const result = reviewTrial(JSON.parse(await readMissionFile(report, { maxBytes: 16384, preserveBom: true })))
      await printAsync(JSON.stringify(result))
      process.exitCode = result.complete ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Cannot read this walkthrough. Check the downloaded trial file.') }
      catch { /* Keep the failure status. */ }
    }
  },
})
