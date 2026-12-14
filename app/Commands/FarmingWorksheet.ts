import { open } from 'node:fs/promises'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { scoutingByteLimit, scoutingWorksheet } from '../../resources/functions/drone/agriculture/scouting'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:worksheet <survey> <destination>',
  description: 'Create a private ground-check CSV without scouting predictions',
  async handle(_options, survey, destination) {
    try {
      const input = await readMissionFile(survey, { maxBytes: scoutingByteLimit, preserveBom: true })
      const { csv, receipt } = scoutingWorksheet(input)
      const file = await open(destination, 'wx', 0o600)
      try { await file.writeFile(csv); await file.sync() }
      finally { await file.close() }
      await printAsync(JSON.stringify(receipt))
      process.exitCode = 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Worksheet unavailable. Check survey format, size and unused destination.') }
      catch { /* Preserve the failure status on a closed diagnostic stream. */ }
    }
  },
})
