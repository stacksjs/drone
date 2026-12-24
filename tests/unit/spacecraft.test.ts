import { expect, test } from 'bun:test'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import type { SpacecraftScenario } from '../../resources/functions/drone/vehicles/spacecraft'
import { validateVehicleMission } from '../../resources/functions/drone/missions/vehicle'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { createSpacecraftProfile, spacecraftCompletingScenarios, spacecraftScenarios } from '../../resources/functions/drone/vehicles/spacecraft'
import { allocateSpacecraft, createSpacecraftController, spacecraftControl, spacecraftStoppingKg } from '../../resources/functions/drone/vehicles/spacecraft/controller'
import { createSpacecraftPlant, spacecraftModel, spacecraftPropellantKg, spacecraftTankPressurePa, spacecraftWrench, validateSpacecraftActuators } from '../../resources/functions/drone/vehicles/spacecraft/plant'
import { qualifySpacecraftMeasurement, renderSpacecraftMeasurement } from '../../resources/functions/drone/vehicles/spacecraft/sensors'
import { getMissionWorkspaceDefinition, missionWorkspaceProfiles, runMissionWorkspace } from '../../resources/functions/drone/vehicles/workspace'
import { spacecraftContext } from '../fixtures/spacecraft/context'

const calm = { windMps: [0, 0, 0] as SensorVector, currentMps: [0, 0, 0] as SensorVector }
const closed = [0, 0, 0, 0, 0, 0, 0, 0, 0]
const open = (...thrusters: number[]) => [...closed.map((_, i) => thrusters.includes(i) ? 1 : 0).slice(0, 8), 1]

test('opposing thrusters cancel, pairs push without turning and couples turn without pushing', () => {
  const { thrustN, armM } = spacecraftModel
  expect(spacecraftWrench(open(0, 1))).toEqual({ forceN: [2 * thrustN, 0, 0], yawNm: 0 })
  expect(spacecraftWrench(open(2, 3))).toEqual({ forceN: [0, 2 * thrustN, 0], yawNm: 0 })
  const turn = spacecraftWrench(open(0, 2, 5, 7))
  expect(turn.forceN).toEqual([0, 0, 0])
  expect(turn.yawNm).toBeCloseTo(4 * thrustN * armM, 12)
  for (const i of [0, 1, 2, 3]) expect(spacecraftWrench(open(i, i + 4))).toEqual({ forceN: [0, 0, 0], yawNm: 0 })
  // The supply valve isolates every thruster.
  expect(spacecraftWrench([1, 1, 0, 0, 0, 0, 0, 0, 0]).forceN).toEqual([0, 0, 0])
  for (const invalid of [[0.5, 0, 0, 0, 0, 0, 0, 0, 1], [0, 0], [-1, 0, 0, 0, 0, 0, 0, 0, 1], [Number.NaN, 0, 0, 0, 0, 0, 0, 0, 1]]) expect(() => validateSpacecraftActuators(invalid)).toThrow()
})

test('impulse and gas used follow the rocket equation, and closing the valves leaves it moving', () => {
  const plant = createSpacecraftPlant(), m = spacecraftModel
  for (let k = 0; k < 250; k++) plant.step(open(0, 1), 0.004, calm)
  for (let k = 0; k < 50; k++) plant.step(closed, 0.004, calm)
  const pushed = plant.snapshot(), usedKg = m.propellantKg - Number(pushed.details.propellantKg)
  // One second of two thrusters. The valve lag delays thrust but keeps its impulse.
  expect(usedKg).toBeCloseTo(2 * m.thrustN / (m.specificImpulseS * m.gravityMps2), 5)
  expect(pushed.velocityMps[0]).toBeCloseTo(m.specificImpulseS * m.gravityMps2 * Math.log((m.dryMassKg + m.propellantKg) / (m.dryMassKg + m.propellantKg - usedKg)), 4)
  for (let k = 0; k < 2500; k++) plant.step(closed, 0.004, calm)
  const coasted = plant.snapshot()
  expect(coasted.velocityMps[0]).toBeCloseTo(pushed.velocityMps[0], 9)
  expect(coasted.positionM[0] - pushed.positionM[0]).toBeCloseTo(10 * pushed.velocityMps[0], 6)
  expect(coasted.details.propellantKg).toBeCloseTo(Number(pushed.details.propellantKg), 9)
  expect(Object.is(coasted.positionM[2], 0)).toBe(true)
})

