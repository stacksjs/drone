import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { scoutingByteLimit, scoutingWorksheet } from '../../resources/functions/drone/agriculture/scouting'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:worksheet <survey> <destination>',
  description: 'Create a private ground-check CSV without scouting predictions',
  options: { '--draw <number,size>': 'Add a fixed blind draw to the private receipt, for example 42,2' },
  async handle(options, survey, destination) {
    try {
      const input = await readMissionFile(survey, { maxBytes: scoutingByteLimit, preserveBom: true })
      const { csv, receipt } = scoutingWorksheet(input, options.draw)
      await writePrivateFile(destination, csv, { exclusive: true, syncDir: true })
      await printAsync(JSON.stringify(receipt))
      process.exitCode = 0
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Worksheet unavailable. Check survey format, draw, size and unused destination.')
    }
  },
})
