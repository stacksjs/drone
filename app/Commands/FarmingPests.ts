import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { pestLimit } from '../../resources/functions/drone/agriculture/pests'
import { writePestReview } from '../../resources/functions/drone/agriculture/pests-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:pests <route> <history> <asOfMs> <directory>',
  description: 'Track canopy loss on registered RGB surveys and prepare ground inspections',
  options: { '--review <path>': 'Optional scout decisions referencing local alert IDs' },
  async handle(options, route, history, asOfMs, directory) {
    try {
      if (!/^(0|[1-9][0-9]{0,15})$/.test(asOfMs)) throw new TypeError('Invalid assessment time')
      const read = (path: string) => readMissionFile(path, { maxBytes: pestLimit, preserveBom: true })
      const result = await writePestReview(directory, await read(route), await read(history), Number(asOfMs),
        options.review === undefined ? undefined : await read(options.review))
      await printAsync(JSON.stringify(result))
      process.exitCode = result.status === 'screened' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Pest scouting unavailable. Check the route, image evidence, dates, review and destination.') }
      catch { /* Preserve failure when diagnostics cannot be written. */ }
    }
  },
})
