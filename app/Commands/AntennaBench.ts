import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import { antennaBenchScenarios, runAntennaBench } from '../../resources/functions/drone/antenna/bench'
import type { AntennaBenchScenario } from '../../resources/functions/drone/antenna/bench'

export default defineCommand({
  name: 'antenna:bench',
  aliases: ['antenna:simulate'],
  description: 'Simulate selected-vehicle antenna tracking and modeled pointing/link evidence',
  options: {
    '--scenario <name>': { description: antennaBenchScenarios.join(', '), default: 'nominal' },
    '--seconds <n>': { description: 'Integer virtual duration, 10..60 seconds', default: '12' },
  },
  async handle(options) {
    try { await printAsync(JSON.stringify(runAntennaBench({ scenario: options.scenario as AntennaBenchScenario, seconds: parseIntOption(options.seconds, { name: 'seconds', min: 10, max: 60 }) }), null, 2)) }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
