import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { captureSlot } from '../../resources/functions/drone/mapping/scheduled-capture'

export default defineCommand({
  name: 'mapping:capture-slot <schedule> <sha256> <flight> <slot>',
  description: 'Collect one IMX500 bench still for an unused scheduled slot',
  options: {
    '--project <path>': { description: 'Project containing the Pi camera worker' },
  },
  async handle(options, schedule, sha256, flight, slot) {
    try {
      await printAsync(JSON.stringify(await captureSlot(schedule, sha256, flight, slot, options.project)))
      process.exitCode = 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Capture unavailable or outcome uncertain. Preserve the visit and inspect the slot before any new acquisition.') }
      catch { /* Preserve failure status on a closed stream. */ }
    }
  },
})
