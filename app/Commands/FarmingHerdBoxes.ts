import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { herdByteLimit } from '../../resources/functions/drone/agriculture/herd'
import { scoreHerdBoxes } from '../../resources/functions/drone/agriculture/herd-boxes'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:herd-boxes <labels> <predictions>',
  description: 'Compare frozen cattle suggestions with independently labelled photo boxes',
  async handle(_options, labels, predictions) {
    try {
      const read = (path: string) => readMissionFile(path, { maxBytes: herdByteLimit, preserveBom: true })
      await printAsync(JSON.stringify(scoreHerdBoxes(await read(labels), await read(predictions))))
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Cattle comparison unavailable. Check both complete frame lists, method, dimensions and boxes.') }
      catch { /* Preserve the failure status if stderr closes. */ }
    }
  },
})
