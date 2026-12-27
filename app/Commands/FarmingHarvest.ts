import { readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { compareHarvestVisits, harvestAssessment, harvestByteLimit, HarvestWindowError } from '../../resources/functions/drone/agriculture/harvest'
import { writeHarvestField } from '../../resources/functions/drone/agriculture/harvest-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:harvest <plan> <samples> <asOf>',
  description: 'Review dated wet-basis moisture measurements by harvest zone offline',
  options: {
    '--review <path>': 'Grower decisions bound to these measurements',
    '--previous <directory>': 'Earlier plan.csv, samples.csv and review.csv plus independent.csv and outcomes.csv when present',
    '--since <utc>': 'Original assessment cutoff of the earlier visit',
    '--survey <path>': 'Unused private destination for independent scouting comparison',
    '--field <directory>': 'New private directory for zone and sample maps, evidence and a blind worksheet',
    '--independent <path>': 'Separate wet-basis measurements using the same plan',
    '--outcomes <path>': 'Grower dispositions bound to the survey and independent measurements',
  },
  async handle(options, plan, samples, asOf) {
    try {
      const reviewPath = optionalStringOption(options.review, 'Supply a single --review file path')
      const independentPath = optionalStringOption(options.independent, 'Supply a single --independent file path')
      const outcomesPath = optionalStringOption(options.outcomes, 'Supply a single --outcomes file path')
      const directory = optionalStringOption(options.previous, 'Supply a single --previous directory')
      const since = optionalStringOption(options.since, 'Supply a single --since UTC cutoff')
      const fieldPath = optionalStringOption(options.field, 'Supply a single --field directory')
      const surveyPath = optionalStringOption(options.survey, 'Supply a single --survey file path')
      const read = (path: string) => readMissionFile(path, { maxBytes: harvestByteLimit, preserveBom: true })
      const optional = (path?: string) => path === undefined ? undefined : read(path)
      const assessment = await harvestAssessment(await read(plan), await read(samples), asOf, await optional(reviewPath),
        await optional(independentPath), await optional(outcomesPath))
      const { survey, report } = assessment
      let history
      if (directory !== undefined || since !== undefined) {
        if (!directory || !since) throw new TypeError('Incomplete previous visit')
        const earlier = (name: string) => read(join(directory, name + '.csv'))
        const files = await readdir(directory)
        const previous = {
          plan: await earlier('plan'), samples: await earlier('samples'), review: await earlier('review'),
          ...(files.includes('independent.csv') ? { independent: await earlier('independent') } : {}),
          ...(files.includes('outcomes.csv') ? { outcomes: await earlier('outcomes') } : {}),
        }
        const { report: baseline } = await harvestAssessment(previous.plan, previous.samples, since, previous.review, previous.independent, previous.outcomes)
        history = { previous, repeat: compareHarvestVisits(baseline, report) }
      }
      const bundle = fieldPath === undefined ? undefined : await writeHarvestField(fieldPath, assessment, history)
      if (surveyPath !== undefined) {
        try {
          await writePrivateFile(surveyPath, survey, { exclusive: true, syncDir: true })
        }
        catch (error) {
          if (bundle?.directory) await rm(bundle.directory, { recursive: true, force: true }).catch(() => {})
          throw error
        }
      }
      await printAsync(JSON.stringify({ ...report, repeat: history?.repeat, bundle }))
      const validation = report.validation
      const incomplete = validation && (validation.comparison.unchecked || (outcomesPath !== undefined && validation.dispositionCoverage.fraction !== 1))
      process.exitCode = report.status === 'reviewed' && !incomplete && !history?.repeat.requiresHarvestCheck && (!report.criteria || validation?.trial?.status === 'met') ? 0 : 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof HarvestWindowError ? error.message : 'Harvest review unavailable. Check field plan, digests, sample sites, dates, decisions and output.')
    }
  },
})
