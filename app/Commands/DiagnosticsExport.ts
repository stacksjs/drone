import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { exportDiagnostics } from '../../resources/functions/drone/diagnostics/files'
import { requireStringOption } from '../../resources/functions/drone/shared/cli-options'
export default defineCommand({
  name: 'diagnostics:export <path>',
  description: 'Export schema-verified diagnostic records to a new private local directory',
  options: { '--output <directory>': 'Required new export directory' },
  async handle(options, path) {
    try {
      const output = requireStringOption(options.output, 'Supply --output with a new directory')
      await printAsync(JSON.stringify(await exportDiagnostics(path, output), null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
