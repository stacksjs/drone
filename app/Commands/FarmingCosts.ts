import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { compareFarmCosts, farmCostsByteLimit } from '../../resources/functions/drone/agriculture/costs'
import { airframeByteLimit } from '../../resources/functions/drone/agriculture/airframe-costs'
import { crewByteLimit } from '../../resources/functions/drone/agriculture/crew-time'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:costs <ledger>',
  description: 'Compare seasonal cost per accepted hectare or kilometre of fence',
  options: {
    '--airframes <file>': 'Compare installed X500 and S500 quotes including assembly and repeat work',
    '--crew <file>': 'Reconcile a private activity log with every attempt and compare labour budgets',
  },
  async handle(options, ledger) {
    try {
      const crew = options.crew === undefined ? undefined : await readMissionFile(options.crew, { maxBytes: crewByteLimit, preserveBom: true })
      const quotes = options.airframes === undefined ? undefined : await readMissionFile(options.airframes, { maxBytes: airframeByteLimit, preserveBom: true })
      const report = compareFarmCosts(await readMissionFile(ledger, { maxBytes: farmCostsByteLimit, preserveBom: true }), crew, quotes)
      await printAsync(JSON.stringify(report))
      process.exitCode = report.status === 'complete' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Farm cost comparison unavailable. Check the ledger, amounts, work coverage and any time log or airframe quotes.') }
      catch { /* Keep failure status when the error stream closes. */ }
    }
  },
})
