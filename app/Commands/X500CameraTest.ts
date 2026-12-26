import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'
import { formatX500CameraTestReport, runX500CameraTest } from '../../resources/functions/drone/x500/camera-test'

export default defineCommand({
  name: 'x500:camera-test',
  description: 'Verify Pi AI Camera (IMX500) OS packages, model SHA-256, sensor detection, replay capture and optional live still',
  options: {
    '--live': 'Explicitly capture one live 640x480 IMX500 still on Raspberry Pi 5 (requires --output)',
    '--output <directory>': 'New destination directory for --live still capture',
    '--json': 'Emit structured JSON output',
  },
  async handle(options) {
    try {
      if ((options.live !== undefined && typeof options.live !== 'boolean') || (options.json !== undefined && typeof options.json !== 'boolean')) {
        throw new TypeError('Boolean flags cannot be repeated with values')
      }
      const output = optionalStringOption(options.output, 'Invalid --output directory')
      const report = await runX500CameraTest({ live: Boolean(options.live), output })
      if (options.json) await printAsync(JSON.stringify(report, null, 2))
      else await printAsync(formatX500CameraTestReport(report))
      if (report.overall === 'fail') process.exitCode = 1
      else if (report.overall === 'review') process.exitCode = 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})
