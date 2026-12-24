import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsync } from '../../resources/functions/cli/output'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import { readSurfaceGrid } from '../../resources/functions/drone/mapping/grid-files'
import { createSurveyFlights, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { checkSurveyTerrain } from '../../resources/functions/drone/mapping/terrain-check'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

export default defineCommand({
  name: 'mapping:check-terrain <grid> <metadata> <request>',
  description: 'Check a planned survey for clearance, image detail and overlap over a real elevation grid',
  options: {
    '--format <name>': 'Required grid format, asc or geotiff',
    '--config <path>': 'Required survey JSON, as used by mapping:plan',
    '--field <path>': 'WGS84 GeoJSON polygon, with a config that omits boundary and holes',
    '--sorties': 'Check every flight of a campaign, as planned by mapping:plan --sorties',
  },
  async handle(options, grid, metadata, request) {
    try {
      if (!options.config) throw new TypeError('Provide the survey with --config')
      const json = async (path: string) => {
        const text = await readMissionFile(path)
        try { return JSON.parse(text) as unknown }
        catch { throw new TypeError('Invalid survey or terrain request JSON') }
      }
      let config = await json(options.config)
      if (options.field) config = importSurveyField(config, await readMissionFile(options.field, { maxBytes: 262144, preserveBom: true }), options.sorties ? 'campaign' : 'recording')
      const survey = options.sorties ? createSurveyFlights(config) : { plan: createSurveyPlan(config) }
      const result = checkSurveyTerrain(survey, await readSurfaceGrid(options.format, grid, metadata), await json(request))
      await printAsync(JSON.stringify(result, null, 2))
      process.exitCode = result.status === 'clear' ? 0 : 2
    }
    catch (error) {
      process.exitCode = 1
      try { await printErrorAsync(error instanceof Error ? error.message : String(error)) }
      catch { /* Keep failure status if stderr closes. */ }
    }
  },
})
