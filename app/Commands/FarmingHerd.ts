import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { herdByteLimit } from '../../resources/functions/drone/agriculture/herd'
import { writeHerdReview } from '../../resources/functions/drone/agriculture/herd-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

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
      if (!/^(0|[1-9][0-9]{0,15})$/.test(asOfMs)) throw new TypeError('Invalid assessment time')
      const read = (path: string) => readMissionFile(path, { maxBytes: herdByteLimit, preserveBom: true })
      const result = await writeHerdReview(directory, await read(block), await read(patrol), Number(asOfMs),
        options.history === undefined ? undefined : await read(options.history),
        options.reference === undefined ? undefined : await read(options.reference), options.view)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.status === 'screened' && (!result.comparison || result.comparison.status === 'compared') ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Herd screening unavailable. Check the block revision, capture evidence, reference, time and destination.') }
      catch { /* Keep a failure status when diagnostics cannot be written. */ }
    }
  },
})
