import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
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
      try { await printErrorAsync('Photo checks unavailable. Check the model, file hashes, marks and control geometry.') }
      catch { /* Keep failure status when the diagnostic stream closes. */ }
    }
  },
})
