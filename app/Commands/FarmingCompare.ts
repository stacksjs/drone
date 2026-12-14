import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { compareScouting, pestChecksLimit, scoutingByteLimit } from '../../resources/functions/drone/agriculture/scouting'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:compare <survey> <checks>',
  description: 'Compare scouting samples with independent ground checks offline',
  async handle(_options, survey, checks) {
    try {
      const limits = { maxBytes: scoutingByteLimit, preserveBom: true }
      const result = compareScouting(await readMissionFile(survey, limits), await readMissionFile(checks, { ...limits, maxBytes: pestChecksLimit }))
      await printAsync(JSON.stringify(result))
      process.exitCode = result.bothGroupsChecked ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Scouting comparison unavailable. Check file format, survey digest and sample IDs.') }
      catch { /* Keep the failure status if the diagnostic stream closes. */ }
    }
  },
})
