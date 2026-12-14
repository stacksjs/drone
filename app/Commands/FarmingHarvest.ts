import { open } from 'node:fs/promises'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { harvestByteLimit, reviewHarvest } from '../../resources/functions/drone/agriculture/harvest'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:harvest <plan> <samples> <asOf>',
  description: 'Review dated wet-basis moisture measurements by harvest zone offline',
  options: {
    '--review <path>': 'Grower decisions bound to these measurements',
    '--survey <path>': 'Unused private destination for independent scouting comparison',
  },
  async handle(options, plan, samples, asOf) {
    try {
      const read = (path: string) => readMissionFile(path, { maxBytes: harvestByteLimit, preserveBom: true })
      const { survey, ...report } = reviewHarvest(await read(plan), await read(samples), asOf, options.review === undefined ? undefined : await read(options.review))
      if (options.survey !== undefined) {
        const file = await open(options.survey, 'wx', 0o600)
        try { await file.writeFile(survey); await file.sync() }
        finally { await file.close() }
      }
      await printAsync(JSON.stringify(report))
      process.exitCode = report.status === 'reviewed' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Harvest review unavailable. Check field plan, digests, sample sites, dates, decisions and output.') }
      catch { /* Preserve the failure status when the diagnostic stream closes. */ }
    }
  },
})
