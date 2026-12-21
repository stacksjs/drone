import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { verifyVisit } from '../../resources/functions/drone/mapping/visit-archive'

export default defineCommand({
  name: 'mapping:verify-visit <directory> <sha256>',
  description: 'Recheck a complete IMX500 visit against its archive receipt',
  async handle(_options, directory, sha256) {
    try {
      await printAsync(JSON.stringify(await verifyVisit(directory, sha256)))
      process.exitCode = 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Visit verification failed. Check the archive and its original manifest digest.') }
      catch { /* Preserve failure status on a closed stream. */ }
    }
  },
})
