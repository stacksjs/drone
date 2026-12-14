import { open } from 'node:fs/promises'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { harvestAssessment, harvestByteLimit } from '../../resources/functions/drone/agriculture/harvest'
import { writeHarvestField } from '../../resources/functions/drone/agriculture/harvest-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:harvest <plan> <samples> <asOf>',
  description: 'Review dated wet-basis moisture measurements by harvest zone offline',
  options: {
    '--review <path>': 'Grower decisions bound to these measurements',
    '--survey <path>': 'Unused private destination for independent scouting comparison',
    '--field <directory>': 'New private directory for zone and sample maps, evidence and a blind worksheet',
    '--independent <path>': 'Separate wet-basis measurements using the same plan',
    '--outcomes <path>': 'Grower dispositions bound to the survey and independent measurements',
  },
  async handle(options, plan, samples, asOf) {
    try {
      const read = (path: string) => readMissionFile(path, { maxBytes: harvestByteLimit, preserveBom: true })
      const optional = (path?: string) => path === undefined ? undefined : read(path)
      const assessment = await harvestAssessment(await read(plan), await read(samples), asOf, await optional(options.review),
        await optional(options.independent), await optional(options.outcomes))
      const { survey, report } = assessment
      const bundle = options.field === undefined ? undefined : await writeHarvestField(options.field, assessment)
      if (options.survey !== undefined) {
        const file = await open(options.survey, 'wx', 0o600)
        try { await file.writeFile(survey); await file.sync() }
        finally { await file.close() }
      }
      await printAsync(JSON.stringify({ ...report, bundle }))
      const validation = report.validation
      const incomplete = validation && (validation.comparison.unchecked || (options.outcomes !== undefined && validation.dispositionCoverage.fraction !== 1))
      process.exitCode = report.status === 'reviewed' && !incomplete && (!report.criteria || validation?.trial?.status === 'met') ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Harvest review unavailable. Check field plan, digests, sample sites, dates, decisions and output.') }
      catch { /* Preserve the failure status when the diagnostic stream closes. */ }
    }
  },
})
