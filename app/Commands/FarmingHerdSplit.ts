import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { herdByteLimit } from '../../resources/functions/drone/agriculture/herd'
import { reviewHerdSplit, scoreHerdBoxes } from '../../resources/functions/drone/agriculture/herd-boxes'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:herd-split <inventory>',
  description: 'Check independent cattle photo groups, bind test predictions and optionally score sealed returns',
  options: {
    '--inventory-sha256 <digest>': 'Previously retained inventory digest',
    '--predictions <csv>': 'Complete predictions for the test photos only',
    '--predictions-sha256 <digest>': 'Prediction digest retained before opening labels',
    '--labels <csv>': 'Independent test labels for final scoring',
  },
  async handle(options, inventory) {
    try {
      const read = (path: string) => readMissionFile(path, { maxBytes: herdByteLimit, preserveBom: true })
      const { predictions, inventorySha256, labels, predictionsSha256 } = options
      if ((labels === undefined) !== (predictionsSha256 === undefined)) throw new TypeError()
      const { report, bindPredictions } = reviewHerdSplit(await read(inventory))
      if (predictions === undefined) {
        if (labels !== undefined || inventorySha256 !== undefined) throw new TypeError()
        await printAsync(JSON.stringify(report))
        if (report.concerns.length) process.exitCode = 2
        return
      }
      if (inventorySha256 !== report.inventorySha256) throw new TypeError()
      if (report.concerns.length) {
        await printAsync(JSON.stringify(report))
        process.exitCode = 2
        return
      }
      const csv = await read(predictions)
      const receipt = bindPredictions(inventorySha256, csv)
      if (labels === undefined) {
        await printAsync(JSON.stringify(receipt))
        return
      }
      if (receipt.predictionsSha256 !== predictionsSha256) throw new TypeError()
      const comparison = scoreHerdBoxes(await read(labels), csv)
      await printAsync(JSON.stringify({ ...receipt, comparison }))
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Cattle split unavailable. Check inventory, paired options, retained digests and test frames.') }
      catch { /* Keep the failure status when the diagnostic stream closes. */ }
    }
  },
})
