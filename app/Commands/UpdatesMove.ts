import { defineCommand } from '@stacksjs/cli'
import { printAsync } from '../../resources/functions/cli/output'
import { storeCommandFailure, storeCommandReference, storeReferenceFlags } from '../../resources/functions/drone/updates/command'
import { moveRuntimeTrustStore } from '../../resources/functions/drone/updates/store'

export default defineCommand({
  name: 'updates:move <directory>',
  description: 'Continue a full store in a new one with the same enrollment, floors and known-good image, and close the full one',
  options: {
    ...storeReferenceFlags,
    '--output <path>': 'New exclusive private directory for the store that continues',
    '--acknowledge-closed-store': 'Acknowledge that the full store closes for good and keeps the complete history',
    '--unresolved-attempt <id>': 'Exact attempt in the full store that recovery could not finish',
    '--acknowledge-lost-images': 'Acknowledge that an already missing or damaged retained image moves as a record without its bytes',
  },
  async handle(options, directory) {
    try {
      if (options.acknowledgeClosedStore !== true || typeof options.output !== 'string' || (options.unresolvedAttempt !== undefined && typeof options.unresolvedAttempt !== 'string')) throw new Error('Explicit acknowledgement and output required')
      await printAsync(JSON.stringify(await moveRuntimeTrustStore({ ...storeCommandReference(options, directory), output: options.output, acknowledgeClosedStore: true, unresolvedAttemptId: options.unresolvedAttempt, acknowledgeLostImages: options.acknowledgeLostImages === true ? true : undefined })))
    }
    catch { await storeCommandFailure() }
  },
})
