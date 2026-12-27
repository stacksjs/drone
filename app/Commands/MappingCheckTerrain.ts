import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseJsonText } from '@stacksjs/router/json'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import { readSurfaceGrid } from '../../resources/functions/drone/mapping/grid-files'
import { createSurveyFlights, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { checkSurveyTerrain } from '../../resources/functions/drone/mapping/terrain-check'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalBooleanOption, optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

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
      const configPath = requireStringOption(options.config, 'Provide the survey with --config')
      const format = requireStringOption(options.format, 'Provide a single grid format with --format')
      const fieldPath = optionalStringOption(options.field, 'Provide a single --field path')
      const sorties = optionalBooleanOption(options.sorties, 'Invalid --sorties flag') ?? false
      const json = async (path: string) => {
        const text = await readMissionFile(path)
        try { return parseJsonText(text, { rejectDuplicateKeys: true }) as unknown }
        catch { throw new TypeError('Invalid survey or terrain request JSON') }
      }
      let config = await json(configPath)
      if (fieldPath) config = importSurveyField(config, await readMissionFile(fieldPath, { maxBytes: 262144, preserveBom: true }), sorties ? 'campaign' : 'recording')
      const survey = sorties ? createSurveyFlights(config) : { plan: createSurveyPlan(config) }
      const result = checkSurveyTerrain(survey, await readSurfaceGrid(format, grid, metadata), await json(request))
      await printAsync(JSON.stringify(result, null, 2))
      process.exitCode = result.status === 'clear' ? 0 : 2
    }
    catch (error) {
      process.exitCode = 1
      await printErrorAsyncSafe(error instanceof Error ? error.message : String(error))
    }
  },
})