test('thrust fades below the regulator pressure and stops with the gas', () => {
  const speedAfter = (propellantKg: number) => {
    const plant = createSpacecraftPlant({ propellantKg })
    for (let k = 0; k < 250; k++) plant.step(open(0, 1), 0.004, calm)
    return plant.snapshot()
  }
  const regulated = spacecraftPropellantKg(spacecraftModel.regulatorPa)
  expect(spacecraftTankPressurePa(regulated)).toBeCloseTo(spacecraftModel.regulatorPa, 3)
  expect(speedAfter(regulated / 2).velocityMps[0]).toBeLessThan(speedAfter(0.2).velocityMps[0] * 0.55)
  expect(speedAfter(0).velocityMps[0]).toBe(0)
  expect(Number(speedAfter(regulated / 100).details.propellantKg)).toBeGreaterThanOrEqual(0)
  const plant = createSpacecraftPlant()
  expect(() => plant.step(closed, 0.02, calm)).toThrow()
  expect(() => plant.step(closed, 0.004, { ...calm, windMps: [Number.NaN, 0, 0] })).toThrow()
  for (const options of [{ propellantKg: 1 }, { propellantKg: -1 }, { stuckOpen: 8 }, { stuckClosed: 1.5 }, { floorSlopeMps2: [1, 0] as [number, number] }, { failsAtS: -1 }]) expect(() => createSpacecraftPlant(options)).toThrow()
})

test('allocation keeps heading control when the push alone would use every thruster', () => {
  const { thrustN, armM } = spacecraftModel
  expect(allocateSpacecraft(thrustN, 0, 0)).toEqual([0.5, 0.5, 0, 0])
  const both = allocateSpacecraft(100, 0, 0.5 * 4 * armM * thrustN)
  expect(both[0]! - both[1]!).toBeCloseTo(1, 12)
  expect(both[0]).toBeCloseTo(1, 12)
  for (const duty of allocateSpacecraft(-100, 100, -100)) expect(Math.abs(duty)).toBeLessThanOrEqual(1)
})

test('spacecraft measurements are bounded and qualified against the estimate reference and receipt epoch', () => {
  const m = spacecraftContext().measurement!
  expect(qualifySpacecraftMeasurement(m, 1000, m.reference).values.supplyValveOpen).toBe(false)
  expect(() => qualifySpacecraftMeasurement(null, 1000, m.reference)).toThrow('spacecraft-sensor-invalid')
  expect(() => qualifySpacecraftMeasurement(m, 1000, '2:0,0,0,0,0')).toThrow('spacecraft-sensor-invalid')
  expect(() => qualifySpacecraftMeasurement(m, 980, m.reference)).toThrow()
  expect(() => qualifySpacecraftMeasurement(m, 1080, m.reference)).toThrow()
  for (const values of [{ tankPressurePa: Number.NaN }, { tankPressurePa: -1 }, { rateRadS: [0, 0] }, { stopped: 1 }]) expect(() => qualifySpacecraftMeasurement({ ...m, values: { ...m.values, ...values } as never }, 1000, m.reference)).toThrow()
  const moving = createSpacecraftPlant()
  for (let k = 0; k < 250; k++) moving.step(open(0, 1), 0.004, calm)
  const rendered = renderSpacecraftMeasurement(moving.snapshot(), 0, m.reference, 1)
  expect(rendered.receivedAtMs).toBe(40)
  expect(rendered.values.stopped).toBe(false)
  expect(rendered.values.onSurface).toBe(true)
})

test('control opens whole valves toward the target and latches replay, clock, envelope and epoch faults', () => {
  const disabled = createSpacecraftController().step({ ...spacecraftContext(), enabled: false })
  expect(disabled).toMatchObject({ inhibited: true, reason: 'spacecraft-authority-inhibited', actuators: closed })

  const controller = createSpacecraftController(), used = new Set<number>()
  for (let at = 1000; at < 1400; at += 20) {
    const output = controller.step(spacecraftContext(at))
    expect(output).toMatchObject({ inhibited: false, reason: 'spacecraft-thruster-track', physicalFlightEnabled: false, boardOutputsInhibited: true })
    expect(() => validateSpacecraftActuators(output.actuators)).not.toThrow()
    output.actuators.slice(0, 8).forEach((valve, i) => { if (valve) used.add(i) })
  }
  // Facing north toward a target due north: only the two forward thrusters fire.
  expect([...used].sort()).toEqual([0, 1])
  const replayed = spacecraftContext(1400)
  replayed.measurement = { ...replayed.measurement!, sequence: 50 }
  expect(controller.step(replayed).reason).toBe('spacecraft-sensor-replay')
  expect(controller.step(spacecraftContext(1420))).toMatchObject({ inhibited: true, reason: 'spacecraft-sensor-replay', actuators: closed })

  const gap = createSpacecraftController()
  gap.step(spacecraftContext(1000))
  expect(gap.step(spacecraftContext(1100)).reason).toBe('spacecraft-control-clock-gap')
  const stale = spacecraftContext()
  stale.estimate.attitude!.capturedAtMs = 900
  expect(createSpacecraftController().step(stale).reason).toBe('spacecraft-estimate-epoch')
  const fast = spacecraftContext()
  fast.estimate.localPosition!.velocityMps[1] = spacecraftControl.maximumSpeedMps + 0.01
  expect(createSpacecraftController().step(fast).reason).toBe('spacecraft-operating-envelope')
})

