import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { PowerLineScenario } from '../../resources/functions/drone/inspection/power-line-flight'
import { examplePowerLineFlight, powerLineScenarios, simulatePowerLineFlight } from '../../resources/functions/drone/inspection/power-line-flight'
import { writePowerLineDataset } from '../../resources/functions/drone/inspection/power-line-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { parseStrictJson } from '../../resources/functions/drone/shared/browser-files'
import { optionalStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'inspection:line',
  description: 'Fly a simulated power-line pass and photograph the conductors from every station',
  options: {
    '--config <path>': 'Power-line flight JSON; the built-in example span when omitted',
    '--scenario <name>': { description: powerLineScenarios.join(', '), default: 'nominal' },
    '--visit <id>': { description: 'Identity of this visit', default: 'line-visit-1' },
    '--output <directory>': 'New private dataset with the recording, images and manifest',
  },
  async handle(options) {
    try {
      const configPath = optionalStringOption(options.config, 'Invalid --config path')
      const scenario = optionalStringOption(options.scenario, 'Invalid --scenario option') ?? 'nominal'
      const visitId = optionalStringOption(options.visit, 'Invalid --visit option') ?? 'line-visit-1'
      const output = optionalStringOption(options.output, 'Invalid --output directory')
      let config: unknown = examplePowerLineFlight()
      if (configPath !== undefined) {
        try { config = parseStrictJson(await readMissionFile(configPath)) }
        catch { throw new TypeError('Invalid power-line flight JSON or file') }
      }
      const run = simulatePowerLineFlight(config, { scenario: scenario as PowerLineScenario, visitId })
      const dataset = output !== undefined ? await writePowerLineDataset(output, run) : null
      await printAsync(JSON.stringify({ status: run.status, reason: run.reason, visitId: run.visitId, scenario: run.scenario, evidence: run.evidence, physicalFlightEnabled: false, physicalInspectionVerified: false, boardNeutral: run.boardNeutral, captures: run.captures.map(c => ({ id: c.id, stationId: c.stationId, ...c.quality })), missingStations: run.missingStations, minimumConductorM: run.minimumConductorM, minimumApproachM: run.config.line.minimumApproachM, approachDistanceKept: run.approachDistanceKept, maximumRouteErrorM: run.maximumRouteErrorM, positionBoundKept: run.positionBoundKept, dataset }, null, 2))
      const expected = run.scenario === 'camera-loss' ? 'diverted' : ['position-loss', 'rc-override'].includes(run.scenario) ? 'blocked' : 'completed'
      // A flight that lost position or authority stops its motors and falls, so its route error is not a hold.
      if (run.status !== expected || !run.boardNeutral || !run.approachDistanceKept || run.status !== 'blocked' && !run.positionBoundKept) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
