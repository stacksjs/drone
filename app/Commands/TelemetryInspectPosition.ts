import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '@stacksjs/cli/output'
import { inspectPx4Position, positionCsvLimit } from '../../resources/functions/drone/drivers/px4-position'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'telemetry:inspect-position <file> <maxLagUs>',
  description: 'Inspect sample and publication times in one offline PX4 vehicle_local_position CSV',
  async handle(_options, file, maxLagUs) {
    try {
      if (!/^(0|[1-9]\d{0,15})$/.test(maxLagUs)) throw new TypeError('Invalid lag limit')
      const csv = await readMissionFile(file, { maxBytes: positionCsvLimit, preserveBom: true })
      const report = inspectPx4Position(csv, Number(maxLagUs))
      await printAsync(JSON.stringify(report))
      if (report.concerns.length) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsync('Cannot inspect PX4 vehicle_local_position CSV or lag limit')
    }
  },
})
