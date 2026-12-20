import { defineCommand } from '@stacksjs/cli'
import { print, printError } from '@stacksjs/cli/output'
import { monteCarloMultirotor } from '../../resources/functions/drone/controls/monte-carlo'

export default defineCommand({
  name: 'controls:sweep',
  description: 'Run a seeded Monte Carlo sweep of sensor errors, delay and plant mismatch over the simulated multirotor step',
  options: {
    '--samples <n>': { description: 'Samples, 1..200', default: '20' },
    '--seed <n>': { description: 'Unsigned 32-bit seed that fixes every draw', default: '1' },
    '--seconds <n>': { description: 'Virtual duration per sample, 10..60 seconds', default: '20' },
  },
  handle(options) {
    try {
      const result = monteCarloMultirotor({ samples: Number(options.samples), seed: Number(options.seed), seconds: Number(options.seconds) })
      print(JSON.stringify(result, null, 2))
      if (result.failed.length) process.exitCode = 1
    }
    catch (error) { printError(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
