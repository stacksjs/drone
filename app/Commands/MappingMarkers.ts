import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { codedSurvey } from '../../resources/functions/drone/mapping/coded-survey'
import { readReviewPng } from '../../resources/functions/drone/mapping/photo'

export default defineCommand({
  name: 'mapping:markers <photo>',
  description: 'Review Field 6 v1 candidate centres in a corrected PNG without assigning survey points',
  async handle(_options, photo) {
    try {
      const image = await readReviewPng(photo)
      const { sha256, width, height } = image
      const scan = codedSurvey(image, 'field-6-v1')
      await printAsync(JSON.stringify({ kind: 'field-marker-review-v1', sha256, width, height, ...scan }))
      process.exitCode = scan.status === 'review' && scan.readings.length && !scan.duplicates.length ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Marker review unavailable. Check the corrected RGB or RGBA PNG.') }
      catch { /* Preserve the failure status when the diagnostic stream closes. */ }
    }
  },
})
