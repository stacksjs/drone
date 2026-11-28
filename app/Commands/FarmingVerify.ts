import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { verifyFarmingCollection } from '../../resources/functions/drone/agriculture/farming-collection'

export default defineCommand({
  name: 'farming:verify <directory> <attemptSha256>',
  description: 'Reprocess and verify a retained synthetic collection against its attempt digest',
  options: {
    '--summary': 'Print field coverage, outcome and source identities without the per-cell layer',
  },
  async handle(options, directory, attemptSha256) {
    try {
      const result = await verifyFarmingCollection(directory, attemptSha256)
      const record = result.record
      const { fieldAreaM2, observedAreaM2 } = record.layer
      const output = options.summary ? {
        ...result,
        kind: 'farming-synthetic-collection-verification-summary',
        record: { ...record, layer: { fieldAreaM2, observedAreaM2 } },
      } : result
      await printAsync(JSON.stringify(output))
      process.exitCode = result.record.outcome.status === 'completed' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Farming collection verification unavailable: invalid retained evidence or output failure') }
      catch { /* Preserve the failure exit if the diagnostic stream closes. */ }
    }
  },
})
