import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { fenceByteLimit } from '../../resources/functions/drone/agriculture/fence'
import { writeFencePhotos } from '../../resources/functions/drone/agriculture/fence-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, parseStrictNonNegativeInt } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:fence-photos <route> <campaign> <asOfMs> <directory>',
  description: 'Register paired photographs and extract top rail strips for private fence inspection',
  options: { '--review <path>': 'Optional reviewer decisions bound to this survey' },
  async handle(options, route, campaign, asOfMs, directory) {
    try {
      const parsedAsOfMs = parseStrictNonNegativeInt(asOfMs, 'Invalid assessment time')
      const reviewPath = optionalStringOption(options.review, 'Invalid review path')
      const read = (path: string) => readMissionFile(path, { maxBytes: fenceByteLimit, preserveBom: true })
      const result = await writeFencePhotos(directory, await read(route), campaign, parsedAsOfMs,
        reviewPath === undefined ? undefined : await read(reviewPath))
      await printAsync(JSON.stringify(result))
      process.exitCode = result.unknownMm ? 2 : 0
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Fence comparison unavailable. Check route, patrol evidence, review and destination.')
    }
  },
})
