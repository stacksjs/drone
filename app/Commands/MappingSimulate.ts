import { defineCommand } from '@stacksjs/cli'
import { parseJsonText } from '@stacksjs/router/json'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import { compareSimulatedHeadings } from '../../resources/functions/drone/mapping/simulated-headings'
import { collectSurveyCampaign } from '../../resources/functions/drone/mapping/campaign-collection'
import type { SurveyScenario } from '../../resources/functions/drone/mapping/runtime'
import { simulateSurvey, surveyScenarios } from '../../resources/functions/drone/mapping/runtime'
import { surveyQuality } from '../../resources/functions/drone/mapping/quality'
import { writeSurveyDataset } from '../../resources/functions/drone/mapping/export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'mapping:simulate',
  description: 'Collect capture-bound synthetic survey images through the owned mission runtime',
  options: {
    '--scenario <name>': { description: surveyScenarios.join(', '), default: 'nominal' },
    '--seconds <n>': { description: 'Maximum virtual duration, 8..120 integer seconds', default: '100' },
    '--readout-us <n>': 'Integrate synthetic exposure with first-to-last row delay in microseconds, zero for global shutter',
    '--compare-headings': 'Rehearse plan-eligible directions with --sorties and --packs and compare simulated visits',
    '--packs <path>': 'Check a whole visit with survey-packs-v3 and --sorties',
    '--sorties': 'Simulate the raw campaign in order with a fresh pack for each flight',
    '--sortie <n>': 'Simulate one flight of the raw campaign for --config, numbered from 1',
    '--config <path>': 'Optional bounded survey JSON',
    '--field <path>': 'GeoJSON field paired with --config for a raw survey campaign',
    '--output <directory>': 'New private collection directory or comparison report with replay settings',
  },
  async handle(options) {
    try {
      const scenario = requireStringOption(options.scenario, 'Supply a single --scenario value')
      const configPath = optionalStringOption(options.config, 'Supply a single --config path')
      const fieldPath = optionalStringOption(options.field, 'Supply a single --field path')
      const packsPath = optionalStringOption(options.packs, 'Supply a single --packs path')
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      const readoutOption = optionalStringOption(options.readoutUs, 'Invalid row readout in microseconds')
      const sortieOption = optionalStringOption(options.sortie, 'Supply --config and a positive sortie number')
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 8, max: 120 })
      let config: unknown
      if (configPath) {
        try { config = parseJsonText(await readMissionFile(configPath), { rejectDuplicateKeys: true }) }
        catch { throw new TypeError('Invalid survey configuration JSON or file') }
      }
      if (fieldPath !== undefined) {
        if (!configPath || (!options.sorties && sortieOption === undefined))
          throw new TypeError('Provide --config and --sorties or --sortie with --field')
        config = importSurveyField(config, await readMissionFile(fieldPath, { maxBytes: 262144, preserveBom: true }))
      }
      if (readoutOption !== undefined && !/^(0|[1-9][0-9]{0,4})$/.test(readoutOption)) throw new RangeError('Invalid row readout in microseconds')
      const readoutUs = readoutOption === undefined ? undefined : Number(readoutOption)
      if (options.compareHeadings && (!options.sorties || packsPath === undefined))
        throw new TypeError('Heading comparison requires --sorties and --packs')
      if (packsPath !== undefined && !options.sorties) throw new TypeError('Supply --sorties with --packs')
      if (options.sorties) {
        if (!configPath || sortieOption !== undefined || scenario !== 'nominal')
          throw new RangeError('Campaign requires --config, nominal scenario and no individual sortie')
        const packs = packsPath === undefined ? undefined : parseJsonText(await readMissionFile(packsPath, { maxBytes: 4096 }), { rejectDuplicateKeys: true })
        if (options.compareHeadings) {
          const comparison = await compareSimulatedHeadings(config, packs, seconds, readoutUs, output)
          await printAsync(JSON.stringify(comparison, null, 2))
          if (!comparison.best) process.exitCode = 2
          return
        }
        const report = await collectSurveyCampaign(config, seconds, readoutUs, output, packs)
        await printAsync(JSON.stringify(report, null, 2))
        if (!report.flightsCompleted) process.exitCode = 1
        else if (report.visit && !report.visit.selected) process.exitCode = 2
        return
      }
      if (sortieOption !== undefined && (!configPath || !/^[1-9][0-9]{0,2}$/.test(sortieOption)))
        throw new RangeError('Supply --config and a positive sortie number')
      const sortie = sortieOption === undefined ? undefined : Number(sortieOption)
      const run = simulateSurvey({ sortie, readoutUs, scenario: scenario as SurveyScenario, seconds, config })
      const dataset = output ? await writeSurveyDataset(output, run) : null
      await printAsync(JSON.stringify({ status: run.status, sortie: run.plan.sortie, reason: run.reason, evidence: run.evidence, physicalFlightEnabled: run.physicalFlightEnabled, boardNeutral: run.boardNeutral, captures: run.captures.length, quality: surveyQuality(run), dataset }, null, 2))
      const expected = ['nominal', 'crosshatch', 'terrain'].includes(scenario) ? 'completed' : ['rc-override', 'position-loss', 'imu-loss'].includes(scenario) ? 'blocked' : 'aborted'
      if (run.status !== expected || !run.boardNeutral) process.exitCode = 1
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})
