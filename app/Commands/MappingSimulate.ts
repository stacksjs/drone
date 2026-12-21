import { defineCommand } from '@stacksjs/cli'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { compareSimulatedHeadings } from '../../resources/functions/drone/mapping/simulated-headings'
import { collectSurveyCampaign } from '../../resources/functions/drone/mapping/campaign-collection'
import type { SurveyScenario } from '../../resources/functions/drone/mapping/runtime'
import { simulateSurvey, surveyScenarios } from '../../resources/functions/drone/mapping/runtime'
import { surveyQuality } from '../../resources/functions/drone/mapping/quality'
import { writeSurveyDataset } from '../../resources/functions/drone/mapping/export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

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
      if (!/^\d+$/.test(options.seconds)) throw new RangeError('Survey seconds must be an integer from 8..120')
      let config: unknown
      if (options.config) {
        try { config = JSON.parse(await readMissionFile(options.config)) }
        catch { throw new TypeError('Invalid survey configuration JSON or file') }
      }
      if (options.field !== undefined) {
        if (!options.config || (!options.sorties && options.sortie === undefined))
          throw new TypeError('Provide --config and --sorties or --sortie with --field')
        config = importSurveyField(config, await readMissionFile(options.field, { maxBytes: 262144, preserveBom: true }))
      }
      if (options.readoutUs !== undefined && !/^(0|[1-9][0-9]{0,4})$/.test(options.readoutUs)) throw new RangeError('Invalid row readout in microseconds')
      const readoutUs = options.readoutUs === undefined ? undefined : Number(options.readoutUs)
      if (options.compareHeadings && (!options.sorties || options.packs === undefined))
        throw new TypeError('Heading comparison requires --sorties and --packs')
      if (options.packs !== undefined && !options.sorties) throw new TypeError('Supply --sorties with --packs')
      if (options.sorties) {
        if (!options.config || options.sortie !== undefined || options.scenario !== 'nominal')
          throw new RangeError('Campaign requires --config, nominal scenario and no individual sortie')
        const packs = options.packs === undefined ? undefined : JSON.parse(await readMissionFile(options.packs, { maxBytes: 4096 }))
        if (options.compareHeadings) {
          const comparison = await compareSimulatedHeadings(config, packs, Number(options.seconds), readoutUs, options.output)
          await printAsync(JSON.stringify(comparison, null, 2))
          if (!comparison.best) process.exitCode = 2
          return
        }
        const report = await collectSurveyCampaign(config, Number(options.seconds), readoutUs, options.output, packs)
        await printAsync(JSON.stringify(report, null, 2))
        if (!report.flightsCompleted) process.exitCode = 1
        else if (report.visit && !report.visit.selected) process.exitCode = 2
        return
      }
      if (options.sortie !== undefined && (!options.config || !/^[1-9][0-9]{0,2}$/.test(options.sortie)))
        throw new RangeError('Supply --config and a positive sortie number')
      const sortie = options.sortie === undefined ? undefined : Number(options.sortie)
      const run = simulateSurvey({ sortie, readoutUs, scenario: options.scenario as SurveyScenario, seconds: Number(options.seconds), config })
      const dataset = options.output ? await writeSurveyDataset(options.output, run) : null
      await printAsync(JSON.stringify({ status: run.status, sortie: run.plan.sortie, reason: run.reason, evidence: run.evidence, physicalFlightEnabled: run.physicalFlightEnabled, boardNeutral: run.boardNeutral, captures: run.captures.length, quality: surveyQuality(run), dataset }, null, 2))
      const expected = ['nominal', 'crosshatch', 'terrain'].includes(options.scenario) ? 'completed' : ['rc-override', 'position-loss', 'imu-loss'].includes(options.scenario) ? 'blocked' : 'aborted'
      if (run.status !== expected || !run.boardNeutral) process.exitCode = 1
    }
    catch (error) {
      process.exitCode = 1
      try { await printErrorAsync(error instanceof Error ? error.message : String(error)) }
      catch { /* Preserve failure status when diagnostics close. */ }
    }
  },
})
