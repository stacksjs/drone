import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption, parseNumberOption } from '@stacksjs/cli/parse'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'
import { createSubseaProfile, reduceSubseaInspection, subseaScenarios } from '../../resources/functions/drone/vehicles/subsea/index'
import type { SubseaScenario } from '../../resources/functions/drone/vehicles/subsea/index'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

export default defineCommand({
  name: 'subsea:simulate',
  description: 'Run the owned pressure and DVL inspection ROV on the shared modeled runtime',
  options: {
    '--scenario <name>': { description: subseaScenarios.join(', '), default: 'nominal' },
    '--inspection <file>': 'Export scoped synthetic P5 image pixels, sonar ranges, owned capture poses and declared uncertainty as JSON',
    '--position-sigma <n>': { description: 'Declared fixture position sigma in metres, not measured covariance', default: '0.1' },
    '--attitude-sigma <n>': { description: 'Declared fixture attitude sigma in radians', default: '0.02' },
    '--clock-sigma <n>': { description: 'Declared fixture capture time sigma in milliseconds, at least sensor-declared 1 ms', default: '2' },
    '--range-sigma <n>': { description: 'Declared fixture single-range sigma in metres', default: '0.05' },
    '--seconds <n>': { description: 'Maximum virtual duration, 2..180 seconds', default: '120' },
  },
  async handle(options) {
    try {
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 2, max: 180 })
      const scenario = requireStringOption(options.scenario ?? 'nominal', 'Select a single valid subsea scenario') as SubseaScenario
      const inspectionPath = optionalStringOption(options.inspection, 'Supply a single --inspection file path')
      const uncertainty = {
        positionSigmaM: parseNumberOption(options.positionSigma, { name: 'position-sigma', min: 0, max: 10 }),
        attitudeSigmaRad: parseNumberOption(options.attitudeSigma, { name: 'attitude-sigma', min: 0, max: 0.5 }),
        timeSigmaMs: parseNumberOption(options.clockSigma, { name: 'clock-sigma', min: 1, max: 100 }),
        rangeSigmaM: parseNumberOption(options.rangeSigma, { name: 'range-sigma', min: 0, max: 10 }),
      }
      const run = runVehicleSimulation(createSubseaProfile(scenario), { scenario, seconds })
      let exportedFrames = 0
      if (inspectionPath) {
        const inspection = reduceSubseaInspection(run.path, run.trace, uncertainty)
        await writePrivateFile(inspectionPath, `${JSON.stringify(inspection, null, 2)}\n`, { exclusive: true, syncDir: true })
        exportedFrames = inspection.frames.length
      }
      await printAsync(JSON.stringify({ inspectionFile: inspectionPath ?? null, exportedFrames, vehicle: 'subsea', scenario, status: run.status, fault: run.fault, mission: run.mission, navigationEvidence: run.navigationEvidence, authority: run.authority, board: run.board, recordedMissionRows: run.trace.rows.length, evaluatedPathRows: run.path.length, physicalValidation: false }, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = ['nominal', 'current'].includes(scenario) ? 'completed' : scenario === 'host-loss' ? 'host-lost' : 'blocked'
      if (run.status !== expected) process.exitCode = 1
    }
    catch (error) { process.exitCode = 1; await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)) }
  },
})
