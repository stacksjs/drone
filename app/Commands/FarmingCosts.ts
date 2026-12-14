import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { compareFarmCosts, farmCostsByteLimit } from '../../resources/functions/drone/agriculture/costs'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:costs <ledger>',
  description: 'Compare seasonal cost per accepted hectare or kilometre of fence',
  async handle(_options, ledger) {
    try {
      const report = compareFarmCosts(await readMissionFile(ledger, { maxBytes: farmCostsByteLimit, preserveBom: true }))
      await printAsync(JSON.stringify(report))
      process.exitCode = report.status === 'complete' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Farm cost comparison unavailable. Check the ledger, amounts and work coverage.') }
      catch { /* Keep failure status when the error stream closes. */ }
    }
  },
})
