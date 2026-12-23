import { retainedSurveyTiming } from '../../resources/functions/drone/drivers/survey-campaign'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { compareBenchSeries } from '../../resources/functions/drone/mapping/bench-series'
import { importSurveyField, surveyFieldGaps, surveyFieldPreview } from '../../resources/functions/drone/mapping/field'
import { prepareDirections } from '../../resources/functions/drone/mapping/headings'
import { createSurveyCampaign, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { budgetSurveyPacks, unscheduledPackBudget } from '../../resources/functions/drone/mapping/packs'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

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
      const checking = options.bench !== undefined || options.benchSha256 !== undefined
      if (checking && (!options.bench || !options.benchSha256 || !options.series || !options.sorties))
        throw new TypeError('Provide --bench and --bench-sha256 with --series and --sorties')
      let input: unknown = exampleSurveyConfig()
      if (options.config) {
        try { input = JSON.parse(await readMissionFile(options.config)) }
        catch { throw new TypeError('Invalid survey configuration JSON or file') }
      }
      let fieldSha256: string | undefined
      if (options.field !== undefined) {
        if (!options.config || options.sitlTiming !== undefined)
          throw new TypeError('Provide --config with --field and omit synthetic --sitl-timing')
        const text = await readMissionFile(options.field, { maxBytes: 262144, preserveBom: true })
        input = importSurveyField(input, text, options.sorties ? 'campaign' : 'recording')
        fieldSha256 = new Bun.CryptoHasher('sha256').update(text).digest('hex')
      }
      function output(plan: ReturnType<typeof createSurveyPlan> | ReturnType<typeof createSurveyCampaign>) {
        if (!fieldSha256) return {}
        const gaps = 'coverage' in plan ? surveyFieldGaps(plan) : undefined
        return { field: { sha256: fieldSha256, lanes: surveyFieldPreview(plan), gaps }, physicalFlightEnabled: false, evidence: 'planned-only' }
      }
      if (options.compareHeadings && (!options.sorties || options.sitlTiming !== undefined || checking))
        throw new TypeError('Use --compare-headings with --sorties and without --sitl-timing or --bench')
      if (options.compareHeadings || options.sitlTiming !== undefined || options.packs !== undefined || options.series !== undefined) {
        if (!options.sorties) throw new TypeError('Storage and pack comparisons require --sorties')
        const timing = options.sitlTiming === undefined ? undefined
          : retainedSurveyTiming(await readMissionFile(options.sitlTiming, { preserveBom: true, maxBytes: 1024 * 1024 }))
        const series = options.series === undefined ? undefined : JSON.parse(await readMissionFile(options.series, { maxBytes: 4096 }))
        const packs = options.packs === undefined ? undefined : JSON.parse(await readMissionFile(options.packs, { maxBytes: 4096 }))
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
        if (options.bench && options.benchSha256) {
          try { bench = await compareBenchSeries(campaign, options.bench, options.benchSha256) }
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
      try { await printErrorAsync(error instanceof Error ? error.message : String(error)) }
      catch { /* Preserve failure status if diagnostics close. */ }
    }
  },
})
