import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { verifySurveyBench } from '../../resources/functions/drone/mapping/verify-survey-bench'

export default defineCommand({
  name: 'mapping:verify-bench <schedule> <scheduleSha256> <directory> <manifestSha256>',
  description: 'Replay transferred full still images and recompute survey timing and Pi health concerns',
  async handle(_options, schedule, scheduleSha256, directory, manifestSha256) {
    try {
      const result = await verifySurveyBench(schedule, scheduleSha256, directory, manifestSha256)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.concerns.length ? 2 : 0
    }
    catch (error) {
      process.exitCode = 1
      try { await printErrorAsync(error instanceof Error ? error.message : 'Bench replay failed') }
      catch { /* Preserve failure status on a closed stream. */ }
    }
  },
})
