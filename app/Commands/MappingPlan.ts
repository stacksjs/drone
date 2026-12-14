import { retainedSurveyTiming } from '../../resources/functions/drone/drivers/survey-campaign'
import { defineCommand } from '@stacksjs/cli'
import { print, printError } from '@stacksjs/cli/output'
import { createSurveyCampaign, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { budgetSurveyPacks } from '../../resources/functions/drone/mapping/packs'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'mapping:plan',
  description: 'Clip calibrated camera survey lanes and validate overlap, trigger and endurance constraints',
  options: {
    '--sitl-timing <path>': 'Use the retained synthetic crosshatch pass timings and recorded positions with --sorties',
    '--series <path>': 'Budget a disk-backed IMX500 series with --sorties',
    '--packs <path>': 'Compare battery inventory and crew costs with --sorties',
    '--sorties': 'Budget separate flights with fresh packs and sample planned coverage',
    '--config <path>': 'Bounded survey JSON; omit for the declared synthetic example',
  },
  async handle(options) {
    try {
      let input: unknown = exampleSurveyConfig()
      if (options.config) {
        try { input = JSON.parse(await readMissionFile(options.config)) }
        catch { throw new TypeError('Invalid survey configuration JSON or file') }
      }
      if (options.sitlTiming !== undefined || options.packs !== undefined || options.series !== undefined) {
        if (!options.sorties) throw new TypeError('Storage and pack comparisons require --sorties')
        const timing = options.sitlTiming === undefined ? undefined
          : retainedSurveyTiming(await readMissionFile(options.sitlTiming, { preserveBom: true, maxBytes: 1024 * 1024 }))
        const campaign = createSurveyCampaign(input, options.series === undefined ? undefined
          : JSON.parse(await readMissionFile(options.series, { maxBytes: 4096 })), timing)
        if (options.packs === undefined) {
          print(JSON.stringify(campaign, null, 2))
          return
        }
        const packBudget = budgetSurveyPacks(campaign, JSON.parse(await readMissionFile(options.packs, { maxBytes: 4096 })))
        print(JSON.stringify({ ...campaign, packBudget }, null, 2))
        if (!packBudget.selected) process.exitCode = 2
        return
      }
      print(JSON.stringify(options.sorties ? createSurveyCampaign(input) : createSurveyPlan(input), null, 2))
    }
    catch (error) { printError(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
