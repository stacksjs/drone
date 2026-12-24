import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import { createGroundProfile, groundChassis, groundScenarios } from '../../resources/functions/drone/vehicles/ground/profile'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

export default defineCommand({
  name: 'ground:simulate',
  description: 'Run the owned differential or Ackermann ground mission, implement and failsafe simulation',
  options: {
    '--scenario <name>': { description: groundScenarios.join(', '), default: 'nominal' },
    '--seconds <n>': { description: 'Integer virtual duration, 2..180 seconds', default: '120' },
    '--chassis <name>': { description: groundChassis.join(', '), default: 'differential' },
  },
  async handle(options) {
    try {
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 2, max: 180 })
      const result = await runVehicleSimulation(createGroundProfile(options.scenario, { chassis: options.chassis as typeof groundChassis[number] }), { scenario: options.scenario, seconds })
      const { trace, path, ...report } = result
      await printAsync(JSON.stringify({ ...report, recordedMissionRows: trace.rows.length, evaluatedPathRows: path.length }, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = ['nominal', 'logistics'].includes(options.scenario) ? 'completed' : options.scenario === 'host-loss' ? 'host-lost' : 'blocked'
      if (result.status !== expected) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
