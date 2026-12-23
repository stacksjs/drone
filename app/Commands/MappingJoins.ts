import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { verifyRgbJoins } from '../../resources/functions/drone/mapping/registered-rgb'

export default defineCommand({
  name: 'mapping:joins <maps> <manifestSha256> <visit> <radiusMm>',
  description: 'Verify a registered visit and compare held-out marks across adjoining source photos',
  async handle(_options, maps, digest, visit, radius) {
    try {
      if (!/^[1-9][0-9]{0,5}$/.test(radius)) throw new TypeError('Invalid radius')
      const result = await verifyRgbJoins(maps, digest, visit, Number(radius))
      await printAsync(JSON.stringify(result))
      const { joins, receipt } = result
      process.exitCode = !joins.edges || joins.beyondReach || joins.pairsOverTolerance || joins.sinceEarlierVisits?.overTolerance
        || receipt.unknownPixels || receipt.reusedPixelCells || receipt.unsupportedLossCells ? 2 : 0
    }
    catch {
      process.exitCode = 1
      await printErrorAsync('Cannot review map joins. Check the original survey, digest, visit and radius in millimetres.')
    }
  },
})
