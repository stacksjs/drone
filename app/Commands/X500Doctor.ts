import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { formatX500DoctorReport, runX500Doctor } from '../../resources/functions/drone/x500/doctor'

export default defineCommand({
  name: 'x500:doctor',
  description: 'Check Raspberry Pi 5 power, thermals, IMX500 camera, .env and Pixhawk USB readiness (read-only)',
  options: {
    '--json': 'Emit structured JSON output',
  },
  async handle(options) {
    try {
      const report = runX500Doctor()
      if (options.json) await printAsync(JSON.stringify(report, null, 2))
      else await printAsync(formatX500DoctorReport(report))
      if (report.overall === 'action-required') process.exitCode = 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})
