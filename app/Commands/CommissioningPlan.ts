import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { readCommissioningPlan } from '../../resources/functions/drone/diagnostics/commissioning-files'

export default defineCommand({
  name: 'commissioning:plan <file>',
  description: 'Check a commissioning plan and print the digest that fixes its limits before testing',
  async handle(_options, file) {
    try { await printAsync(JSON.stringify(await readCommissioningPlan(file), null, 2)) }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
