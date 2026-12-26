import { defineCommand } from '@stacksjs/cli'
import { printAsync } from '@stacksjs/cli/output'
import { commandTimeExchange, storeCommandFailure, storeCommandReference, storeReferenceFlags, timeAuthorityFlag, timeAuthorityOption } from '../../resources/functions/drone/updates/command'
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
    ...timeAuthorityFlag,
    '--repair-clock-floor': 'Replace a clock floor that fresh signed time proves to be ahead. Needs a time authority and --time-exchange',
    '--time-exchange <directory>': 'Private directory for the signed time request and statement of a clock floor repair',
  },
  async handle(options, directory) {
    try {
      if (options.acknowledgeClosedStore !== true || typeof options.output !== 'string' || (options.unresolvedAttempt !== undefined && typeof options.unresolvedAttempt !== 'string')) throw new Error('Explicit acknowledgement and output required')
      if ((options.repairClockFloor === true) !== (options.timeExchange !== undefined)) throw new Error('A clock floor repair and its time exchange belong together')
      if (options.timeExchange !== undefined && typeof options.timeExchange !== 'string') throw new Error('A clock floor repair and its time exchange belong together')
      await printAsync(JSON.stringify(await moveRuntimeTrustStore({ ...storeCommandReference(options, directory), output: options.output, acknowledgeClosedStore: true, unresolvedAttemptId: options.unresolvedAttempt, acknowledgeLostImages: options.acknowledgeLostImages === true ? true : undefined, timeAuthority: timeAuthorityOption(options.timeAuthority), repairClock: typeof options.timeExchange === 'string' ? commandTimeExchange(options.timeExchange) : undefined })))
    }
    catch { await storeCommandFailure() }
  },
})
