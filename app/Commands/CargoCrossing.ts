import type { CarrierCrossingScenario } from '../../resources/functions/drone/cargo/crossing'
import { defineCommand } from '@stacksjs/cli'
import { print, printError } from '@stacksjs/cli/output'
import { carrierCrossingScenarios, carrierCrossingSummary, simulateCarrierCrossing } from '../../resources/functions/drone/cargo/crossing'

export default defineCommand({
  name: 'cargo:crossing',
  description: 'Fly two owned modeled carriers on crossing routes, where one yields to the other',
  options: {
    '--scenario <name>': { description: carrierCrossingScenarios.join(', '), default: 'nominal' },
  },
  handle(options) {
    try {
      const summary = carrierCrossingSummary(simulateCarrierCrossing({ scenario: options.scenario as CarrierCrossingScenario }))
      print(JSON.stringify(summary, null, 2))
      // Both crossed with enough room between them. Anything else is an incomplete outcome, even when it ended safely.
      if (summary.status !== 'completed') process.exitCode = 2
    }
    catch (error) { printError(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
