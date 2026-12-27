import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { captureSlot } from '../../resources/functions/drone/mapping/scheduled-capture'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'mapping:capture-slot <schedule> <sha256> <flight> <slot>',
  description: 'Collect one IMX500 bench still for an unused scheduled slot',
  options: {
    '--project <path>': { description: 'Project containing the Pi camera worker' },
  },
  async handle(options, schedule, sha256, flight, slot) {
    try {
      const project = optionalStringOption(options.project, 'Supply a single --project path')
      await printAsync(JSON.stringify(await captureSlot(schedule, sha256, flight, slot, project)))
      process.exitCode = 0
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Capture unavailable or outcome uncertain. Preserve the visit and inspect the slot before any new acquisition.')
    }
  },
})
