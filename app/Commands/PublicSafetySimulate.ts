import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import { parseJsonText } from '@stacksjs/router/json'
import type { IncidentPurpose } from '../../resources/functions/drone/public-safety/types'
import type { PublicSafetyScenario } from '../../resources/functions/drone/public-safety/runtime-types'
import { publicSafetyScenarios } from '../../resources/functions/drone/public-safety/runtime-types'
import { examplePublicSafetyConfig } from '../../resources/functions/drone/public-safety/fixtures'
import { simulatePublicSafety } from '../../resources/functions/drone/public-safety/runtime'
import { writePublicSafetyDataset } from '../../resources/functions/drone/public-safety/export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'public-safety:simulate',
  description: 'Collect synthetic visible/numeric thermal evidence through the actual owned incident mission loop',
  options: {
    '--config <path>': 'Explicit incident configuration instead of a synthetic purpose fixture',
    '--purpose <name>': 'search-and-rescue, fire-observation, disaster-assessment or lawful-police-observation',
    '--scenario <name>': { description: publicSafetyScenarios.join(', '), default: 'nominal' },
    '--seconds <n>': { description: 'Maximum virtual duration, 8..120 integer seconds', default: '100' },
    '--output <directory>': 'New private source/PNG/numeric thermal dataset; access and retention are not enforced by offline files',
  },
  async handle(options) {
    try {
      const configPath = optionalStringOption(options.config, 'Supply a single --config path')
      const purpose = optionalStringOption(options.purpose, 'Supply a single --purpose value')
      const scenario = requireStringOption(options.scenario, 'Supply a single --scenario value')
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      if (configPath && purpose) throw new RangeError('Choose a config or purpose and integer duration 8..120')
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 8, max: 120 })
      let config: unknown
      if (configPath) {
        try { config = parseJsonText(await readMissionFile(configPath, { maxBytes: 256 * 1024 }), { rejectDuplicateKeys: true }) }
        catch { throw new TypeError('Invalid public-safety configuration JSON or file') }
      }
      else config = examplePublicSafetyConfig(purpose as IncidentPurpose | undefined)
      const run = simulatePublicSafety({ config, scenario: scenario as PublicSafetyScenario, seconds })
      const dataset = output ? await writePublicSafetyDataset(output, run) : null
      await printAsync(JSON.stringify({ evidence: run.evidence, incidentId: run.plan.config.id, purpose: run.plan.config.purpose, status: run.survey.status, reason: run.survey.reason, sessionId: run.sessionId, captures: run.captures.length, lastEpoch: run.epochs.at(-1), faultDemonstrated: run.faultDemonstrated, boardNeutral: run.survey.boardNeutral, physicalFlightEnabled: false, identityAuthenticated: false, dataset }, null, 2))
      if (!run.survey.boardNeutral || (run.scenario === 'nominal' ? run.survey.status !== 'completed' : !run.faultDemonstrated)) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
