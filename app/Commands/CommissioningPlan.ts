import { defineCommand } from '@stacksjs/cli'
import { print, printError } from '@stacksjs/cli/output'
import { readCommissioningPlan } from '../../resources/functions/drone/diagnostics/commissioning-files'

export default defineCommand({
  name: 'commissioning:plan <file>',
  description: 'Check a commissioning plan and print the digest that fixes its limits before testing',
  async handle(_options, file) {
    try { print(JSON.stringify(await readCommissioningPlan(file), null, 2)) }
    catch (error) { printError(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
