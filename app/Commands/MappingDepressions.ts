import { createHash } from 'node:crypto'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { depressionMap, terrainDepressions } from '../../resources/functions/drone/mapping/depressions'
import { readCheckedGrid } from '../../resources/functions/drone/mapping/grid-files'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'mapping:depressions <grid> <metadata> <checkpoints>',
  description: 'Identify terrain depressions for ground inspection on a checked elevation grid',
  options: {
    '--format <name>': 'Required grid format, asc or geotiff',
    '--map <path>': 'New private SVG review map',
  },
  async handle(options, path, metadata, checkpoints) {
    try {
      const format = requireStringOption(options.format, 'Supply a single --format name')
      const mapPath = optionalStringOption(options.map, 'Supply a single --map path')
      const { grid, report } = await readCheckedGrid(format, path, metadata, checkpoints)
      const terrain = report.counts.within === report.total ? terrainDepressions(grid) : null
      let mapSha256: string | null = null
      if (terrain && mapPath !== undefined) {
        const svg = depressionMap(terrain, report.evidence === 'synthetic')
        await writePrivateFile(mapPath, svg, { exclusive: true, syncDir: true })
        mapSha256 = createHash('sha256').update(svg).digest('hex')
      }
      const status = !terrain ? 'checkpoint-review' : terrain.missing || terrain.unresolved ? 'partial' : 'computed'
      await printAsync(JSON.stringify({
        version: 1, kind: 'terrain-depressions', status, checkpoints: report, terrain, mapSha256,
        physicalDrainageVerified: false, irrigationPrescription: false,
      }))
      process.exitCode = status === 'computed' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Terrain review unavailable. Check grid, evidence, format and unused map destination.')
    }
  },
})
