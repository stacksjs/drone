import { defineCommand } from '@stacksjs/cli'
import { printAsync } from '../../resources/functions/cli/output'
import { storeCommandFailure, storeCommandReference, storeReferenceFlags, timeAuthorityFlag, timeAuthorityOption } from '../../resources/functions/drone/updates/command'
import { replaceRuntimeTrustStore } from '../../resources/functions/drone/updates/store'

export default defineCommand({
  name: 'updates:replace <directory>',
  description: 'Close a store whose root key was lost or exposed and keep its safety floors in a new store with a new root',
  options: {
    ...storeReferenceFlags,
    '--new-enrollment <path>': 'New enrollment with an independently authenticated root that shares no key with the old store',
    '--new-enrollment-sha256 <hex>': 'Independently retained SHA-256 of the new enrollment record',
    '--output <path>': 'New exclusive private directory for the replacement store',
    '--acknowledge-replaced-trust': 'Acknowledge that the old store closes for good and that no image or known-good slot carries over',
    '--unresolved-attempt <id>': 'Exact attempt in the old store that recovery could not finish',
    ...timeAuthorityFlag,
  },
  async handle(options, directory) {
    try {
      if (options.acknowledgeReplacedTrust !== true || typeof options.newEnrollment !== 'string' || typeof options.newEnrollmentSha256 !== 'string' || typeof options.output !== 'string' || (options.unresolvedAttempt !== undefined && typeof options.unresolvedAttempt !== 'string')) throw new Error('Explicit acknowledgement, new enrollment and output required')
      await printAsync(JSON.stringify(await replaceRuntimeTrustStore({ ...storeCommandReference(options, directory), replacement: { enrollmentDirectory: options.newEnrollment, enrollmentSha256: options.newEnrollmentSha256 }, output: options.output, acknowledgeReplacedTrust: true, unresolvedAttemptId: options.unresolvedAttempt, timeAuthority: timeAuthorityOption(options.timeAuthority) })))
    }
    catch { await storeCommandFailure() }
  },
})
