import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { benchSurvey } from '../../resources/functions/drone/mapping/bench-survey'

export default defineCommand({
  name: 'mapping:bench-survey <schedule> <sha256> <flight> <frames> <output>',
  description: 'Measure sequential IMX500 bench captures against the planned full still interval',
  options: {
    '--project <path>': { description: 'Project containing the Pi camera worker' },
    '--pi-health': 'Read Pi 5 health before the run and after each saved frame',
  },
  async handle(options, schedule, sha256, flight, frames, output) {
    try {
      const result = await benchSurvey(schedule, sha256, flight, frames, output, options.project, options.piHealth)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.concerns.length ? 2 : 0
    }
    catch (error) {
      process.exitCode = 1
      try { await printErrorAsync(error instanceof Error ? error.message : 'Bench failed. Keep partial files for inspection.') }
      catch { /* Preserve failure status on a closed stream. */ }
    }
  },
})
