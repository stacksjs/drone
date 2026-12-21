import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import type { ScoutStage } from '../../resources/functions/drone/agriculture/scout-diagnostics'
import { scoutDiagnostic } from '../../resources/functions/drone/agriculture/scout-diagnostics'
import { pestLimit } from '../../resources/functions/drone/agriculture/pests'
import { scoutRegisteredMaps } from '../../resources/functions/drone/agriculture/pests-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:scout <maps> <manifestSha256> <asOfMs> <directory>',
  description: 'Verify the original map receipt and replay photographs before preparing canopy inspections',
  options: { '--review <path>': 'Optional scout decisions referencing local alert IDs' },
  async handle(options, maps, manifestSha256, asOfMs, directory) {
    let stage: ScoutStage = 'assessment-time'
    try {
      if (!/^(0|[1-9][0-9]{0,15})$/.test(asOfMs)) throw new TypeError('Invalid assessment time')
      stage = 'review-input'
      const review = options.review === undefined ? undefined : await readMissionFile(options.review, { maxBytes: pestLimit, preserveBom: true })
      const result = await scoutRegisteredMaps(maps, manifestSha256, Number(asOfMs), directory, review, (step) => { stage = step })
      stage = 'receipt-output'
      await printAsync(JSON.stringify(result))
      process.exitCode = result.status === 'screened' && !result.registration.unknownPixels && !result.registration.reusedPixelCells && !result.registration.unsupportedLossCells ? 0 : 2
    }
    catch (error) {
      process.exitCode = 1
      try { await printErrorAsync(scoutDiagnostic(stage, error)) }
      catch { /* Preserve failure status. */ }
    }
  },
})
