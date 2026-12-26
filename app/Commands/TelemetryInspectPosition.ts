import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { inspectPx4Position, positionCsvLimit } from '../../resources/functions/drone/drivers/px4-position'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, parseStrictNonNegativeInt } from '../../resources/functions/drone/shared/cli-options'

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
      const parsedMaxLagUs = parseStrictNonNegativeInt(maxLagUs, 'Invalid lag limit')
      const csv = await readMissionFile(file, { maxBytes: positionCsvLimit, preserveBom: true })
      const gps = optionalStringOption(options.gps, 'Invalid GPS CSV path')
      const gpsLimitUs = optionalStringOption(options.gpsLimitUs, 'Invalid GPS limit')
      const gpsPublicationLimitUs = optionalStringOption(options.gpsPublicationLimitUs, 'Invalid GPS publication limit')
      if ((gps === undefined) !== (gpsLimitUs === undefined) || (gpsPublicationLimitUs !== undefined && gps === undefined)) throw new TypeError()
      const parsedGpsLimitUs = gpsLimitUs === undefined ? undefined : parseStrictNonNegativeInt(gpsLimitUs, 'Invalid GPS limit')
      const parsedGpsPubLimitUs = gpsPublicationLimitUs === undefined ? undefined : parseStrictNonNegativeInt(gpsPublicationLimitUs, 'Invalid GPS publication limit')
      const report = inspectPx4Position(csv, parsedMaxLagUs, gps === undefined ? undefined : {
        csv: await readMissionFile(gps, { maxBytes: positionCsvLimit, preserveBom: true }), limitUs: parsedGpsLimitUs!,
        ...(parsedGpsPubLimitUs !== undefined && { publicationLimitUs: parsedGpsPubLimitUs }),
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
