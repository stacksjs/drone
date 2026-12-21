import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { summarizePartnerFolder } from '../../resources/functions/drone/agriculture/partner-summary'

export default defineCommand({
  name: 'farming:partner-summary <directory>',
  description: 'Count discussion and uncertainty by topic across private tour downloads',
  async handle(_options, directory) {
    try {
      await printAsync(JSON.stringify(await summarizePartnerFolder(directory), null, 2))
    }
    catch {
      process.exitCode = 1
      await printErrorAsync('Use a dedicated folder with 1 to 256 original partner debrief JSON downloads from this tour.')
    }
  },
})
