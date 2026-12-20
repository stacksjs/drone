import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { registerRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'

export default defineCommand({
  name: 'mapping:register <route> <campaign> <directory>',
  description: 'Register flat-field RGB photographs with independent ground checks and export a north-up survey',
  async handle(_options, route, campaign, directory) {
    try {
      const result = await registerRgbCampaign(route, campaign, directory)
      await printAsync(JSON.stringify(result))
      process.exitCode = result.unknownPixels || result.reusedPixelCells || result.unsupportedLossCells ? 2 : 0
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Registration unavailable. Check the route, trigger log, PNGs, calibration, control points, checks and destination.') }
      catch { /* Keep failure status if the diagnostic stream closes. */ }
    }
  },
})
