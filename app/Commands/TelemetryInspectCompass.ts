import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { inspectPx4Compass } from '../../resources/functions/drone/drivers/px4-compass'
import { px4CsvLimit } from '../../resources/functions/drone/drivers/px4-csv'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'telemetry:inspect-compass <file> <sku>',
  description: 'Compare one offline PX4 sensor_mag CSV with the 6C GPS1 reference for Holybro 12040 or 12093',
  async handle(_options, file, sku) {
    try {
      const report = inspectPx4Compass(await readMissionFile(file, { preserveBom: true, maxBytes: px4CsvLimit }), sku)
      await printAsync(JSON.stringify(report))
      if (report.concerns.length) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cannot inspect PX4 sensor_mag CSV or M10 reference')
    }
  },
})
