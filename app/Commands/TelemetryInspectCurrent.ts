import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '@stacksjs/cli/output'
import { px4CsvLimit, uint } from '../../resources/functions/drone/drivers/px4-csv'
import { inspectPx4Current } from '../../resources/functions/drone/drivers/px4-current'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'telemetry:inspect-current <file> <gapLimitUs>',
  description: 'Review a PX4 battery_status CSV against supplied PM02 V3 lead ratings offline',
  async handle(_options, file, gapLimitUs) {
    try {
      const limit = uint(String(gapLimitUs))
      const report = inspectPx4Current(await readMissionFile(file, { preserveBom: true, maxBytes: px4CsvLimit }), limit)
      await printAsync(JSON.stringify(report))
      if (report.concerns.length) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsync('Cannot inspect PX4 battery_status CSV')
    }
  },
})
