import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseOwnedMissionTrace, recoverOwnedMission } from '../../resources/functions/drone/missions/recording'
import { readMissionFile, writeMissionTrace } from '../../resources/functions/drone/missions/files'
import { parseStrictJson } from '../../resources/functions/drone/shared/browser-files'
import { requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'missions:recover <checkpoint> <observation>',
  description: 'Verify a simulation checkpoint and save paused recovery using an explicit fresh observation',
  options: { '--output <directory>': 'Required new private directory for the recovered decision trace' },
  async handle(options, checkpoint, observation) {
    try {
      const output = requireStringOption(options.output, 'Recovery requires --output')
      const source = await readMissionFile(checkpoint, { maxBytes: 16 * 1024 * 1024 }), trace = parseOwnedMissionTrace(source)
      const text = await readMissionFile(observation)
      let fresh: unknown
      try { fresh = parseStrictJson(text) }
      catch { throw new TypeError('Invalid mission observation JSON') }
      const engine = recoverOwnedMission(trace, fresh)
      const recovered = engine.trace()
      const tracePath = await writeMissionTrace(output, recovered, { command: 'missions:recover', files: { checkpoint: source, observation: text } })
      await printAsync(JSON.stringify({ ...engine.snapshot(), rows: recovered.rows.length, tracePath }, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
