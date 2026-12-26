import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseOptionalIntOption } from '@stacksjs/cli/parse'
import { parsePublicSafetyRecording, publicSafetyEvidenceLimits } from '../../resources/functions/drone/public-safety/evidence'
import { writePublicSafetyDataset } from '../../resources/functions/drone/public-safety/export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'public-safety:replay <recording>',
  description: 'Re-execute the pinned owned incident profile and inspect an exact retained observation epoch',
  options: { '--at-ms <n>': 'Exact retained observation epoch; defaults to the final epoch', '--output <directory>': 'Optional new private verified evidence dataset' },
  async handle(options, path) {
    try {
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      const run = parsePublicSafetyRecording(await readMissionFile(path, { maxBytes: publicSafetyEvidenceLimits.recordingBytes }))
      const atMs = parseOptionalIntOption(options.atMs, { name: 'at-ms', min: 0, max: 200000 }) ?? run.epochs.at(-1)!.atMs
      const epoch = run.epochs.find(row => row.atMs === atMs)
      if (!epoch) throw new RangeError('Requested time is not a retained incident observation epoch')
      const dataset = output ? await writePublicSafetyDataset(output, run) : null
      await printAsync(JSON.stringify({ replayProfile: run.replayProfile, verified: true, authentication: 'unsigned-synthetic-consistency', epoch, confirmedCaptures: run.captures.filter(c => c.acknowledgedAtMs <= atMs).length, events: run.events.filter(event => event.atMs === atMs), dataset }, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
