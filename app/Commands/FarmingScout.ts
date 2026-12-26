import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { ScoutStage } from '../../resources/functions/drone/agriculture/scout-diagnostics'
import { scoutDiagnostic } from '../../resources/functions/drone/agriculture/scout-diagnostics'
import { pestLimit } from '../../resources/functions/drone/agriculture/pests'
import { scoutRegisteredMaps } from '../../resources/functions/drone/agriculture/pests-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, parseStrictNonNegativeInt } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:scout <maps> <manifestSha256> <asOfMs> <directory>',
  description: 'Verify the original map receipt and replay photographs before preparing canopy inspections',
  options: { '--review <path>': 'Optional scout decisions referencing local alert IDs' },
  async handle(options, maps, manifestSha256, asOfMs, directory) {
    let stage: ScoutStage = 'assessment-time'
    try {
      const parsedAsOfMs = parseStrictNonNegativeInt(asOfMs, 'Invalid assessment time')
      stage = 'review-input'
      const reviewPath = optionalStringOption(options.review, 'Invalid review path')
      const review = reviewPath === undefined ? undefined : await readMissionFile(reviewPath, { maxBytes: pestLimit, preserveBom: true })
      const result = await scoutRegisteredMaps(maps, manifestSha256, parsedAsOfMs, directory, review, (step) => { stage = step })
      stage = 'receipt-output'
      await printAsync(JSON.stringify(result))
      process.exitCode = result.status === 'screened' && !result.registration.unknownPixels && !result.registration.reusedPixelCells && !result.registration.unsupportedLossCells ? 0 : 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(scoutDiagnostic(stage, error))
    }
  },
})
