import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseOptionalIntOption } from '@stacksjs/cli/parse'
import { parseOwnedMissionTrace, replayOwnedMissionAt } from '../../resources/functions/drone/missions/recording'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
export default defineCommand({
  name: 'missions:replay <path>',
  description: 'Recompute recorded mission decisions with no vehicle connection',
  options: { '--at-ms <n>': 'Absolute fixture time; defaults to the last recorded epoch' },
  async handle(options, path) {
    try {
      const source = parseOwnedMissionTrace(await readMissionFile(path, { maxBytes: 16 * 1024 * 1024 }))
      const engine = replayOwnedMissionAt(source, parseOptionalIntOption(options.atMs, { name: 'at-ms', min: 0, max: 10000000 }))
      const trace = engine.trace(), result = engine.snapshot()
      await printAsync(JSON.stringify({ ...result, rows: trace.rows.length, payloadEvents: trace.rows.flatMap(row => row.result.payload ? [{ atMs: row.observation.nowMs, ...row.result.payload }] : []) }, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
