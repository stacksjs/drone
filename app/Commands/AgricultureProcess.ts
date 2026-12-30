import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { processAgriculture } from '../../resources/functions/drone/agriculture/layer'
import { readAgricultureObservations, readAgricultureRecording } from '../../resources/functions/drone/agriculture/files'
import { validateLivestockObservations } from '../../resources/functions/drone/agriculture/evidence'
import { writeAgricultureDataset } from '../../resources/functions/drone/agriculture/export'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'agriculture:process <recording>',
  description: 'Verify recorded raw bands and recalculate the calibrated field/parcel observation layer',
  options: {
    '--output <directory>': 'Optional new private reprocessed dataset',
    '--observations <path>': 'Optional source-bound livestock declarations to validate and retain',
  },
  async handle(options, path) {
    try {
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      const observationsPath = optionalStringOption(options.observations, 'Supply a single --observations path')
      const run = await readAgricultureRecording(path)
      const layer = processAgriculture(run)
      const observations = await validateLivestockObservations(run, observationsPath === undefined ? [] : await readAgricultureObservations(observationsPath))
      const dataset = output === undefined ? null : await writeAgricultureDataset(output, run, observations)
      await printAsync(JSON.stringify({ layer, observations: observations.length, dataset }, null, 2))
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
