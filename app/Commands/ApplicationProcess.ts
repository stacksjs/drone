import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { applicationEvidenceLimits, parseApplicationRecording } from '../../resources/functions/drone/application/evidence'
import { processApplication } from '../../resources/functions/drone/application/coverage'
import { writeApplicationDataset } from '../../resources/functions/drone/application/export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'application:process <recording>',
  description: 'Verify mission and metering inputs and recalculate exact modeled application coverage',
  options: { '--output <directory>': 'Optional new private reprocessed dataset' },
  async handle(options, path) {
    try {
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      const run = parseApplicationRecording(await readMissionFile(path, { maxBytes: applicationEvidenceLimits.recordingBytes }))
      const report = processApplication(run)
      const dataset = output ? await writeApplicationDataset(output, run) : null
      await printAsync(JSON.stringify({ report, dataset }, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
