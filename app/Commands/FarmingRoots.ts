import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { rootWalk } from '../../resources/functions/drone/agriculture/root-export'

export default defineCommand({
  name: 'farming:roots <plan> <directory>',
  description: 'Issue blind soil walks or map root-zone depletion against a grower threshold',
  options: { '--checks <path>': 'Private folder of readings named by depth in mm', '--as-of <ms>': 'Review time in UTC milliseconds' },
  async handle(options, plan, directory) {
    try {
      const report = await rootWalk(plan, directory, options.checks, options.asOf)
      await printAsync(JSON.stringify(report))
      process.exitCode = report.status === 'partial' ? 2 : 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Soil review unavailable. Check the plan, depth files, UTC review time and new destination.') }
      catch { /* Preserve failure status. */ }
    }
  },
})
