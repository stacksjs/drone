import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { verifyFarmingCollection } from '../../resources/functions/drone/agriculture/farming-collection'

export default defineCommand({
  name: 'farming:verify <directory> <attemptSha256>',
  description: 'Reprocess and verify a retained synthetic collection against its attempt digest',
  // eslint-disable-next-line
  async handle(options, directory, attemptSha256) {
    try {
      const result = await verifyFarmingCollection(directory, attemptSha256)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.record.outcome.status === 'completed' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Farming collection verification unavailable: invalid retained evidence or output failure') }
      catch { /* Preserve the failure exit if the diagnostic stream closes. */ }
    }
  },
})
