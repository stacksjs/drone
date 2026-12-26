import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { RuntimeBenchFault } from '../../resources/functions/drone/runtime/bench'
import { recordRuntimeDiagnostics } from '../../resources/functions/drone/diagnostics/bench'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'
export default defineCommand({
  name: 'diagnostics:record',
  description: 'Record a native host runtime bench into a bounded private diagnostic journal',
  options: {
    '--output <directory>': 'Required new output directory; parent must exist',
    '--project <path>': 'Source checkout containing the native runtime',
    '--ticks <n>': { description: 'Virtual runtime ticks, 1..100000', default: '1000' },
    '--fault <name>': { description: 'none, deadline, stale, expiry, replay or version', default: 'deadline' },
  },
  async handle(options) {
    try {
      const output = requireStringOption(options.output, 'Supply --output with a new directory')
      const project = optionalStringOption(options.project, 'Supply a single --project directory path')
      const fault = optionalStringOption(options.fault, 'Supply a single --fault name')
      const ticks = requireStringOption(options.ticks ?? '1000', 'Supply a single --ticks value')
      await printAsync(JSON.stringify(await recordRuntimeDiagnostics({ directory: output, project, ticks: parseIntOption(ticks, { name: 'ticks', min: 1, max: 100000 }), fault: fault as RuntimeBenchFault }), null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
