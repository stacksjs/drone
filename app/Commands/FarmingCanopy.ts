import { createHash } from 'node:crypto'
import { open } from 'node:fs/promises'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { analyzeCanopy, canopyByteLimit } from '../../resources/functions/drone/agriculture/canopy'
import { canopyMap } from '../../resources/functions/drone/agriculture/canopy-map'
import { compareCanopySoil } from '../../resources/functions/drone/agriculture/canopy-soil'
import { writeCanopyWalk } from '../../resources/functions/drone/agriculture/canopy-walk'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'farming:canopy <visit>',
  description: 'Review registered thermal canopy measurements and optional previous visit offline',
  options: {
    '--previous <path>': 'Earlier registered visit for a cell-by-cell comparison',
    '--maintenance <path>': 'Ground checks at previous inspection points between the two visits',
    '--soil-plan <path>': 'Preselected cells, probe depth and grower soil moisture threshold',
    '--soil-checks <path>': 'Independent readings bound to the plan and thermal visit',
    '--map <path>': 'Unused destination for a private SVG inspection map',
    '--walk <directory>': 'New private directory for UTM inspection sites and a blank maintenance form',
  },
  async handle(options, visit) {
    try {
      const read = (path: string) => readMissionFile(path, { maxBytes: canopyByteLimit, preserveBom: true })
      const report = analyzeCanopy(await read(visit), options.previous === undefined ? undefined : await read(options.previous), options.maintenance === undefined ? undefined : await read(options.maintenance))
      if (options.soilChecks !== undefined && options.soilPlan === undefined) throw new TypeError('Missing soil plan')
      const soil = options.soilPlan === undefined ? undefined : compareCanopySoil(report, await read(options.soilPlan),
        options.soilChecks === undefined ? undefined : await read(options.soilChecks))
      let mapSha256: string | null = null
      if (options.map !== undefined && report.supported) {
        const svg = canopyMap(report)
        const file = await open(options.map, 'wx', 0o600)
        try { await file.writeFile(svg); await file.sync() }
        finally { await file.close() }
        mapSha256 = createHash('sha256').update(svg).digest('hex')
      }
      const walk = options.walk === undefined ? undefined : await writeCanopyWalk(options.walk, report, soil)
      await printAsync(JSON.stringify({ ...report, soil, mapSha256, walk }))
      process.exitCode = report.status === 'computed' && soil?.status !== 'partial' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      try { await printErrorAsync('Canopy review unavailable. Check calibration, references, grid, timing, soil checks, digests and output.') }
      catch { /* Preserve failure when the error stream closes. */ }
    }
  },
})
