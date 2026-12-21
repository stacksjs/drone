import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { seriesWorksheet } from '../../resources/functions/drone/mapping/series-registration'

export default defineCommand({
  name: 'mapping:series <route> <series> <digest>',
  description: 'Verify a corrected camera series and prepare a registration worksheet for independent UTC and ground observations',
  async handle(_options, route, series, digest) {
    try {
      await printAsync(JSON.stringify(await seriesWorksheet(route, series, digest), null, 2))
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Series unavailable. Check the route, series folder, index digest and original frames.') }
      catch { /* Preserve failure on closed output. */ }
    }
  },
})
