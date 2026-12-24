import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseNumberOption } from '@stacksjs/cli/parse'
import { readBoundedTextFile } from '@stacksjs/storage/bounded-text-file'
import { createSensorReplay, maxSensorDatasetBytes } from '../../resources/functions/drone/sensors/replay'

export default defineCommand({
  name: 'sensors:replay <dataset>',
  description: 'Replay a bounded sensor dataset through calibration, clock and health checks',
  options: { '--at-ms <ms>': { description: 'Nonnegative virtual replay time in ms', default: '1000' } },
  async handle(options, dataset) {
    try {
      const text = await readBoundedTextFile(dataset, { maxBytes: maxSensorDatasetBytes })
      const replay = createSensorReplay(JSON.parse(text))
      const atMs = parseNumberOption(options.atMs, { name: 'at-ms', min: 0 })
      // eslint-disable-next-line
      await printAsync(JSON.stringify(replay.advanceTo(atMs), (key, value) => typeof value === 'bigint' ? value.toString() : value, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
