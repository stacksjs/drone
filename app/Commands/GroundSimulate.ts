import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import { createGroundProfile, groundChassis, groundScenarios } from '../../resources/functions/drone/vehicles/ground/profile'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { requireStringOption } from '../../resources/functions/drone/shared/cli-options'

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
      const scenario = requireStringOption(options.scenario ?? 'nominal', 'Select a single valid ground scenario')
      const chassis = requireStringOption(options.chassis ?? 'differential', 'Select a single valid ground chassis') as typeof groundChassis[number]
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 2, max: 180 })
      const result = await runVehicleSimulation(createGroundProfile(scenario, { chassis }), { scenario, seconds })
      const { trace, path, ...report } = result
      await printAsync(JSON.stringify({ ...report, recordedMissionRows: trace.rows.length, evaluatedPathRows: path.length }, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = ['nominal', 'logistics'].includes(scenario) ? 'completed' : scenario === 'host-loss' ? 'host-lost' : 'blocked'
      if (result.status !== expected) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
