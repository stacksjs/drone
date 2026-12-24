import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { readPhotoChecks } from '../../resources/functions/drone/mapping/photo-checks'

export default defineCommand({
  name: 'mapping:photo-checks <cameras> <images> <survey>',
  description: 'Check a COLMAP photo model against separate control and check targets',
  async handle(_options, cameras, images, survey) {
    try {
      const report = await readPhotoChecks(cameras, images, survey)
      await printAsync(JSON.stringify(report))
      process.exitCode = report.status === 'within' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Photo checks unavailable. Check the model, file hashes, marks and control geometry.')
    }
  },
})
