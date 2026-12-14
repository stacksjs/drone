import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { runFarmBench } from '../../resources/functions/drone/agriculture/bench'

export default defineCommand({
  name: 'farming:bench <examples> <directory>',
  description: 'Run the offline synthetic companion checks and retain a private installation receipt',
  async handle(_options, examples, directory) {
    try { await printAsync(JSON.stringify(await runFarmBench(examples, directory))) }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Farm bench failed. Check the original examples, software version and unused destination.') }
      catch { /* Keep the failure status even if diagnostics cannot be delivered. */ }
    }
  },
})
