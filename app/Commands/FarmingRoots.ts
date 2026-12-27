import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { rootWalk } from '../../resources/functions/drone/agriculture/root-export'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'farming:roots <plan> <directory>',
  description: 'Issue blind soil walks or map root-zone depletion against a grower threshold',
  options: { '--checks <path>': 'Private folder of readings named by depth in mm', '--as-of <ms>': 'Review time in UTC milliseconds' },
  async handle(options, plan, directory) {
    try {
      const checks = optionalStringOption(options.checks, 'Invalid --checks')
      const asOf = optionalStringOption(options.asOf, 'Invalid --as-of')
      const report = await rootWalk(plan, directory, checks, asOf)
      await printAsync(JSON.stringify(report))
      process.exitCode = report.status === 'partial' ? 2 : 0
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Soil review unavailable. Check the plan, depth files, UTC review time and new destination.')
    }
  },
})
