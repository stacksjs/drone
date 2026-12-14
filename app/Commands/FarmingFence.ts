import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { fenceByteLimit } from '../../resources/functions/drone/agriculture/fence'
import { writeFenceReview } from '../../resources/functions/drone/agriculture/fence-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:fence <route> <reference> <current> <asOfMs> <directory>',
  description: 'Compare registered fence strips and preserve the patrol images for private review',
  options: { '--review <path>': 'Optional reviewer decisions bound to this survey' },
  async handle(options, route, reference, current, asOfMs, directory) {
    try {
      if (!/^(0|[1-9][0-9]{0,15})$/.test(asOfMs)) throw new TypeError('Invalid assessment time')
      const read = (path: string) => readMissionFile(path, { maxBytes: fenceByteLimit, preserveBom: true })
      const result = await writeFenceReview(directory, await read(route), await read(reference), await read(current), Number(asOfMs),
        options.review === undefined ? undefined : await read(options.review))
      await printAsync(JSON.stringify(result))
      process.exitCode = result.unknownMm ? 2 : 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Fence comparison unavailable. Check route, patrol evidence, review and destination.') }
      catch { /* Preserve failure if the diagnostic stream closes. */ }
    }
  },
})
