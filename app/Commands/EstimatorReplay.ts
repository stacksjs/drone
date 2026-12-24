import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseNumberOption } from '@stacksjs/cli/parse'
import { readBoundedTextFile } from '@stacksjs/storage/bounded-text-file'
import { createEstimatorReplay } from '../../resources/functions/drone/estimation/replay'
import { maxSensorDatasetBytes } from '../../resources/functions/drone/sensors/replay'

export default defineCommand({
  name: 'estimator:replay <dataset>',
  description: 'Replay owned tilt, local-position and pressure-height estimates with health',
  options: { '--at-ms <ms>': { description: 'Nonnegative virtual replay time in ms', default: '1000' } },
  async handle(options, dataset) {
    try {
      const text = await readBoundedTextFile(dataset, { maxBytes: maxSensorDatasetBytes })
      const input = JSON.parse(text)
      const replay = createEstimatorReplay(input)
      const atMs = parseNumberOption(options.atMs, { name: 'at-ms', min: 0 })
      // eslint-disable-next-line
      await printAsync(JSON.stringify(replay.advanceTo(atMs), (key, value) => typeof value === 'bigint' ? value.toString() : value, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
