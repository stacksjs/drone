import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { PowerLineReview, PowerLineReviewInput } from '../../resources/functions/drone/inspection/power-line-evidence'
import { createPowerLineReview, parsePowerLineRecording } from '../../resources/functions/drone/inspection/power-line-evidence'
import { writePowerLineDataset } from '../../resources/functions/drone/inspection/power-line-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'inspection:line-review <recording>',
  description: 'Record a person\'s observation about one conductor pixel in a power-line photo',
  options: {
    '--id <id>': 'Required new review identity',
    '--capture <id>': 'Required capture identity',
    '--conductor <id>': 'Required conductor at that pixel, named by the reviewer',
    '--reviewer <id>': 'Required reviewer identity, declared and not authenticated',
    '--reviewed-at <time>': 'Required UTC time, for example 2026-12-23T12:00:00.000Z',
    '--decision <name>': 'Required: suspected-defect, no-defect-observed or needs-follow-up',
    '--modality <name>': 'Required: visible or thermal',
    '--x <n>': 'Required pixel column',
    '--y <n>': 'Required pixel row',
    '--note <text>': 'Required observation in the reviewer\'s words',
    '--reviews <path>': 'Existing reviews.json to check and keep',
    '--output <directory>': 'Required new private dataset; the original stays unchanged',
  },
  async handle(options, path) {
    try {
      if (![options.id, options.capture, options.conductor, options.reviewer, options.reviewedAt, options.decision, options.modality, options.x, options.y, options.note, options.output].every(value => typeof value === 'string' && value.length > 0)) throw new TypeError('Specify all required review fields and --output')
      const reviewsPath = optionalStringOption(options.reviews, 'Supply a single --reviews path')
      const run = parsePowerLineRecording(await readMissionFile(path))
      let retained: unknown = []
      if (reviewsPath) {
        try { retained = JSON.parse(await readMissionFile(reviewsPath)) }
        catch { throw new TypeError('Invalid retained power-line reviews JSON or file') }
        if (!Array.isArray(retained) || retained.length >= 64) throw new RangeError('Retained reviews must be an array of at most 63 records')
      }
      const review = await createPowerLineReview(run, { id: options.id!, captureId: options.capture!, conductorId: options.conductor!, reviewerId: options.reviewer!, reviewedAt: options.reviewedAt!, decision: options.decision as PowerLineReviewInput['decision'], modality: options.modality as PowerLineReviewInput['modality'], pixel: [parseIntOption(options.x, { name: 'x', min: 0, max: 16384 }), parseIntOption(options.y, { name: 'y', min: 0, max: 16384 })], note: options.note! })
      const dataset = await writePowerLineDataset(options.output!, run, [...retained as PowerLineReview[], review])
      await printAsync(JSON.stringify({ review, retainedReviews: (retained as PowerLineReview[]).length, dataset }, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
