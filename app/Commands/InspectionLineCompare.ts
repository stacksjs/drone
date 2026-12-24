import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { comparePowerLineVisits, parsePowerLineRecording } from '../../resources/functions/drone/inspection/power-line-evidence'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'inspection:line-compare <before> <after>',
  description: 'Check whether two power-line visits photographed each station closely enough to compare',
  // eslint-disable-next-line
  async handle(options, before, after) {
    try { await printAsync(JSON.stringify(comparePowerLineVisits(parsePowerLineRecording(await readMissionFile(before)), parsePowerLineRecording(await readMissionFile(after))), null, 2)) }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
