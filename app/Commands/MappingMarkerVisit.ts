import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { reviewMarkerVisit } from '../../resources/functions/drone/mapping/marker-visit'

export default defineCommand({
  name: 'mapping:marker-visit <plan> <sha256> <output>',
  description: 'Replay corrected full stills and compare Field 6 candidates with the expected IDs for each photo',
  options: { '--annotations <file>': 'Compare corrected photo centres with independently recorded Field 6 labels' },
  async handle(options, plan, sha256, output) {
    try {
      const result = await reviewMarkerVisit(plan, sha256, output, options.annotations)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.discrepancies ? 2 : 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Marker visit unavailable. Check the plan digest, original captures, correction records, annotations and new output directory.') }
      catch { /* Preserve failure status on a closed stream. */ }
    }
  },
})
