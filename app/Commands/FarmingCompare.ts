import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { reviewFenceWalk } from '../../resources/functions/drone/agriculture/fence-walk'
import { compareScouting, pestChecksLimit, scoutingByteLimit } from '../../resources/functions/drone/agriculture/scouting'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:compare <survey> <checks>',
  description: 'Compare scouting samples with independent ground checks offline',
  options: {
    '--draw-plan <file>': 'Verify the original worksheet receipt and score its fixed draw separately',
    '--fence-manifest-sha256 <digest>': 'Compare measured gaps against the original fence inspection directory',
  },
  async handle(options, survey, checks) {
    try {
      const drawPlanPath = optionalStringOption(options.drawPlan, 'Invalid --draw-plan')
      const fenceManifestSha256 = optionalStringOption(options.fenceManifestSha256, 'Invalid --fence-manifest-sha256')
      const plan = drawPlanPath === undefined ? undefined : await readMissionFile(drawPlanPath, { maxBytes: 1024, preserveBom: true })
      if (fenceManifestSha256 !== undefined) {
        const report = await reviewFenceWalk(survey, checks, fenceManifestSha256, plan)
        await printAsync(JSON.stringify(report))
        const spans = report.wholeSpans
        process.exitCode = spans.bothGroupsChecked && !spans.unchecked && !spans.unknownCoverage
          && (!report.draw || report.draw.totals.bothGroupsChecked)
          && !report.unknownImageM && !report.gapReview.grower?.followUp.length ? 0 : 2
        return
      }
      const limits = { maxBytes: scoutingByteLimit, preserveBom: true }
      const result = compareScouting(await readMissionFile(survey, limits), await readMissionFile(checks, { ...limits, maxBytes: pestChecksLimit }), plan)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.bothGroupsChecked && (!result.draw || (result.draw.totals.bothGroupsChecked && !result.draw.totals.unchecked)) ? 0 : 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Scouting comparison unavailable. Check file format, draw receipt, survey digest and sample IDs.')
    }
  },
})
