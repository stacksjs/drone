import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { PowerLineScenario } from '../../resources/functions/drone/inspection/power-line-flight'
import { examplePowerLineFlight, powerLineScenarios, simulatePowerLineFlight } from '../../resources/functions/drone/inspection/power-line-flight'
import { writePowerLineDataset } from '../../resources/functions/drone/inspection/power-line-export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'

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
      let config: unknown = examplePowerLineFlight()
      if (options.config) {
        try { config = JSON.parse(await readMissionFile(options.config)) }
        catch { throw new TypeError('Invalid power-line flight JSON or file') }
      }
      const run = simulatePowerLineFlight(config, { scenario: options.scenario as PowerLineScenario, visitId: options.visit })
      const dataset = options.output ? await writePowerLineDataset(options.output, run) : null
      await printAsync(JSON.stringify({ status: run.status, reason: run.reason, visitId: run.visitId, scenario: run.scenario, evidence: run.evidence, physicalFlightEnabled: false, physicalInspectionVerified: false, boardNeutral: run.boardNeutral, captures: run.captures.map(c => ({ id: c.id, stationId: c.stationId, ...c.quality })), missingStations: run.missingStations, minimumConductorM: run.minimumConductorM, minimumApproachM: run.config.line.minimumApproachM, approachDistanceKept: run.approachDistanceKept, maximumRouteErrorM: run.maximumRouteErrorM, positionBoundKept: run.positionBoundKept, dataset }, null, 2))
      const expected = run.scenario === 'camera-loss' ? 'diverted' : ['position-loss', 'rc-override'].includes(run.scenario) ? 'blocked' : 'completed'
      // A flight that lost position or authority stops its motors and falls, so its route error is not a hold.
      if (run.status !== expected || !run.boardNeutral || !run.approachDistanceKept || run.status !== 'blocked' && !run.positionBoundKept) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
