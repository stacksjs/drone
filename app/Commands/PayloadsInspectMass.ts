import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { inspectInstalledMass, massSheetLimit } from '../../resources/functions/drone/payloads/installed-mass'

export default defineCommand({
  name: 'payloads:inspect-mass <file>',
  description: 'Compare the weighed companion assembly with the aircraft mass increase offline',
  async handle(_options, file) {
    try {
      const report = inspectInstalledMass(await readMissionFile(file, { preserveBom: true, maxBytes: massSheetLimit }))
      await printAsync(JSON.stringify(report))
      if (report.concerns.length) process.exitCode = 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Cannot inspect installed mass worksheet')
    }
  },
})
