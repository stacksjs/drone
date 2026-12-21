import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { reviewFenceWalk } from '../../resources/functions/drone/agriculture/fence-walk'
import { compareScouting, pestChecksLimit, scoutingByteLimit } from '../../resources/functions/drone/agriculture/scouting'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:compare <survey> <checks>',
  description: 'Compare scouting samples with independent ground checks offline',
  options: { '--fence-manifest-sha256 <digest>': 'Compare measured gaps against the original fence inspection directory' },
  async handle(options, survey, checks) {
    try {
      if (options.fenceManifestSha256 !== undefined) {
        const report = await reviewFenceWalk(survey, checks, options.fenceManifestSha256)
        await printAsync(JSON.stringify(report))
        const spans = report.wholeSpans
        process.exitCode = spans.bothGroupsChecked && !spans.unchecked && !spans.unknownCoverage
          && !report.unknownImageM && !report.gapReview.grower?.followUp.length ? 0 : 2
        return
      }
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
