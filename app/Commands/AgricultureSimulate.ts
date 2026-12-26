import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { AgricultureScenario } from '../../resources/functions/drone/agriculture/types'
import { agricultureScenarios, simulateAgriculture } from '../../resources/functions/drone/agriculture/runtime'
import { processAgriculture } from '../../resources/functions/drone/agriculture/layer'
import { writeAgricultureDataset } from '../../resources/functions/drone/agriculture/export'
import { readAgricultureConfig } from '../../resources/functions/drone/agriculture/files'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'agriculture:simulate',
  description: 'Collect raw red/NIR and visible imagery through the owned survey runtime and calculate a field layer',
  options: {
    '--config <path>': 'Optional explicit agriculture configuration JSON',
    '--scenario <name>': { description: agricultureScenarios.join(', '), default: 'nominal' },
    '--visit <id>': { description: 'Explicit recording visit identity', default: 'field-visit' },
    '--seconds <n>': { description: 'Virtual duration, 8..120 integer seconds', default: '100' },
    '--output <directory>': 'New private raw-band, layer, parcel and observation dataset',
  },
  async handle(options) {
    try {
      const configPath = optionalStringOption(options.config, 'Supply a single --config path')
      const scenario = requireStringOption(options.scenario, 'Supply a single --scenario value')
      const visit = requireStringOption(options.visit, 'Supply a single --visit value')
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 8, max: 120 })
      const config = configPath ? await readAgricultureConfig(configPath) : undefined
      const run = simulateAgriculture({ config, scenario: scenario as AgricultureScenario, seconds, visitId: visit })
      const layer = processAgriculture(run)
      const dataset = output ? await writeAgricultureDataset(output, run) : null
      await printAsync(JSON.stringify({ status: run.status, reason: run.reason, visitId: run.visitId, captures: run.captures.length, boardNeutral: run.survey.boardNeutral, fieldAreaM2: layer.fieldAreaM2, observedAreaM2: layer.observedAreaM2, meanNdvi: layer.meanNdvi, parcels: layer.parcels, physicalFlightEnabled: false, physicalCalibrationVerified: false, physicalAgronomyVerified: false, dataset }, null, 2))
      const expected = scenario === 'nominal' ? 'completed' : ['position-loss', 'rc-override'].includes(scenario) ? 'blocked' : 'aborted'
      if (run.status !== expected || !run.survey.boardNeutral) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
