import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { readBoundedBytes } from '@stacksjs/storage/bounded-text-file'
import { inspectSensorCapture } from '../../resources/functions/drone/sensors/capture'

export default defineCommand({
  name: 'sensors:inspect <capture>',
  description: 'Inspect a receive-only mixed DR/DS UART capture without granting sensor authority',
  // eslint-disable-next-line
  async handle(options, capture) {
    try {
      const bytes = await readBoundedBytes(capture, { maxBytes: 1048576 })
      // eslint-disable-next-line
      await printAsync(JSON.stringify(inspectSensorCapture(bytes), (key, value) => typeof value === 'bigint' ? value.toString() : value, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
