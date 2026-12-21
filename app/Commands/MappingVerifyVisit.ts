import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { verifyScheduledVisit } from '../../resources/functions/drone/mapping/check-captures'
import { verifyVisit } from '../../resources/functions/drone/mapping/visit-archive'

export default defineCommand({
  name: 'mapping:verify-visit <directory> <sha256>',
  description: 'Recheck a complete IMX500 visit against its archive receipt',
  options: {
    '--schedule <path>': { description: 'Require the prepared full still schedule after transfer' },
    '--schedule-sha256 <digest>': { description: 'Original schedule digest from preparation' },
  },
  async handle(options, directory, sha256) {
    try {
      let result
      if (options.schedule === undefined && options.scheduleSha256 === undefined)
        result = await verifyVisit(directory, sha256)
      else {
        if (!options.schedule || !options.scheduleSha256) throw new TypeError('Incomplete schedule')
        result = await verifyScheduledVisit(directory, sha256, options.schedule, options.scheduleSha256)
      }
      await printAsync(JSON.stringify(result))
      process.exitCode = 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Visit verification failed. Check the archive and its original manifest digest and any schedule and digest pair.') }
      catch { /* Preserve failure status on a closed stream. */ }
    }
  },
})