test('the controller brakes on its gas reserve and only then gives up', () => {
  const moving = spacecraftContext(), low = spacecraftTankPressurePa(spacecraftStoppingKg(0.2, 0) * 0.8)
  moving.estimate.localPosition!.velocityMps[0] = 0.2
  moving.measurement!.values.tankPressurePa = low
  const controller = createSpacecraftController(), braking = controller.step(moving)
  expect(braking).toMatchObject({ inhibited: false, reason: 'spacecraft-reserve-braking' })
  const rested = spacecraftContext(1020)
  rested.measurement!.values.tankPressurePa = low
  expect(controller.step(rested)).toMatchObject({ inhibited: true, reason: 'spacecraft-propellant-reserve', actuators: closed })
  const empty = spacecraftContext()
  empty.estimate.localPosition!.velocityMps[0] = 0.2
  empty.measurement!.values.tankPressurePa = 0
  expect(createSpacecraftController().step(empty).reason).toBe('spacecraft-propellant-reserve')
})

test('spacecraft missions stop instead of landing and keep their energy reserve', () => {
  const profile = createSpacecraftProfile(), { plan, requiredWh } = validateVehicleMission(profile.mission)
  expect(plan.tasks.map(t => t.kind)).toEqual(['start', 'waypoint', 'loiter', 'waypoint', 'stop'])
  expect(requiredWh).toBeLessThan(plan.power.availableWh * (1 - plan.power.reservePercent / 100))
  for (const kind of ['takeoff', 'land'] as const) {
    const changed = structuredClone(profile.mission)
    changed.tasks[4] = { id: 'stop', kind, positionM: [0, 0, 0], acceptanceM: 0.15, maxArrivalSpeedMps: 0.06, settleMs: 0, timeoutMs: 10000, next: 'start' }
    expect(() => validateVehicleMission(changed)).toThrow()
  }
  expect(() => createSpacecraftProfile('orbit' as never)).toThrow()
  expect(() => profile.faults('orbit', 1000)).toThrow()
})

test('the modeled runtime finishes the route or stops it for the declared reason in every scenario', () => {
  const expected: Partial<Record<SpacecraftScenario, { status: 'blocked' | 'host-lost', fault: string }>> = {
    'thruster-open': { status: 'blocked', fault: 'spacecraft-propellant-reserve' },
    'low-propellant': { status: 'blocked', fault: 'spacecraft-propellant-reserve' },
    'position-loss': { status: 'blocked', fault: 'estimator-loss' },
    'sensor-loss': { status: 'blocked', fault: 'spacecraft-sensor-invalid' },
    'host-loss': { status: 'host-lost', fault: 'output-lease-expired' },
    'rc-override': { status: 'blocked', fault: 'authority-revoked' },
    'kill': { status: 'blocked', fault: 'authority-revoked' },
  }
  for (const scenario of spacecraftScenarios) {
    const run = runVehicleSimulation(createSpacecraftProfile(scenario), { scenario, seconds: 120, neutralTailMs: 4000 }), last = run.path.at(-1)!
    const tail = Math.hypot(...run.finalTruthPositionM.map((n, i) => n - last.truthPositionM[i]!))
    if (spacecraftCompletingScenarios.includes(scenario)) {
      expect({ scenario, status: run.status, fault: run.fault }).toEqual({ scenario, status: 'completed', fault: null })
      expect(Math.hypot(...last.truthPositionM)).toBeLessThan(0.2)
    }
    else {
      expect({ scenario, status: run.status, fault: run.fault }).toEqual({ scenario, ...expected[scenario]! })
      if (run.status === 'blocked') expect(last.actuators).toEqual(closed)
      // Running low on gas ends at rest. Losing control while moving does not: it keeps coasting.
      if (run.fault === 'spacecraft-propellant-reserve') expect(tail).toBeLessThan(0.15)
      else expect(tail).toBeGreaterThan(0.8)
    }
  }
}, 120000)

test('the mission workspace offers the spacecraft with declared assumptions', () => {
  expect(missionWorkspaceProfiles).toContain('spacecraft')
  const definition = getMissionWorkspaceDefinition('spacecraft', 'thruster-closed')
  expect(definition.scenarios).toEqual([...spacecraftScenarios])
  expect(definition.assumptions).toContain('not an orbit')
  expect(definition.budget.requiredWh).toBeLessThanOrEqual(definition.budget.usableWh)
  expect(() => getMissionWorkspaceDefinition('spacecraft', 'orbit')).toThrow()
  const run = runMissionWorkspace('spacecraft', 'kill')
  expect(run).toMatchObject({ status: 'blocked', fault: 'authority-revoked', boardNeutral: true, physicalActuationEnabled: false })
}, 60000)
