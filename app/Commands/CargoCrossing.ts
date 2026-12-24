import type { CarrierCrossingScenario } from '../../resources/functions/drone/cargo/crossing'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { carrierCrossingScenarios, carrierCrossingSummary, simulateCarrierCrossing } from '../../resources/functions/drone/cargo/crossing'

export default defineCommand({
  name: 'cargo:crossing',
  description: 'Fly two owned modeled carriers on crossing routes, where one yields to the other',
  options: {
    '--scenario <name>': { description: carrierCrossingScenarios.join(', '), default: 'nominal' },
  },
  async handle(options) {
    try {
      const summary = carrierCrossingSummary(simulateCarrierCrossing({ scenario: options.scenario as CarrierCrossingScenario }))
      await printAsync(JSON.stringify(summary, null, 2))
      // Both crossed with enough room between them. Anything else is an incomplete outcome, even when it ended safely.
      if (summary.status !== 'completed') process.exitCode = 2
    }
    catch (error) { process.exitCode = 1; await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)) }
  },
})
