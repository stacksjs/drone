import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { createSimulator } from '../../resources/functions/drone'

export default defineCommand({
  name: 'drone:simulate',
  description: 'Run a deterministic 30-second follow simulation without hardware',
  async handle() {
    try {
      const simulation = createSimulator()
      simulation.command('start')
      for (let step = 0; step < 150; step++) simulation.step()
      await printAsync(JSON.stringify(simulation.snapshot(), null, 2))
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})
