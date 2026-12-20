import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { groundPractice, moisturePractice } from '../../resources/functions/drone/agriculture/ground-practice'

export default defineCommand({
  name: 'farming:practice <examples> <directory>',
  description: 'Prepare the synthetic participant files for the ground walkthrough',
  options: {
    '--review': 'Prepare completed field review examples separately from the blind walk',
    '--moisture': 'Prepare only the independent harvest sampler plan and fictional reading card',
  },
  async handle(options, examples, directory) {
    try {
      if (options.moisture && options.review) throw new Error('Separate the sampler and operator')
      const kit = options.moisture ? await moisturePractice(examples, directory) : await groundPractice(examples, directory, options.review)
      await printAsync(JSON.stringify(kit))
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Practice files unavailable. Use the original examples and a new private destination.') }
      catch { /* Preserve the failure status. */ }
    }
  },
})
