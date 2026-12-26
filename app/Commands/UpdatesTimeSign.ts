import { defineCommand } from '@stacksjs/cli'
import { printAsync } from '@stacksjs/cli/output'
import { timeAuthorityCommandFailure } from '../../resources/functions/drone/updates/command'
import { signRuntimeTimeFile } from '../../resources/functions/drone/updates/time'

export default defineCommand({
  name: 'updates:time-sign <request>',
  description: 'Answer one time request with the clock of this independent machine',
  options: {
    '--key <path>': 'Private key of this time authority',
    '--uncertainty-ms <n>': 'Largest error of this machine clock, from 0 to 60000 milliseconds',
    '--output <path>': 'New statement file, as named by the waiting command',
  },
  async handle(options, request) {
    try {
      if (typeof options.key !== 'string' || typeof options.output !== 'string' || typeof options.uncertaintyMs !== 'string' || !/^(?:0|[1-9]\d{0,4})$/.test(options.uncertaintyMs)) throw new Error('Explicit key, uncertainty and output required')
      await printAsync(JSON.stringify(signRuntimeTimeFile({ request, key: options.key, uncertaintyMs: Number(options.uncertaintyMs), output: options.output })))
    }
    catch { await timeAuthorityCommandFailure() }
  },
})
