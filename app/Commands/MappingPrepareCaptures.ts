import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { prepareCaptures } from '../../resources/functions/drone/mapping/scheduled-capture'

export default defineCommand({
  name: 'mapping:prepare-captures <lens> <first-flight> <counts> <directory>',
  description: 'Prepare a new full still visit with comma-separated photo counts per flight',
  async handle(_options, lens, first, counts, directory) {
    try {
      await printAsync(JSON.stringify(await prepareCaptures(lens, first, counts, directory)))
      process.exitCode = 0
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cannot prepare visit. Check the lens, first flight, counts and new destination.')
    }
  },
})
