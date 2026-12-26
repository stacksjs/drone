import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import { parseJsonText } from '@stacksjs/router/json'
import type { ApplicationImplement, ApplicationScenario } from '../../resources/functions/drone/application/types'
import { exampleApplicationConfig } from '../../resources/functions/drone/application/fixtures'
import { applicationScenarios, simulateAerialApplication, simulateApplication } from '../../resources/functions/drone/application/runtime'
import { processApplication } from '../../resources/functions/drone/application/coverage'
import { applicationAircraftSummary } from '../../resources/functions/drone/application/aerial'
import { writeApplicationDataset } from '../../resources/functions/drone/application/export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'application:simulate',
  description: 'Run owned inert sprayer or spreader physics with independent implement authority and metering',
  options: {
    '--config <path>': 'Optional explicit application JSON instead of a preset',
    '--vehicle <name>': { description: 'ground or quadcopter; quadcopter requires an aerial water configuration', default: 'ground' },
    '--implement <name>': 'Preset: sprayer or spreader, defaults to sprayer',
    '--scenario <name>': { description: applicationScenarios.join(', '), default: 'nominal' },
    '--mode <name>': { description: 'test or apply; apply also requires explicit implement authorization', default: 'test' },
    '--authorize-implement': { description: 'Grant the separate modeled implement lease', default: false },
    '--visit <id>': { description: 'Explicit recording identity', default: 'application-visit-1' },
    '--seconds <n>': { description: 'Virtual duration, 2..180 integer seconds', default: '120' },
    '--output <directory>': 'New private recording, coverage, calibration and material dataset',
  },
  async handle(options) {
    try {
      const mode = requireStringOption(options.mode, 'Application requires mode test/apply and integer seconds 2..180')
      const vehicle = requireStringOption(options.vehicle, 'Application vehicle must be ground or quadcopter')
      const configPath = optionalStringOption(options.config, 'Supply a single --config path')
      const implement = optionalStringOption(options.implement, 'Supply a single --implement preset')
      const scenario = requireStringOption(options.scenario, 'Supply a single --scenario value')
      const visit = requireStringOption(options.visit, 'Supply a single --visit value')
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      if (!['test', 'apply'].includes(mode)) throw new RangeError('Application requires mode test/apply and integer seconds 2..180')
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 2, max: 180 })
      if (!['ground', 'quadcopter'].includes(vehicle)) throw new RangeError('Application vehicle must be ground or quadcopter')
      if (configPath && implement) throw new TypeError('Choose an explicit configuration or an implement preset')
      if (vehicle === 'quadcopter' && !configPath) throw new TypeError('Quadcopter simulation requires an explicit aerial water configuration')
      let config: unknown
      if (configPath) {
        const text = await readMissionFile(configPath, { maxBytes: 256 * 1024 })
        try { config = parseJsonText(text, { rejectDuplicateKeys: true }) }
        catch { throw new TypeError('Invalid application configuration JSON') }
      }
      else config = exampleApplicationConfig((implement ?? 'sprayer') as ApplicationImplement)
      const request = { scenario: scenario as ApplicationScenario, visitId: visit, seconds, authorizeImplement: options.authorizeImplement, testMode: mode === 'test' }
      const aerial = vehicle === 'quadcopter' ? simulateAerialApplication(config, request) : null
      const run = aerial ?? simulateApplication({ ...request, config })
      const report = processApplication(run)
      const dataset = output ? await writeApplicationDataset(output, run) : null
      const aircraft = applicationAircraftSummary(run)
      await printAsync(JSON.stringify({ status: run.status, reason: run.reason, visitId: run.options.visitId, implement: run.config.implement.type, unit: report.unit, emittedAmount: report.emittedAmount, inFieldAmount: report.inFieldAmount, excludedAmount: report.excludedAmount, outsideAmount: report.outsideAmount, inFlightAmount: report.inFlightAmount, coveredAreaM2: report.coveredAreaM2, missedAreaM2: report.missedAreaM2, overlapAreaM2: report.overlapAreaM2, shutdown: run.shutdown, faultDemonstrated: run.faultDemonstrated, ...(aircraft ? { aircraft } : {}), physicalTrialEligible: false, physicalApplicationVerified: false, dataset }, null, 2))
      const expected = scenario === 'nominal' ? run.status === (run.options.testMode || !run.options.authorizeImplement ? 'dry-completed' : 'completed') : run.faultDemonstrated && ['blocked', 'host-lost'].includes(run.status)
      if (!expected) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
