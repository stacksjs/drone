import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption, parseNumberOption, parseOptionalNumberOption } from '@stacksjs/cli/parse'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import { optionalBooleanOption, optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'
import { createSurfaceProfile, reduceSurfaceSurvey, surfaceCompletingScenarios, surfaceScenarios } from '../../resources/functions/drone/vehicles/surface/index'
import type { SurfaceScenario } from '../../resources/functions/drone/vehicles/surface/index'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
export default defineCommand({
  name: 'surface:simulate',
  description: 'Run the owned surface survey, scoped water sample and harbour return on the shared simulation runtime',
  options: {
    '--scenario <name>': { description: surfaceScenarios.join(', '), default: 'nominal' },
    '--survey <file>': 'Export modeled single-beam JSON with raw corrections, capture provenance and declared uncertainty',
    '--position-sigma <n>': { description: 'Declared horizontal position sigma in metres for modeled export', default: '0.05' },
    '--attitude-sigma <n>': { description: 'Declared capture-time attitude sigma in radians including gyro extrapolation', default: '0.001' },
    '--clock-sigma <n>': { description: 'Declared time sigma in milliseconds, at least sensor-declared 1 ms', default: '2' },
    '--skip-tilted-pings': 'Drop and count pings captured beyond the 0.05 rad beam tilt envelope instead of refusing the export',
    '--heave-sigma <n>': 'Remove estimated heave from each sounding and declare this one sigma in metres; omitted leaves heave uncompensated',
    '--seconds <n>': { description: 'Maximum virtual duration, 2..180 seconds', default: '120' },
  },
  async handle(options) {
    try {
      const seconds = parseIntOption(options.seconds, { name: 'seconds', min: 2, max: 180 })
      const scenario = requireStringOption(options.scenario ?? 'nominal', 'Select a single valid surface scenario') as SurfaceScenario
      const surveyPath = optionalStringOption(options.survey, 'Supply a single --survey file path')
      const skipTiltedPings = optionalBooleanOption(options.skipTiltedPings, 'Invalid --skip-tilted-pings flag') ?? false
      const uncertainty = {
        positionSigmaM: parseNumberOption(options.positionSigma, { name: 'position-sigma', min: 0, max: 10 }),
        timeSigmaMs: parseNumberOption(options.clockSigma, { name: 'clock-sigma', min: 1, max: 100 }),
        attitudeSigmaRad: parseNumberOption(options.attitudeSigma, { name: 'attitude-sigma', min: 0, max: 0.1 }),
      }
      const heaveSigmaM = parseOptionalNumberOption(options.heaveSigma, { name: 'heave-sigma', min: 0, max: 1 })
      const run = runVehicleSimulation(createSurfaceProfile(scenario), { scenario, seconds })
      let exportedSoundings = 0
      if (surveyPath !== undefined) {
        const survey = reduceSurfaceSurvey(run.path, uncertainty, { ...(skipTiltedPings ? { tiltedPings: 'skip' as const } : {}), ...(heaveSigmaM === undefined ? {} : { heave: { source: 'estimated-position' as const, sigmaM: heaveSigmaM } }) })
        await writePrivateFile(surveyPath, `${JSON.stringify(survey, null, 2)}\n`, { exclusive: true, syncDir: true })
        exportedSoundings = survey.soundings.length
      }
      await printAsync(JSON.stringify({ surveyFile: surveyPath ?? null, exportedSoundings, vehicle: 'surface', scenario, status: run.status, fault: run.fault, mission: run.mission, authority: run.authority, board: run.board, recordedMissionRows: run.trace.rows.length, evaluatedPathRows: run.path.length, physicalValidation: false }, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = surfaceCompletingScenarios.includes(scenario) ? 'completed' : scenario === 'host-loss' ? 'host-lost' : 'blocked'
      if (run.status !== expected) process.exitCode = 1
    }
    catch (error) { process.exitCode = 1; await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)) }
  },
})
