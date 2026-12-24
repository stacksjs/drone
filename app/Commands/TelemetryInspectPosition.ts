import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { inspectPx4Position, positionCsvLimit } from '../../resources/functions/drone/drivers/px4-position'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'telemetry:inspect-position <file> <maxLagUs>',
  description: 'Inspect sample and publication times in one offline PX4 vehicle_local_position CSV',
  options: {
    '--gps <path>': 'Optional vehicle_gps_position CSV from the same controller log',
    '--gps-limit-us <value>': 'Maximum difference from the preceding GPS sample to each local update',
    '--gps-publication-limit-us <value>': 'Maximum difference from the same GPS sample to local position publication',
  },
  async handle(options, file, maxLagUs) {
    try {
      if (!/^(0|[1-9]\d{0,15})$/.test(maxLagUs)) throw new TypeError('Invalid lag limit')
      const csv = await readMissionFile(file, { maxBytes: positionCsvLimit, preserveBom: true })
      const { gps, gpsLimitUs, gpsPublicationLimitUs } = options
      if ((gps === undefined) !== (gpsLimitUs === undefined)
        || (gpsPublicationLimitUs !== undefined && (gps === undefined || !/^(0|[1-9]\d{0,15})$/.test(gpsPublicationLimitUs)))
        || (gpsLimitUs !== undefined && !/^(0|[1-9]\d{0,15})$/.test(gpsLimitUs))) throw new TypeError()
      const report = inspectPx4Position(csv, Number(maxLagUs), gps === undefined ? undefined : {
        csv: await readMissionFile(gps, { maxBytes: positionCsvLimit, preserveBom: true }), limitUs: Number(gpsLimitUs),
        ...(gpsPublicationLimitUs !== undefined && { publicationLimitUs: Number(gpsPublicationLimitUs) }),
      })
      await printAsync(JSON.stringify(report))
      if (report.concerns.length || report.gps?.needsReview) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cannot inspect PX4 position or GPS timing. Check the CSV files and limits.')
    }
  },
})
