import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseEnumOption, parseIntOption } from '@stacksjs/cli/parse'
import { navigationScenarios, simulateNavigation } from '../../resources/functions/drone/navigation/simulation'
export default defineCommand({
  name: 'navigation:simulate',
  description: 'Exercise range-backed avoidance, terrain clearance, RTL and selected-site landing on the owned physics stack',
  options: {
    '--scenario <name>': { description: navigationScenarios.join(', '), default: 'avoid-land' },
    '--seconds <n>': { description: 'Maximum virtual duration, 8..120 seconds', default: '70' },
  },
  async handle(options) {
    try {
      const scenario = parseEnumOption(options.scenario, navigationScenarios, { name: 'scenario' })
      // Detailed sensor-derived decisions remain available through the function interface.
      const { trace, navTrace, path, ...result } = simulateNavigation({ scenario, seconds: parseIntOption(options.seconds, { name: 'seconds', min: 8, max: 120 }) })
      // eslint-disable-next-line
      await printAsync(JSON.stringify({ ...result, recordedMissionRows: trace.rows.length, recordedNavigationRows: navTrace.length, evaluatedPathRows: path.length }, (key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = ['avoid-land', 'replan'].includes(scenario) ? 'completed' : 'blocked'
      if (result.mission.state !== expected) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
