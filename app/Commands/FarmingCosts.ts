import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseJsonText } from '@stacksjs/router/json'
import { compareFarmCosts, farmCostsByteLimit } from '../../resources/functions/drone/agriculture/costs'
import { airframeByteLimit } from '../../resources/functions/drone/agriculture/airframe-costs'
import { analyzeFarmCosts } from '../../resources/functions/drone/agriculture/cost-ledger'
import { crewByteLimit } from '../../resources/functions/drone/agriculture/crew-time'
import { linkSurveyCosts } from '../../resources/functions/drone/agriculture/survey-cost-link'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:costs <ledger>',
  description: 'Compare seasonal cost per accepted hectare or kilometre of fence',
  options: {
    '--airframes <file>': 'Compare installed X500 and S500 quotes including assembly and repeat work',
    '--crew <file>': 'Reconcile a private activity log with every attempt and compare labour budgets',
    '--survey <config>': 'Check one aircraft option against a survey plan computed from this config',
    '--survey-option <name>': 'Ledger option that flies the survey',
    '--survey-packs <file>': 'Battery inventory, crew and visit times for the survey',
    '--survey-field <file>': 'WGS84 GeoJSON polygon for a config without a boundary',
    '--survey-series <file>': 'Photo storage limits for the survey',
  },
  async handle(options, ledger) {
    try {
      const crewPath = optionalStringOption(options.crew, 'Supply a single --crew file')
      const airframesPath = optionalStringOption(options.airframes, 'Supply a single --airframes file')
      const config = optionalStringOption(options.survey, 'Supply a single --survey file')
      const surveyOption = optionalStringOption(options.surveyOption, 'Supply a single --survey-option name')
      const surveyPacks = optionalStringOption(options.surveyPacks, 'Supply a single --survey-packs file')
      const surveyField = optionalStringOption(options.surveyField, 'Supply a single --survey-field file')
      const surveySeries = optionalStringOption(options.surveySeries, 'Supply a single --survey-series file')
      const crew = crewPath === undefined ? undefined : await readMissionFile(crewPath, { maxBytes: crewByteLimit, preserveBom: true })
      const quotes = airframesPath === undefined ? undefined : await readMissionFile(airframesPath, { maxBytes: airframeByteLimit, preserveBom: true })
      const text = await readMissionFile(ledger, { maxBytes: farmCostsByteLimit, preserveBom: true })
      const report = compareFarmCosts(text, crew, quotes)
      if ([surveyOption, surveyPacks, surveyField, surveySeries].some(value => value !== undefined) || config !== undefined) {
        if (!config || !surveyOption || !surveyPacks) throw new TypeError('Incomplete survey link')
        const read = async (path: string) => parseJsonText(await readMissionFile(path), { rejectDuplicateKeys: true })
        const input = surveyField === undefined ? await read(config)
          : importSurveyField(await read(config), await readMissionFile(surveyField, { maxBytes: 262144, preserveBom: true }), 'campaign')
        const survey = linkSurveyCosts(analyzeFarmCosts(text), { option: surveyOption, config: input, packs: await read(surveyPacks), series: surveySeries === undefined ? undefined : await read(surveySeries) })
        // An option whose plan does not support its costs cannot set an aircraft price.
        const purchaseLimits = survey.status === 'checked' ? report.purchaseLimits : report.purchaseLimits.filter(row => row.fleet !== surveyOption)
        await printAsync(JSON.stringify({ ...report, purchaseLimits, survey }))
        process.exitCode = report.status === 'complete' && survey.status === 'checked' ? 0 : 2
        return
      }
      await printAsync(JSON.stringify(report))
      process.exitCode = report.status === 'complete' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Farm cost comparison unavailable. Check the ledger, amounts, work coverage and any time log, airframe quotes or survey files.')
    }
  },
})
