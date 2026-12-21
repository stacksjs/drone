import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { checkCaptures } from '../../resources/functions/drone/mapping/check-captures'

export default defineCommand({
  name: 'mapping:check-captures <schedule> <sha256>',
  description: 'Check planned IMX500 captures against camera receipts before leaving a site',
  options: {
    '--archive <directory>': { description: 'Copy a complete set to a new private directory' },
  },
  async handle(options, schedule, sha256) {
    try {
      const report = await checkCaptures(schedule, sha256, options.archive)
      await printAsync(JSON.stringify(report))
      process.exitCode = report.complete ? 0 : 1
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Capture check unavailable. Check the schedule, digest and optional archive destination.') }
      catch { /* Preserve failure status on a closed stream. */ }
    }
  },
})
