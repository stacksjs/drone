import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { AirEnergyControl } from '../../resources/functions/drone/vehicles/air'
import { airEnergyControls, airScenarios, createAirProfile } from '../../resources/functions/drone/vehicles/air'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
export default defineCommand({
  name: 'air:simulate',
  description: 'Exercise our aerodynamic fixed-wing trainer on the owned sensor, estimator, mission and authority runtime',
  options: {
    '--scenario <name>': { description: airScenarios.join(', '), default: 'nominal' },
    '--seconds <n>': { description: 'Maximum virtual duration, 2..180 seconds', default: '120' },
    '--energy-control <name>': { description: airEnergyControls.join(', '), default: 'bounded-energy-v1' },
  },
  async handle(options) {
    try {
      const result = runVehicleSimulation(createAirProfile(options.scenario, { energyControl: options.energyControl as AirEnergyControl }), { scenario: options.scenario, seconds: parseIntOption(options.seconds, { name: 'seconds', min: 2, max: 180 }) })
      const { trace, path, ...report } = result
      await printAsync(JSON.stringify({ ...report, recordedMissionRows: trace.rows.length, evaluatedPathRows: path.length }, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = ['nominal', 'crosswind'].includes(options.scenario) ? 'completed' : options.scenario === 'host-loss' ? 'host-lost' : 'blocked'
      if (result.status !== expected) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
