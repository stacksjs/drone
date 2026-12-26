import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { px4CsvLimit, uint } from '../../resources/functions/drone/drivers/px4-csv'
import { inspectPx4Current } from '../../resources/functions/drone/drivers/px4-current'
import { compareSurveyEnergy } from '../../resources/functions/drone/agriculture/survey-energy'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'telemetry:inspect-current <file> <gapLimitUs>',
  description: 'Review a PX4 battery_status CSV against supplied PM02 V3 lead ratings offline',
  options: {
    '--survey <scope>': 'Compare survey energy using whole-pack, branch or unknown measurement scope',
    '--sites <layout>': 'With --survey select 7 (default), 12 or both launch layouts',
    '--capacity-wh <energy>': 'With --survey model a reduced pack capacity in Wh before reserve',
  },
  async handle(options, file, gapLimitUs) {
    try {
      const limit = uint(String(gapLimitUs))
      const survey = optionalStringOption(options.survey, 'Invalid survey scope')
      const sitesOption = optionalStringOption(options.sites, 'Invalid survey layout')
      const capacityOption = optionalStringOption(options.capacityWh, 'Invalid pack energy')
      const layout = sitesOption ?? '7'
      if (!['7', '12', 'both'].includes(layout)
        || (survey === undefined && (sitesOption !== undefined || capacityOption !== undefined)))
        throw new TypeError('Invalid survey options')
      if (capacityOption !== undefined && (!/^(?:[1-9]\d{0,3}(?:\.\d{1,3})?|0\.\d{1,3})$/.test(capacityOption) || !(Number(capacityOption) > 0 && Number(capacityOption) <= 5000)))
        throw new TypeError('Invalid pack energy')
      const capacity = capacityOption === undefined ? undefined : Number(capacityOption)
      const samples: { offsetUs: number, watts: number }[] = []
      const report = inspectPx4Current(await readMissionFile(file, { preserveBom: true, maxBytes: px4CsvLimit }), limit,
        survey === undefined ? undefined : (offsetUs, watts) => samples.push({ offsetUs, watts }))
      const sites: (7 | 12)[] = layout === 'both' ? [7, 12] : [layout === '12' ? 12 : 7]
      const results = survey === undefined ? [] : sites.map(count =>
        compareSurveyEnergy(survey, samples, report.sampledLoad.completeSpan, count, capacity))
      const energy = results.length === 2 ? { surveyLayouts: results } : { surveyEnergy: results[0] }
      await printAsync(JSON.stringify({ ...report, ...energy }))
      if (report.concerns.length || results.some(row => row.result !== 'below-budget')) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cannot inspect PX4 battery_status CSV')
    }
  },
})
