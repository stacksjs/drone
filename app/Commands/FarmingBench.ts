import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { runFarmBench } from '../../resources/functions/drone/agriculture/bench'

export default defineCommand({
  name: 'farming:bench <examples> <directory>',
  description: 'Run the offline synthetic companion checks and retain a private installation receipt',
  options: { '--pi-health': 'Record Pi 5 boot power details and three checks of firmware warnings, voltage and temperature' },
  async handle(options, examples, directory) {
    try {
      const receipt = await runFarmBench(examples, directory, options.piHealth)
      await printAsync(JSON.stringify(receipt))
      if (receipt.piHealth?.reviewRequired) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync(options.piHealth ? 'Pi bench failed. Check Pi 5 identity, boot power properties, vcgencmd access, examples and unused destination.' : 'Farm bench failed. Check the original examples, software version and unused destination.') }
      catch { /* Keep the failure status even if diagnostics cannot be delivered. */ }
    }
  },
})
