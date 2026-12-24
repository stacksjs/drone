import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { inspectPilotSource } from '../../resources/functions/drone/drivers/px4-pilot-source'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'telemetry:inspect-px4 <file>',
  description: 'Review pilot input, loss settings and receive-only USB compatibility in a saved X500 v2 PX4 export',
  options: {
    '--pm02': 'Also compare the PM02 V3 and 4S 5000 mAh battery reference',
  },
  async handle(options, file) {
    try {
      const report = inspectPilotSource(await readMissionFile(file, { preserveBom: true, maxBytes: 1024 * 1024 }), options.pm02)
      await printAsync(JSON.stringify(report))
      if (report.concerns.length) process.exitCode = 2
    }
    catch (error) {
      await printErrorAsyncSafe(error instanceof Error ? error.message : 'Cannot read PX4 export')
      process.exitCode = 1
    }
  },
})
