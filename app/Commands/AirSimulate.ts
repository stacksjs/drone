import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { AirEnergyControl } from '../../resources/functions/drone/vehicles/air'
import { airEnergyControls, airScenarios, createAirProfile } from '../../resources/functions/drone/vehicles/air'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { requireStringOption } from '../../resources/functions/drone/shared/cli-options'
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
      const scenario = requireStringOption(options.scenario ?? 'nominal', 'Select a single valid air scenario')
      const energyControl = requireStringOption(options.energyControl ?? 'bounded-energy-v1', 'Select a single valid energy control') as AirEnergyControl
      const result = runVehicleSimulation(createAirProfile(scenario, { energyControl }), { scenario, seconds: parseIntOption(options.seconds, { name: 'seconds', min: 2, max: 180 }) })
      const { trace, path, ...report } = result
      await printAsync(JSON.stringify({ ...report, recordedMissionRows: trace.rows.length, evaluatedPathRows: path.length }, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = ['nominal', 'crosswind'].includes(scenario) ? 'completed' : scenario === 'host-loss' ? 'host-lost' : 'blocked'
      if (result.status !== expected) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
