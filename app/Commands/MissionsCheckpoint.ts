import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import { checkpointOwnedMission, parseOwnedMissionTrace, replayOwnedMission } from '../../resources/functions/drone/missions/recording'
import { readMissionFile, writeMissionTrace } from '../../resources/functions/drone/missions/files'
import { requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'missions:checkpoint <path>',
  description: 'Save an exact active decision prefix from a verified owned mission recording',
  options: {
    '--at-ms <n>': 'Required exact recorded observation epoch',
    '--output <directory>': 'Required new private checkpoint directory',
  },
  async handle(options, path) {
    try {
      const output = requireStringOption(options.output, 'Checkpoint requires --at-ms and --output')
      if (options.atMs === undefined) throw new TypeError('Checkpoint requires --at-ms and --output')
      const atMs = parseIntOption(options.atMs, { name: 'at-ms', min: 0, max: 10000000 })
      const source = await readMissionFile(path, { maxBytes: 16 * 1024 * 1024 })
      const trace = checkpointOwnedMission(parseOwnedMissionTrace(source), atMs)
      const tracePath = await writeMissionTrace(output, trace, { command: 'missions:checkpoint', options: { atMs }, files: { trace: source } })
      await printAsync(JSON.stringify({ ...replayOwnedMission(trace).snapshot(), rows: trace.rows.length, tracePath }, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
