import { defineCommand } from '@stacksjs/cli'
import { printAsync } from '../../resources/functions/cli/output'
import { storeClockFlags, storeCommandClock, storeCommandFailure, storeCommandReference, storeReferenceFlags } from '../../resources/functions/drone/updates/command'
import { reserveRuntimeFirmwareCandidate } from '../../resources/functions/drone/updates/store'

export default defineCommand({
  name: 'updates:reserve <directory>',
  description: 'Reserve an owned signed-image candidate in a pinned store without selecting or installing firmware',
  options: { ...storeReferenceFlags, '--repository <path>': 'Bounded offline signed-image repository', ...storeClockFlags },
  async handle(options, directory) {
    try {
      if (typeof options.repository !== 'string') throw new Error('Explicit repository and independently trusted system-clock source required')
      await printAsync(JSON.stringify(await reserveRuntimeFirmwareCandidate({ ...storeCommandReference(options, directory), repository: options.repository, clock: storeCommandClock(options) })))
    }
    catch { await storeCommandFailure() }
  },
})
