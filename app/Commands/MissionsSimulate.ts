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
import { optionalStringOption, requireStringOption } from '../../resources/functions/drone/shared/cli-options'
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
      const profileName = requireStringOption(options.profile, 'Unknown mission simulation profile')
      const scenario = requireStringOption(options.scenario, 'Supply a single --scenario value')
      const planPath = optionalStringOption(options.plan, 'Supply a single --plan path')
      const output = optionalStringOption(options.output, 'Supply a single --output directory')
      if (!['quadcopter', 'fixed-wing', 'ground', 'surface', 'subsea', 'airship', 'helicopter', 'spacecraft'].includes(profileName)) throw new RangeError('Unknown mission simulation profile')
      const seconds = parseIntOption(options.seconds ?? (profileName === 'quadcopter' ? '45' : '120'), { name: 'seconds', ...(profileName === 'quadcopter' ? { min: 8, max: 120 } : { min: 2, max: 180 }) })
      if (profileName !== 'quadcopter') {
        if (planPath) throw new TypeError('--plan is supported only by the quadcopter v1 simulation')
        const profile = profileName === 'fixed-wing' ? createAirProfile(scenario) : profileName === 'ground' ? createGroundProfile(scenario) : profileName === 'surface' ? createSurfaceProfile(scenario as SurfaceScenario) : profileName === 'airship' ? createAirshipProfile(scenario as AirshipScenario) : profileName === 'helicopter' ? createHelicopterProfile(scenario as HelicopterScenario) : profileName === 'spacecraft' ? createSpacecraftProfile(scenario as SpacecraftScenario) : createSubseaProfile(scenario as SubseaScenario)
        const { trace, path, ...result } = runVehicleSimulation(profile, { scenario, seconds })
        const tracePath = output ? await writeMissionTrace(output, trace, { command: 'missions:simulate', options: { profile: profileName, scenario, seconds } }) : null
        await printAsync(JSON.stringify({ ...result, recordedMissionRows: trace.rows.length, evaluatedPathRows: path.length, tracePath }, (_key, value) => typeof value === 'bigint' ? String(value) : value, 2))
        const completing = profileName === 'airship' ? airshipCompletingScenarios : profileName === 'helicopter' ? helicopterCompletingScenarios : profileName === 'spacecraft' ? spacecraftCompletingScenarios : profileName === 'surface' ? ['nominal', 'harbour-return', 'current', 'waves'] : ['nominal', 'crosswind', 'logistics', 'current', 'harbour-return']
        const expected = (completing as readonly string[]).includes(scenario) ? 'completed' : scenario === 'host-loss' ? 'host-lost' : 'blocked'
        if (result.status !== expected) process.exitCode = 1
        return
      }
      const planText = planPath ? await readMissionFile(planPath) : undefined
      const plan = planText === undefined ? undefined : parseMissionPlan(planText).plan
      const { trace, ...result } = simulateMission({ scenario: scenario as MissionScenario, seconds, plan })
      const tracePath = output ? await writeMissionTrace(output, trace, { command: 'missions:simulate', options: { profile: profileName, scenario, seconds }, files: planText === undefined ? {} : { plan: planText } }) : null
      // eslint-disable-next-line
      await printAsync(JSON.stringify({ ...result, tracePath }, (key, value) => typeof value === 'bigint' ? String(value) : value, 2))
      const expected = scenario === 'abort' ? 'aborted' : ['rc-override', 'reserve'].includes(scenario) ? 'blocked' : 'completed'
      if (result.mission.state !== expected) process.exitCode = 1
    }
    catch (error) { await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)); process.exitCode = 1 }
  },
})
