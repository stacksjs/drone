import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { groundPractice } from '../../resources/functions/drone/agriculture/ground-practice'

export default defineCommand({
  name: 'farming:practice <examples> <directory>',
  description: 'Prepare the synthetic participant files for the ground walkthrough',
  options: { '--review': 'Prepare completed field review examples separately from the blind walk' },
  async handle(options, examples, directory) {
    try {
      await printAsync(JSON.stringify(await groundPractice(examples, directory, options.review)))
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Practice files unavailable. Use the original examples and a new private destination.') }
      catch { /* Preserve the failure status. */ }
    }
  },
})
