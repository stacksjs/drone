import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { verifyRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'

export default defineCommand({
  name: 'mapping:verify <maps> <manifestSha256>',
  description: 'Replay registered photographs and verify the survey against its original receipt',
  async handle(_options, maps, manifestSha256) {
    try {
      const { receipt } = await verifyRgbCampaign(maps, manifestSha256)
      await printAsync(JSON.stringify(receipt))
      process.exitCode = receipt.unknownPixels ? 2 : 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Map verification failed. Check the original receipt and unmodified survey directory.') }
      catch { /* Preserve failure status. */ }
    }
  },
})
