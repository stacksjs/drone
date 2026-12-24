import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseJsonText } from '@stacksjs/router/json'
import { planPublicSafetyMission } from '../../resources/functions/drone/public-safety/planner'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'public-safety:plan <config>',
  description: 'Validate a bounded incident sector, operating boundary, privacy declarations and owned mission budget',
  // eslint-disable-next-line no-unused-vars
  async handle(options, path) {
    try {
      let config: unknown
      try { config = parseJsonText(await readMissionFile(path, { maxBytes: 256 * 1024 }), { rejectDuplicateKeys: true }) }
      catch { throw new TypeError('Invalid public-safety configuration JSON or file') }
      const plan = planPublicSafetyMission(config)
      await printAsync(JSON.stringify(plan, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
