import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { writePixelTrace } from '../../resources/functions/drone/mapping/trace'

export default defineCommand({
  name: 'mapping:trace <maps> <manifestSha256> <visit> <column> <row> <directory>',
  description: 'Verify a registered survey and highlight a map pixel on its original photograph',
  async handle(_options, maps, manifestSha256, visit, column, row, directory) {
    try {
      if (![column, row].every(value => /^(0|[1-9][0-9]{0,5})$/.test(value))) throw new TypeError('Invalid pixel')
      const result = await writePixelTrace(maps, manifestSha256, visit, Number(column), Number(row), directory)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.receipt.unknownPixels || result.receipt.reusedPixelCells || result.receipt.unsupportedLossCells ? 2 : 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Trace failed. Check the receipt, survey, visit, zero-based column and row, and new output directory.') }
      catch { /* Preserve failure status. */ }
    }
  },
})
