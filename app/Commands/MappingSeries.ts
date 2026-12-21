import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { seriesCatalog, seriesWorksheet } from '../../resources/functions/drone/mapping/series-registration'

export default defineCommand({
  name: 'mapping:series <route> <series> <digest>',
  description: 'Verify a corrected camera series and prepare a registration worksheet for independent UTC and ground observations',
  options: {
    '--catalog': 'List verified corrected photos and request IDs as CSV for bulk registration',
    '--bulk': 'Prepare a campaign using separate exposure, ground and image observation tables',
  },
  async handle(options, route, series, digest) {
    try {
      if (options.bulk && options.catalog) {
        process.exitCode = 1
        await printErrorAsync('Select one output format per command.')
        return
      }
      const text = options.catalog ? await seriesCatalog(route, series, digest)
        : JSON.stringify(await seriesWorksheet(route, series, digest, !!options.bulk), null, 2)
      await printAsync(text)
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Series unavailable. Check the route, series folder, index digest and original frames.') }
      catch { /* Preserve failure on closed output. */ }
    }
  },
})
