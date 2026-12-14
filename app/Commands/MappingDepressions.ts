import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { depressionMap, terrainDepressions } from '../../resources/functions/drone/mapping/depressions'
import { readCheckedGrid } from '../../resources/functions/drone/mapping/grid-files'

export default defineCommand({
  name: 'mapping:depressions <grid> <metadata> <checkpoints>',
  description: 'Identify terrain depressions for ground inspection on a checked elevation grid',
  options: {
    '--format <name>': 'Required grid format, asc or geotiff',
    '--map <path>': 'New private SVG review map',
  },
  async handle(options, path, metadata, checkpoints) {
    try {
      const { grid, report } = await readCheckedGrid(options.format, path, metadata, checkpoints)
      const terrain = report.counts.within === report.total ? terrainDepressions(grid) : null
      let mapSha256: string | null = null
      if (terrain && options.map !== undefined) {
        const svg = depressionMap(terrain, report.evidence === 'synthetic')
        const file = await open(options.map, 'wx', 0o600)
        try { await file.writeFile(svg); await file.sync() }
        finally { await file.close() }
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
      try { await printErrorAsync('Terrain review unavailable. Check grid, evidence, format and unused map destination.') }
      catch { /* Keep failure status if stderr closes. */ }
    }
  },
})
