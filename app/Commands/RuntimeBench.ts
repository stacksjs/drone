import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import { runRuntimeBench, runtimeBenchFaults, type RuntimeBenchFault } from '../../resources/functions/drone/runtime/bench'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'runtime:bench',
  description: 'Exercise the native kernel and Pi protocol with a deterministic host HAL',
  options: {
    '--ticks <n>': { description: 'Virtual 1 kHz ticks, 1..100000', default: '1000' },
    '--fault <fault>': { description: 'none, deadline, stale, expiry, replay or version', default: 'none' },
    '--project <path>': 'Drone source checkout, defaults to the current directory',
  },
  async handle(options) {
    try {
      const fault = requireStringOption(options.fault, 'Unsupported runtime bench fault')
      const project = optionalStringOption(options.project, 'Supply a single --project directory path')
      if (!runtimeBenchFaults.includes(fault as RuntimeBenchFault)) throw new Error('Unsupported runtime bench fault')
      await printAsync(JSON.stringify(await runRuntimeBench({ project, ticks: parseIntOption(options.ticks, { name: 'ticks', min: 1, max: 100000 }), fault: fault as RuntimeBenchFault }), null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
