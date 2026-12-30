import { createHash } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { analyzeCanopy, canopyByteLimit } from '../../resources/functions/drone/agriculture/canopy'
import { canopyMap } from '../../resources/functions/drone/agriculture/canopy-map'
import { compareCanopySoil } from '../../resources/functions/drone/agriculture/canopy-soil'
import { writeCanopyWalk } from '../../resources/functions/drone/agriculture/canopy-walk'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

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
      const previousPath = optionalStringOption(options.previous, 'Supply a single --previous path')
      const maintenancePath = optionalStringOption(options.maintenance, 'Supply a single --maintenance path')
      const soilPlanPath = optionalStringOption(options.soilPlan, 'Supply a single --soil-plan path')
      const soilChecksPath = optionalStringOption(options.soilChecks, 'Supply a single --soil-checks path')
      const mapPath = optionalStringOption(options.map, 'Supply a single --map path')
      const walkPath = optionalStringOption(options.walk, 'Supply a single --walk directory')
      const read = (path: string) => readMissionFile(path, { maxBytes: canopyByteLimit, preserveBom: true })
      const report = analyzeCanopy(await read(visit), previousPath === undefined ? undefined : await read(previousPath), maintenancePath === undefined ? undefined : await read(maintenancePath))
      if (soilChecksPath !== undefined && soilPlanPath === undefined) throw new TypeError('Missing soil plan')
      const soil = soilPlanPath === undefined ? undefined : compareCanopySoil(report, await read(soilPlanPath),
        soilChecksPath === undefined ? undefined : await read(soilChecksPath))
      let mapSha256: string | null = null
      if (mapPath !== undefined && report.supported) {
        const svg = canopyMap(report)
        await writePrivateFile(mapPath, svg, { exclusive: true, syncDir: true })
        mapSha256 = createHash('sha256').update(svg).digest('hex')
      }
      let walk: Awaited<ReturnType<typeof writeCanopyWalk>> | undefined
      if (walkPath !== undefined) {
        try { walk = await writeCanopyWalk(walkPath, report, soil) }
        catch (error) {
          // Remove only the map this run just created, so the corrected command can run again.
          if (mapPath !== undefined && mapSha256 !== null) await rm(mapPath, { force: true }).catch(() => {})
          throw error
        }
      }
      await printAsync(JSON.stringify({ ...report, soil, mapSha256, walk }))
      process.exitCode = report.status === 'computed' && soil?.status !== 'partial' ? 0 : 2
    }
    catch {
      process.exitCode = 1
      await printErrorAsyncSafe('Canopy review unavailable. Check calibration, references, grid, timing, soil checks, digests and output.')
    }
  },
})
