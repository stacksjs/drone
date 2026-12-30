import { retainedSurveyTiming } from '../../resources/functions/drone/drivers/survey-campaign'
import { defineCommand } from '@stacksjs/cli'
import { parseJsonText } from '@stacksjs/router/json'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { compareBenchSeries } from '../../resources/functions/drone/mapping/bench-series'
import { importSurveyField, surveyFieldGaps, surveyFieldPreview } from '../../resources/functions/drone/mapping/field'
import { prepareDirections } from '../../resources/functions/drone/mapping/headings'
import { createSurveyCampaign, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { budgetSurveyPacks, unscheduledPackBudget } from '../../resources/functions/drone/mapping/packs'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'mapping:plan',
  description: 'Clip calibrated camera survey lanes and validate overlap, trigger and endurance constraints',
  options: {
    '--sitl-timing <path>': 'Use the retained synthetic crosshatch pass timings and recorded positions with --sorties',
    '--bench <directory>': 'Compare a completed IMX500 bench series against the survey timing and frame count',
    '--bench-sha256 <digest>': 'Index manifest SHA-256 from the original capture receipt',
    '--series <path>': 'Budget a disk-backed IMX500 series with --sorties',
    '--packs <path>': 'Compare battery inventory and crew costs with --sorties',
    '--sorties': 'Budget separate flights with fresh packs and sample planned coverage',
    '--compare-headings': 'Compare 24 survey directions with --sorties and optional --packs and --series',
    '--field <path>': 'Use one WGS84 GeoJSON polygon with a config that omits boundary and holes',
    '--config <path>': 'Bounded survey JSON; omit for the declared synthetic example',
  },
  async handle(options) {
    try {
      const benchPath = optionalStringOption(options.bench, 'Supply a single --bench directory')
      const benchSha256 = optionalStringOption(options.benchSha256, 'Supply a single --bench-sha256 digest')
      const configPath = optionalStringOption(options.config, 'Supply a single --config path')
      const fieldPath = optionalStringOption(options.field, 'Supply a single --field path')
      const sitlTimingPath = optionalStringOption(options.sitlTiming, 'Supply a single --sitl-timing path')
      const seriesPath = optionalStringOption(options.series, 'Supply a single --series path')
      const packsPath = optionalStringOption(options.packs, 'Supply a single --packs path')
      const checking = benchPath !== undefined || benchSha256 !== undefined
      if (checking && (!benchPath || !benchSha256 || !seriesPath || !options.sorties))
        throw new TypeError('Provide --bench and --bench-sha256 with --series and --sorties')
      let input: unknown = exampleSurveyConfig()
      if (configPath) {
        try { input = parseJsonText(await readMissionFile(configPath), { rejectDuplicateKeys: true }) }
        catch { throw new TypeError('Invalid survey configuration JSON or file') }
      }
      let fieldSha256: string | undefined
      if (fieldPath !== undefined) {
        if (!configPath || sitlTimingPath !== undefined)
          throw new TypeError('Provide --config with --field and omit synthetic --sitl-timing')
        const text = await readMissionFile(fieldPath, { maxBytes: 262144, preserveBom: true })
        input = importSurveyField(input, text, options.sorties ? 'campaign' : 'recording')
        fieldSha256 = new Bun.CryptoHasher('sha256').update(text).digest('hex')
      }
      function output(plan: ReturnType<typeof createSurveyPlan> | ReturnType<typeof createSurveyCampaign>) {
        if (!fieldSha256) return {}
        const gaps = 'coverage' in plan ? surveyFieldGaps(plan) : undefined
        return { field: { sha256: fieldSha256, lanes: surveyFieldPreview(plan), gaps }, physicalFlightEnabled: false, evidence: 'planned-only' }
      }
      if (options.compareHeadings && (!options.sorties || sitlTimingPath !== undefined || checking))
        throw new TypeError('Use --compare-headings with --sorties and without --sitl-timing or --bench')
      if (options.compareHeadings || sitlTimingPath !== undefined || packsPath !== undefined || seriesPath !== undefined) {
        if (!options.sorties) throw new TypeError('Storage and pack comparisons require --sorties')
        const timing = sitlTimingPath === undefined ? undefined
          : retainedSurveyTiming(await readMissionFile(sitlTimingPath, { preserveBom: true, maxBytes: 1024 * 1024 }))
        const series = seriesPath === undefined ? undefined : parseJsonText(await readMissionFile(seriesPath, { maxBytes: 4096 }), { rejectDuplicateKeys: true })
        const packs = packsPath === undefined ? undefined : parseJsonText(await readMissionFile(packsPath, { maxBytes: 4096 }), { rejectDuplicateKeys: true })
        const directions = options.compareHeadings ? prepareDirections(input, series, packs) : undefined
        if (directions && !directions.original) {
          const headings = await directions.compare()
          await printAsync(JSON.stringify({
            evidence: 'planned-only', physicalFlightEnabled: false, requestedHeadingDeg: directions.requested,
            rejection: directions.rejection, ...(fieldSha256 && { field: { sha256: fieldSha256 } }),
            ...(packs !== undefined && { packBudget: unscheduledPackBudget((input as { power: { availableWh: number } }).power.availableWh, packs) }), headings,
          }, null, 2))
          process.exitCode = 2
          return
        }
        const campaign = directions?.original ?? createSurveyCampaign(input, series, timing)
        let bench
        if (benchPath && benchSha256) {
          try { bench = await compareBenchSeries(campaign, benchPath, benchSha256) }
          catch { throw new TypeError('Check the original bench receipt, index and frame files') }
        }
        const packBudget = packs === undefined ? undefined : budgetSurveyPacks(campaign, packs)
        const headings = await directions?.compare()
        await printAsync(JSON.stringify({ ...campaign, ...output(campaign), bench, packBudget, headings }, null, 2))
        if (bench?.concerns.length || (packBudget && !packBudget.selected) || (headings && !headings.best)) process.exitCode = 2
        return
      }
      const plan = options.sorties ? createSurveyCampaign(input) : createSurveyPlan(input)
      await printAsync(JSON.stringify({ ...plan, ...output(plan) }, null, 2))
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})
