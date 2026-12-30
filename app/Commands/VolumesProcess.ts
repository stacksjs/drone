import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseVolumeRequest } from '../../resources/functions/drone/volumes/import'
import { processStockpile } from '../../resources/functions/drone/volumes/engine'
import { writeVolumeDataset } from '../../resources/functions/drone/volumes/export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'volumes:process <request>',
  description: 'Process a known indexed TIN or cell-grid request without acquisition, meshing or reconstruction',
  options: { '--output <directory>': 'New private audit dataset; existing outputs are preserved' },
  async handle(options, path) {
    try {
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      const request = parseVolumeRequest(await readMissionFile(path))
      const { integrationPieces, ...report } = processStockpile(request)
      const dataset = output === undefined ? null : await writeVolumeDataset(output, request)
      await printAsync(JSON.stringify({ report, contributionCount: integrationPieces.length, dataset }, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
