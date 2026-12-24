import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { imuCsvLimit, inspectPx4Imu } from '../../resources/functions/drone/drivers/px4-imu'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'telemetry:inspect-imu <file>',
  description: 'Compare a PX4 sensors_status_imu CSV with the full-size 6C ICM42688P and BMI088 profile offline',
  async handle(_options, file) {
    try {
      const report = inspectPx4Imu(await readMissionFile(file, { preserveBom: true, maxBytes: imuCsvLimit }))
      await printAsync(JSON.stringify(report))
      if (report.concerns.length) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cannot inspect PX4 sensors_status_imu CSV')
    }
  },
})
