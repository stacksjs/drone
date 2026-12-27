import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseEnumOption, parseIntOption, parseOptionalIntOption, parseOptionalNumberOption } from '@stacksjs/cli/parse'
import type { ReferenceDrive, ReferencePlant } from '../../resources/functions/drone/controls/reference-plant'
import { controlScenarios, simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'
export default defineCommand({
  name: 'controls:simulate',
  description: 'Run the owned estimator and multirotor controller in a bounded rigid-body simulation',
  options: {
    '--scenario <name>': { description: 'hover, step, wind, delay or imu-loss', default: 'step' },
    '--seconds <n>': { description: 'Integer virtual duration, 2..60 seconds', default: '20' },
    '--sensor-delay-ms <ms>': 'Additional modeled sensor latency, 0..200 ms',
    '--plant <name>': 'Independent plant: reference-rigid-v1 or reference-rotor-v1',
    '--drive <name>': 'Rotor plant drive: open-loop or bus-compensated-v1',
    '--battery-v <volts>': 'Rotor plant open-circuit battery voltage, 13.2..16.8',
  },
  async handle(options) {
    try {
      const scenario = parseEnumOption(options.scenario, controlScenarios, { name: 'scenario' })
      const plant = optionalStringOption(options.plant, 'Supply a single --plant value') as ReferencePlant | undefined
      const drive = optionalStringOption(options.drive, 'Supply a single --drive value') as ReferenceDrive | undefined
      const result = simulateMultirotor({ scenario, seconds: parseIntOption(options.seconds, { name: 'seconds', min: 2, max: 60 }), sensorDelayMs: parseOptionalIntOption(options.sensorDelayMs, { name: 'sensor-delay-ms', min: 0, max: 200 }), plant, drive, openCircuitV: parseOptionalNumberOption(options.batteryV, { name: 'battery-v', min: 13.2, max: 16.8 }) })
      // eslint-disable-next-line
      await printAsync(JSON.stringify(result, (key, value) => typeof value === 'bigint' ? String(value) : value, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
