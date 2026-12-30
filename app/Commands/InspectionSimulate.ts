import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { InspectionScenario } from '../../resources/functions/drone/inspection/types'
import { assertInspectionFlyable, createInspectionPlan } from '../../resources/functions/drone/inspection/planner'
import { inspectionScenarios, simulateInspection } from '../../resources/functions/drone/inspection/runtime'
import { writeInspectionDataset } from '../../resources/functions/drone/inspection/export'
import { readMissionFile } from '../../resources/functions/drone/missions/files'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

export default defineCommand({
  name: 'inspection:simulate',
  description: 'Collect synthetic bridge-face visible and thermal evidence through the owned vehicle runtime',
  options: {
    '--config <path>': 'Optional bounded inspection configuration JSON',
    '--scenario <name>': { description: inspectionScenarios.join(', '), default: 'nominal' },
    '--visit <id>': { description: 'Explicit recording visit identity', default: 'visit-one' },
    '--seconds <n>': { description: 'Maximum virtual duration, 8..120 integer seconds', default: '100' },
    '--output <directory>': 'New private image, thermal, recording and review dataset',
  },
  async handle(options) {
    try {
      const configPath = optionalStringOption(options.config, 'Supply a single --config path')
      const scenario = requireStringOption(options.scenario, 'Supply a single --scenario value')
      const visit = requireStringOption(options.visit, 'Supply a single --visit value')
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 8, max: 120 })
      let config: unknown
      if (configPath) {
        try { config = JSON.parse(await readMissionFile(configPath)) }
        catch { throw new TypeError('Invalid inspection configuration JSON or file') }
        assertInspectionFlyable(createInspectionPlan(config))
      }
      const run = simulateInspection({ config, scenario: scenario as InspectionScenario, seconds, visitId: visit })
      const dataset = output ? await writeInspectionDataset(output, run) : null
      await printAsync(JSON.stringify({ status: run.status, reason: run.reason, visitId: run.visitId, evidence: run.evidence, physicalFlightEnabled: false, physicalInspectionVerified: false, boardNeutral: run.boardNeutral, captures: run.captures.length, qualifiedCaptures: run.captures.filter(c => c.quality.qualified).length, minimumObservedSeparationM: run.minimumObservedSeparationM, dataset }, null, 2))
      const expected = ['nominal', 'wind', 'pause-resume'].includes(scenario) ? 'completed' : ['gnss-loss', 'rc-override'].includes(scenario) ? 'blocked' : 'aborted'
      if (run.status !== expected || !run.boardNeutral) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
