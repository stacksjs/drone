import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { archiveVisit } from '../../resources/functions/drone/mapping/visit-archive'

export default defineCommand({
  name: 'mapping:archive-visit <plan> <sha256> <output>',
  description: 'Copy a pinned IMX500 visit with its original captures and corrected images',
  async handle(_options, plan, sha256, output) {
    try {
      await printAsync(JSON.stringify(await archiveVisit(plan, sha256, output)))
      process.exitCode = 0
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Visit archive unavailable. Check the plan, captures, free space and new output directory.')
    }
  },
})
