import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '@stacksjs/cli/output'
import { px4CsvLimit, uint } from '../../resources/functions/drone/drivers/px4-csv'
import { inspectPx4Current } from '../../resources/functions/drone/drivers/px4-current'
import { compareSurveyEnergy } from '../../resources/functions/drone/agriculture/survey-energy'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'telemetry:inspect-current <file> <gapLimitUs>',
  description: 'Review a PX4 battery_status CSV against supplied PM02 V3 lead ratings offline',
  options: { '--survey <scope>': 'Compare seven-site energy using whole-pack, branch or unknown measurement scope' },
  async handle(options, file, gapLimitUs) {
    try {
      const limit = uint(String(gapLimitUs))
      const samples: { offsetUs: number, watts: number }[] = []
      const report = inspectPx4Current(await readMissionFile(file, { preserveBom: true, maxBytes: px4CsvLimit }), limit,
        options.survey === undefined ? undefined : (offsetUs, watts) => samples.push({ offsetUs, watts }))
      const surveyEnergy = options.survey === undefined ? undefined
        : compareSurveyEnergy(options.survey, samples, report.sampledLoad.completeSpan)
      await printAsync(JSON.stringify({ ...report, surveyEnergy }))
      if (report.concerns.length || (surveyEnergy && surveyEnergy.result !== 'below-budget')) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsync('Cannot inspect PX4 battery_status CSV')
    }
  },
})
