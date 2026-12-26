import { defineCommand } from '@stacksjs/cli'
import { printAsync } from '@stacksjs/cli/output'
import { timeAuthorityCommandFailure } from '../../resources/functions/drone/updates/command'
import { createTimeAuthority } from '../../resources/functions/drone/updates/time'

export default defineCommand({
  name: 'updates:time-key',
  description: 'Create the private key of a time authority on its own machine and print its public key',
  options: { '--output <path>': 'New private key file. It never belongs on an updated vehicle' },
  async handle(options) {
    try {
      if (typeof options.output !== 'string') throw new Error('Explicit key output required')
      await printAsync(JSON.stringify(createTimeAuthority(options.output)))
    }
    catch { await timeAuthorityCommandFailure() }
  },
})
