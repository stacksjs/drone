import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { herdByteLimit } from '../../resources/functions/drone/agriculture/herd'
import { writeHerdReview } from '../../resources/functions/drone/agriculture/herd-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, parseStrictNonNegativeInt } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:herd <block> <patrol> <asOfMs> <directory>',
  description: 'Screen a registered thermal snapshot for overlapping pasture heat signatures',
  options: {
    '--view <path>': 'Registered north-up reference view for blind phone marking',
    '--history <path>': 'Earlier snapshots and a maximum gap for matching heat signatures',
    '--reference <path>': 'Independent simultaneous block count and locations',
  },
  async handle(options, block, patrol, asOfMs, directory) {
    try {
      const parsedAsOfMs = parseStrictNonNegativeInt(asOfMs, 'Invalid assessment time')
      const historyPath = optionalStringOption(options.history, 'Invalid history path')
      const referencePath = optionalStringOption(options.reference, 'Invalid reference path')
      const viewPath = optionalStringOption(options.view, 'Invalid view path')
      const read = (path: string) => readMissionFile(path, { maxBytes: herdByteLimit, preserveBom: true })
      const result = await writeHerdReview(directory, await read(block), await read(patrol), parsedAsOfMs,
        historyPath === undefined ? undefined : await read(historyPath),
        referencePath === undefined ? undefined : await read(referencePath), viewPath)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.status === 'screened' && (!result.comparison || result.comparison.status === 'compared') ? 0 : 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Herd screening unavailable. Check the block revision, capture evidence, reference, time and destination.')
    }
  },
})
