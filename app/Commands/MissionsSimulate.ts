import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseIntOption } from '@stacksjs/cli/parse'
import type { MissionScenario } from '../../resources/functions/drone/missions/simulation'
import { missionScenarios, simulateMission } from '../../resources/functions/drone/missions/simulation'
import { parseMissionPlan } from '../../resources/functions/drone/missions/plan'
import { readMissionFile, writeMissionTrace } from '../../resources/functions/drone/missions/files'
import { createAirProfile } from '../../resources/functions/drone/vehicles/air'
import { createGroundProfile } from '../../resources/functions/drone/vehicles/ground'
import { createSurfaceProfile } from '../../resources/functions/drone/vehicles/surface'
import type { SurfaceScenario } from '../../resources/functions/drone/vehicles/surface'
import { createSubseaProfile } from '../../resources/functions/drone/vehicles/subsea'
import { airshipCompletingScenarios, createAirshipProfile } from '../../resources/functions/drone/vehicles/airship'
import type { AirshipScenario } from '../../resources/functions/drone/vehicles/airship'
import { createHelicopterProfile, helicopterCompletingScenarios } from '../../resources/functions/drone/vehicles/helicopter'
import type { HelicopterScenario } from '../../resources/functions/drone/vehicles/helicopter'
import { createSpacecraftProfile, spacecraftCompletingScenarios } from '../../resources/functions/drone/vehicles/spacecraft'
import type { SpacecraftScenario } from '../../resources/functions/drone/vehicles/spacecraft'
import type { SubseaScenario } from '../../resources/functions/drone/vehicles/subsea'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
export default defineCommand({
  name: 'missions:simulate',
  description: 'Run an owned mission through modeled sensors, estimation, authority and profile controls',
  options: {
    '--profile <name>': { description: 'quadcopter, fixed-wing, ground, surface, subsea, airship, helicopter, spacecraft', default: 'quadcopter' },
    '--scenario <name>': { description: `Profile-specific scenario; quadcopter: ${missionScenarios.join(', ')}`, default: 'nominal' },
    '--seconds <n>': { description: 'Maximum virtual duration, quadcopter 8..120 (default 45), other profiles 2..180 (default 120)' },
    '--plan <path>': { description: 'Optional v1 mission JSON plan' },
    '--output <directory>': { description: 'New private directory for the replayable mission trace' },
  },
  async handle(options) {
    try {
      if (!['quadcopter', 'fixed-wing', 'ground', 'surface', 'subsea', 'airship', 'helicopter', 'spacecraft'].includes(options.profile)) throw new RangeError('Unknown mission simulation profile')
      const seconds = parseIntOption(options.seconds ?? (options.profile === 'quadcopter' ? '45' : '120'), { name: 'seconds', ...(options.profile === 'quadcopter' ? { min: 8, max: 120 } : { min: 2, max: 180 }) })
      if (options.profile !== 'quadcopter') {
        if (options.plan) throw new TypeError('--plan is supported only by the quadcopter v1 simulation')
        const profile = options.profile === 'fixed-wing' ? createAirProfile(options.scenario) : options.profile === 'ground' ? createGroundProfile(options.scenario) : options.profile === 'surface' ? createSurfaceProfile(options.scenario as SurfaceScenario) : options.profile === 'airship' ? createAirshipProfile(options.scenario as AirshipScenario) : options.profile === 'helicopter' ? createHelicopterProfile(options.scenario as HelicopterScenario) : options.profile === 'spacecraft' ? createSpacecraftProfile(options.scenario as SpacecraftScenario) : createSubseaProfile(options.scenario as SubseaScenario)
        const { trace, path, ...result } = runVehicleSimulation(profile, { scenario: options.scenario, seconds })
        const tracePath = options.output ? await writeMissionTrace(options.output, trace, { command: 'missions:simulate', options: { profile: options.profile, scenario: options.scenario, seconds } }) : null
        await printAsync(JSON.stringify({ ...result, recordedMissionRows: trace.rows.length, evaluatedPathRows: path.length, tracePath }, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2))
        const completing = options.profile === 'airship' ? airshipCompletingScenarios : options.profile === 'helicopter' ? helicopterCompletingScenarios : options.profile === 'spacecraft' ? spacecraftCompletingScenarios : ['nominal', 'crosswind', 'logistics', 'current', 'harbour-return']
        const expected = (completing as readonly string[]).includes(options.scenario) ? 'completed' : options.scenario === 'host-loss' ? 'host-lost' : 'blocked'
        if (result.status !== expected) process.exitCode = 1
        return
      }
      const planText = options.plan ? await readMissionFile(options.plan) : undefined
      const plan = planText === undefined ? undefined : parseMissionPlan(planText).plan
      const { trace, ...result } = simulateMission({ scenario: options.scenario as MissionScenario, seconds, plan })
      const tracePath = options.output ? await writeMissionTrace(options.output, trace, { command: 'missions:simulate', options: { profile: options.profile, scenario: options.scenario, seconds }, files: planText === undefined ? {} : { plan: planText } }) : null
      // eslint-disable-next-line
      await printAsync(JSON.stringify({ ...result, tracePath }, (key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = options.scenario === 'abort' ? 'aborted' : ['rc-override', 'reserve'].includes(options.scenario) ? 'blocked' : 'completed'
      if (result.mission.state !== expected) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
