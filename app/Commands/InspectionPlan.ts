import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { assertInspectionFlyable, createInspectionPlan } from '../../resources/functions/drone/inspection/planner'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'inspection:plan <config>',
  description: 'Validate an asset-relative bridge-face route and explicit clearance, camera and endurance assumptions',
  // eslint-disable-next-line
  async handle(options, path) {
    try {
      let input: unknown
      try { input = JSON.parse(await readMissionFile(path)) }
      catch { throw new TypeError('Invalid inspection configuration JSON or file') }
      const plan = createInspectionPlan(input)
      assertInspectionFlyable(plan)
      await printAsync(JSON.stringify(plan, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
