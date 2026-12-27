import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { AuthorityScenario } from '../../resources/functions/drone/authority/harness'
import { authorityScenarios } from '../../resources/functions/drone/authority/harness'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { requireStringOption } from '../../resources/functions/drone/shared/cli-options'
export default defineCommand({
  name: 'authority:simulate',
  description: 'Exercise versioned authority, fault revocation and an independent modeled output watchdog',
  options: {
    '--scenario <name>': { description: authorityScenarios.join(', '), default: 'nominal' },
    '--seconds <n>': { description: 'Integer virtual duration, 4..60 seconds', default: '8' },
  },
  async handle(options) {
    try {
      const scenario = requireStringOption(options.scenario ?? 'nominal', 'Unknown authority scenario or invalid duration (4..60 s)')
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 4, max: 60 })
      if (!authorityScenarios.includes(scenario as AuthorityScenario)) throw new RangeError('Unknown authority scenario or invalid duration (4..60 s)')
      const result = simulateMultirotor({ authorityScenario: scenario as AuthorityScenario, seconds })
      // eslint-disable-next-line
      await printAsync(JSON.stringify(result, (key, value) => typeof value === 'bigint' ? String(value) : value, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
