import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { ReferenceDrive, ReferencePlant } from '../../resources/functions/drone/controls/reference-plant'
import type { ControlScenario } from '../../resources/functions/drone/controls/simulation'
import { controlScenarios, simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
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
      if (!controlScenarios.includes(options.scenario as ControlScenario)) throw new RangeError('Unknown control scenario')
      const result = simulateMultirotor({ scenario: options.scenario as ControlScenario, seconds: Number(options.seconds), sensorDelayMs: options.sensorDelayMs === undefined ? undefined : Number(options.sensorDelayMs), plant: options.plant as ReferencePlant | undefined, drive: options.drive as ReferenceDrive | undefined, openCircuitV: options.batteryV === undefined ? undefined : Number(options.batteryV) })
      // eslint-disable-next-line
      await printAsync(JSON.stringify(result, (key, value) => typeof value === 'bigint' ? String(value) : value, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
