import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { pestLimit } from '../../resources/functions/drone/agriculture/pests'
import { writePestReview } from '../../resources/functions/drone/agriculture/pests-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, parseStrictNonNegativeInt } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:pests <route> <history> <asOfMs> <directory>',
  description: 'Track canopy loss on registered RGB surveys and prepare ground inspections',
  options: { '--review <path>': 'Optional scout decisions referencing local alert IDs' },
  async handle(options, route, history, asOfMs, directory) {
    try {
      const parsedAsOfMs = parseStrictNonNegativeInt(asOfMs, 'Invalid assessment time')
      const reviewPath = optionalStringOption(options.review, 'Invalid review path')
      const read = (path: string) => readMissionFile(path, { maxBytes: pestLimit, preserveBom: true })
      const result = await writePestReview(directory, await read(route), await read(history), parsedAsOfMs,
        reviewPath === undefined ? undefined : await read(reviewPath))
      await printAsync(JSON.stringify(result))
      process.exitCode = result.status === 'screened' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Pest scouting unavailable. Check the route, image evidence, dates, review and destination.')
    }
  },
})
