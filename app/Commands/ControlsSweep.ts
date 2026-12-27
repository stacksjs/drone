import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { ReferenceDrive, ReferencePlant } from '../../resources/functions/drone/controls/reference-plant'
import { monteCarloMultirotor } from '../../resources/functions/drone/controls/monte-carlo'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'controls:sweep',
  description: 'Run a seeded Monte Carlo sweep of sensor errors, delay and plant mismatch over the simulated multirotor step',
  options: {
    '--samples <n>': { description: 'Samples, 1..200', default: '20' },
    '--seed <n>': { description: 'Unsigned 32-bit seed that fixes every draw', default: '1' },
    '--seconds <n>': { description: 'Virtual duration per sample, 10..60 seconds', default: '20' },
    '--estimator-aiding <mode>': 'Optional in-flight attitude aiding: gnss-acceleration',
    '--plant <name>': 'Independent plant: reference-rigid-v1 or reference-rotor-v1',
    '--drive <name>': 'Rotor plant drive: open-loop or bus-compensated-v1',
  },
  async handle(options) {
    try {
      const estimatorAiding = optionalStringOption(options.estimatorAiding, 'Supply a single --estimator-aiding value') as 'gnss-acceleration' | undefined
      const plant = optionalStringOption(options.plant, 'Supply a single --plant value') as ReferencePlant | undefined
      const drive = optionalStringOption(options.drive, 'Supply a single --drive value') as ReferenceDrive | undefined
      const result = monteCarloMultirotor({ samples: parseIntOption(options.samples, { name: 'samples', min: 1, max: 200 }), seed: parseIntOption(options.seed, { name: 'seed', min: 0, max: 0xFFFFFFFF }), seconds: parseIntOption(options.seconds, { name: 'seconds', min: 10, max: 60 }), ...(estimatorAiding === undefined ? {} : { estimatorAiding }), plant, drive })
      await printAsync(JSON.stringify(result, null, 2))
      if (result.failed.length) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
