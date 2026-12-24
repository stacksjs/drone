import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { prepareFieldCaptures } from '../../resources/functions/drone/mapping/survey-capture'

export default defineCommand({
  name: 'mapping:prepare-survey <settings> <field> <lens> <directory>',
  description: 'Plan full still bench slots from one field polygon and nadir calibration',
  async handle(_options, settings, field, lens, directory) {
    try {
      await printAsync(JSON.stringify(await prepareFieldCaptures(settings, field, lens, directory)))
      process.exitCode = 0
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : 'Cannot prepare field survey')
    }
  },
})
