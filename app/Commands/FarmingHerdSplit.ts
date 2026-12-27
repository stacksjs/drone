import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { herdByteLimit } from '../../resources/functions/drone/agriculture/herd'
import { reviewHerdOriginals, reviewHerdSplit, scoreHerdBoxes } from '../../resources/functions/drone/agriculture/herd-boxes'
import { assessHerdTrial } from '../../resources/functions/drone/agriculture/herd-trial'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:herd-split <inventory>',
  description: 'Check independent cattle photo groups, bind test predictions and optionally score sealed returns',
  options: {
    '--evidence <directory>': 'V2 or V3 protocol.txt and original JPEG files named by digest',
    '--pixels-sha256 <digest>': 'V2 or V3 pixel digest retained before inference',
    '--inventory-sha256 <digest>': 'Previously retained inventory digest',
    '--predictions <csv>': 'Complete predictions for the test photos only',
    '--predictions-sha256 <digest>': 'Prediction digest retained before opening labels',
    '--labels <csv>': 'Independent test labels for final scoring',
  },
  async handle(options, inventory) {
    try {
      const read = (path: string) => readMissionFile(path, { maxBytes: herdByteLimit, preserveBom: true })
      const predictions = optionalStringOption(options.predictions, 'Invalid --predictions')
      const inventorySha256 = optionalStringOption(options.inventorySha256, 'Invalid --inventory-sha256')
      const labels = optionalStringOption(options.labels, 'Invalid --labels')
      const predictionsSha256 = optionalStringOption(options.predictionsSha256, 'Invalid --predictions-sha256')
      const evidence = optionalStringOption(options.evidence, 'Invalid --evidence')
      const pixelsSha256 = optionalStringOption(options.pixelsSha256, 'Invalid --pixels-sha256')
      if ((labels === undefined) !== (predictionsSha256 === undefined)) throw new TypeError()
      if ((evidence !== undefined && predictions !== undefined) !== (pixelsSha256 !== undefined)) throw new TypeError()
      const csvInventory = await read(inventory)
      const { report, bindPredictions, criteria } = evidence === undefined
        ? reviewHerdSplit(csvInventory)
        : await reviewHerdOriginals(csvInventory, evidence)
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
      if ('pixelsSha256' in report && report.pixelsSha256 !== pixelsSha256) throw new TypeError()
      const csv = await read(predictions)
      const receipt = bindPredictions(inventorySha256, csv, pixelsSha256)
      if (labels === undefined) {
        await printAsync(JSON.stringify(receipt))
        return
      }
      if (receipt.predictionsSha256 !== predictionsSha256) throw new TypeError()
      const comparison = scoreHerdBoxes(await read(labels), csv)
      const trial = criteria ? assessHerdTrial(criteria, comparison) : undefined
      await printAsync(JSON.stringify({ ...receipt, comparison, trial }))
      if (trial && !trial.withinLimits) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cattle split unavailable. Check inventory, original photos, protocol, paired options, retained digests and test frames.')
    }
  },
})
