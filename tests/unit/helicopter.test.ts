import { expect, test } from 'bun:test'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import { createHelicopterProfile, helicopterCompletingScenarios, helicopterScenarios } from '../../resources/functions/drone/vehicles/helicopter'
import { createHelicopterController, helicopterControl } from '../../resources/functions/drone/vehicles/helicopter/controller'
import { bladeElementRotor, collectiveForThrust, createHelicopterPlant, helicopterModel, validateHelicopterActuators } from '../../resources/functions/drone/vehicles/helicopter/plant'
import { qualifyHelicopterMeasurement } from '../../resources/functions/drone/vehicles/helicopter/sensors'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { getMissionWorkspaceDefinition, missionWorkspaceProfiles } from '../../resources/functions/drone/vehicles/workspace'
import { validateVehicleMission } from '../../resources/functions/drone/missions/vehicle'
import { helicopterContext } from '../fixtures/helicopter/context'

const calm = { windMps: [0, 0, 0] as SensorVector, currentMps: [0, 0, 0] as SensorVector }
const m = helicopterModel, weight = m.massKg * m.gravityMps2, omega = m.nominalRotorSpeedRadS

test('blade element momentum rotor matches hover momentum theory and its inverse', () => {
  const pitch = collectiveForThrust(weight, omega, 0, 0)
  const hover = bladeElementRotor(pitch, omega, m.rotorRadiusM, m.rotorSolidity, 0, 0)
  expect(hover.thrustN).toBeCloseTo(weight, 6)
  // Hover inflow ratio is sqrt(C_T / 2) by momentum theory.
  const tip = omega * m.rotorRadiusM, ct = weight / (m.airDensityKgM3 * Math.PI * m.rotorRadiusM ** 2 * tip * tip)
  expect(hover.inflowRatio).toBeCloseTo(Math.sqrt(ct / 2), 8)
  // Torque is induced plus profile: lambda C_T + sigma Cd0 / 8, times rho A (Omega R)^2 R.
  expect(hover.torqueNm).toBeCloseTo((hover.inflowRatio * ct + m.rotorSolidity * m.profileDragCoefficient / 8) * m.airDensityKgM3 * Math.PI * m.rotorRadiusM ** 2 * tip * tip * m.rotorRadiusM, 8)
  expect(pitch).toBeGreaterThan(0.08)
  expect(pitch).toBeLessThan(0.1)
  // Climb needs more pitch and power; translational lift needs less pitch at the same thrust.
  const climb = collectiveForThrust(weight, omega, 2, 0), cruise = collectiveForThrust(weight, omega, 0, 8)
  expect(climb).toBeGreaterThan(pitch)
  expect(bladeElementRotor(climb, omega, m.rotorRadiusM, m.rotorSolidity, 2, 0).torqueNm).toBeGreaterThan(hover.torqueNm)
  expect(cruise).toBeLessThan(pitch)
  expect(bladeElementRotor(cruise, omega, m.rotorRadiusM, m.rotorSolidity, 0, 8).thrustN).toBeCloseTo(weight, 6)
  // Descending into the wake stays finite and continuous rather than oscillating.
  const descent = [-1, -2, -3, -4, -5].map(v => bladeElementRotor(pitch, omega, m.rotorRadiusM, m.rotorSolidity, v, 0).thrustN)
  expect(descent.every(Number.isFinite)).toBe(true)
  expect(bladeElementRotor(pitch, 0, m.rotorRadiusM, m.rotorSolidity, 0, 0).thrustN).toBe(0)
  expect(() => bladeElementRotor(Number.NaN, omega, m.rotorRadiusM, m.rotorSolidity, 0, 0)).toThrow()
})

test('rotor speed, flapping and the tail rotor respond with the declared physics', () => {
  const pitch = collectiveForThrust(weight, omega, 0, 0)
  // Without motor torque, rotor drag decelerates the rotor at Q / I_r.
  const coast = createHelicopterPlant({ positionM: [0, 0, -10], rotorSpeedRadS: omega })
  const drag = bladeElementRotor(0, omega, m.rotorRadiusM, m.rotorSolidity, 0, 0).torqueNm + bladeElementRotor(0, omega * m.tailGearRatio, m.tailRadiusM, m.tailSolidity, 0, 0).torqueNm * m.tailGearRatio
  const coasting = coast.step([0, 0, 0, 0, 0], 0.004, calm)
  expect(Number(coasting.details.rotorSpeedRadS)).toBeCloseTo(omega - 0.004 * drag / m.rotorInertiaKgM2, 6)
  // Forward cyclic tilts the disk forward and pitches the nose down; right cyclic rolls right.
  const forward = createHelicopterPlant({ positionM: [0, 0, -10], rotorSpeedRadS: omega }), right = createHelicopterPlant({ positionM: [0, 0, -10], rotorSpeedRadS: omega })
  let f = forward.snapshot(), r = right.snapshot()
  for (let k = 0; k < 25; k++) { f = forward.step([pitch, 0.02, 0, 0.1, 0.35], 0.004, calm); r = right.step([pitch, 0, 0.02, 0.1, 0.35], 0.004, calm) }
  expect(Number(f.details.diskForwardRad)).toBeGreaterThan(0.01)
  expect(f.angularRateRadS[1]).toBeLessThan(-0.05)
  expect(Number(r.details.diskRightRad)).toBeGreaterThan(0.01)
  expect(r.angularRateRadS[0]).toBeGreaterThan(0.05)
  // The motor reaction yaws the nose right; tail pitch opposes it.
  const reaction = createHelicopterPlant({ positionM: [0, 0, -10], rotorSpeedRadS: omega }).step([pitch, 0, 0, 0, 0.4], 0.004, calm)
  expect(reaction.angularRateRadS[2]).toBeGreaterThan(0)
  const tail = createHelicopterPlant({ positionM: [0, 0, -10], rotorSpeedRadS: omega })
  let t = tail.snapshot()
  for (let k = 0; k < 50; k++) t = tail.step([pitch, 0, 0, 0.3, 0], 0.004, calm)
  expect(Number(t.details.tailThrustN)).toBeGreaterThan(0)
  expect(t.angularRateRadS[2]).toBeLessThan(0)
  // The power limit caps motor torque at P / Omega.
  const limited = createHelicopterPlant({ positionM: [0, 0, -10], rotorSpeedRadS: omega, motorPowerW: () => 150 }).step([pitch, 0, 0, 0, 1], 0.004, calm)
  expect(Number(limited.details.motorTorqueNm)).toBeCloseTo(150 / omega, 9)
  expect(() => validateHelicopterActuators([0.3, 0, 0, 0, 0])).toThrow()
  expect(() => validateHelicopterActuators([0, 0, 0, 0, 1.2])).toThrow()
  expect(() => coast.step([0, 0, 0, 0, 0], 0.02, calm)).toThrow()
})

test('helicopter measurements are bounded and qualified against the reference and receipt epoch', () => {
  const context = helicopterContext(), measurement = context.measurement!
  expect(qualifyHelicopterMeasurement(measurement, 1000, measurement.reference).values.rotorSpeedRadS).toBe(150)
  expect(() => qualifyHelicopterMeasurement(measurement, 1000, '2:0,0,0,0,0')).toThrow('helicopter-sensor-invalid')
  expect(() => qualifyHelicopterMeasurement(measurement, 1101, measurement.reference)).toThrow()
  expect(() => qualifyHelicopterMeasurement({ ...measurement, values: { ...measurement.values, rotorSpeedRadS: -1 } }, 1000, measurement.reference)).toThrow()
})

test('helicopter control requires fresh rates, tracks with cyclic and latches rotor speed, replay and clock faults', () => {
  const disabled = createHelicopterController().step({ ...helicopterContext(), enabled: false })
  expect(disabled.reason).toBe('helicopter-authority-inhibited')
  const noRate = helicopterContext()
  noRate.controlRate = null
  expect(createHelicopterController().step(noRate).reason).toBe('helicopter-rate-unavailable')

  const controller = createHelicopterController(), output = controller.step(helicopterContext(1000))
  expect(output.inhibited).toBe(false)
  expect(output.reason).toBe('helicopter-cyclic-track')
  expect(() => validateHelicopterActuators(output.actuators)).not.toThrow()
  // Accelerating north toward the target needs the nose down: forward cyclic.
  expect(output.actuators[1]).toBeGreaterThan(0)
  expect(output.actuators[0]).toBeGreaterThan(0.05)
  expect(output.actuators[3]).toBeGreaterThan(0)
  expect(output.physicalFlightEnabled).toBe(false)

  const replayed = helicopterContext(1020)
  replayed.measurement = { ...replayed.measurement!, sequence: 50, values: { ...replayed.measurement!.values, motorTorqueNm: 1 } }
  expect(controller.step(replayed).reason).toBe('helicopter-sensor-replay')

  // Airborne below the rotor speed band latches.
  const drooped = createHelicopterController()
  drooped.step(helicopterContext(1000))
  const slow = helicopterContext(1020, createHelicopterPlant({ positionM: [0, 0, -5], rotorSpeedRadS: omega * (helicopterControl.rotorSpeedBand[0] - 0.02) }).snapshot())
  const latched = drooped.step(slow)
  expect(latched.reason).toBe('helicopter-rotor-speed')
  expect(latched.actuators).toEqual([0, 0, 0, 0, 0])
  expect(drooped.step(helicopterContext(1040)).reason).toBe('helicopter-rotor-speed')

  // On the ground the controller spools at flat pitch before any lift.
  const grounded = helicopterContext(1000, createHelicopterPlant({ rotorSpeedRadS: 0 }).snapshot())
  grounded.mission = { ...grounded.mission, taskId: 'ascend', taskKind: 'takeoff', targetM: [0, 0, -5] }
  const spool = createHelicopterController().step(grounded)
  expect(spool.reason).toBe('helicopter-rotor-spool')
  expect(spool.actuators[0]).toBe(helicopterControl.flatPitchRad)
  expect(spool.actuators[4]).toBeGreaterThan(0)

  const gap = createHelicopterController()
  gap.step(helicopterContext(1000))
  expect(gap.step(helicopterContext(1100)).reason).toBe('helicopter-control-clock-gap')
})

test('helicopter missions take off and land, never stop in the air, and keep their energy reserve', () => {
  const profile = createHelicopterProfile()
  const { plan, worstCaseMs, requiredWh } = validateVehicleMission(profile.mission)
  expect(plan.tasks.map(t => t.kind)).toEqual(['start', 'takeoff', 'waypoint', 'waypoint', 'land'])
  expect(worstCaseMs).toBeGreaterThanOrEqual(115000)
  expect(worstCaseMs).toBeLessThan(116000)
  expect(requiredWh).toBeLessThan(plan.power.availableWh * (1 - plan.power.reservePercent / 100))
  const stop = structuredClone(profile.mission)
  stop.tasks[4] = { id: 'land', kind: 'stop', positionM: [0, 0, 0], acceptanceM: 1, maxArrivalSpeedMps: 0.4, settleMs: 0, timeoutMs: 10000 }
  expect(() => validateVehicleMission(stop)).toThrow()
  expect(() => createHelicopterProfile('tail-rotor-failure' as never)).toThrow()
  expect(profile.faults('crosswind', 1000).windMps).toEqual([0, 3, 0])
})

test('the modeled runtime flies, droops and lands, and stops every fault scenario', () => {
  const expected: Record<string, { status: 'blocked' | 'host-lost', fault: string }> = {
    'power-limit': { status: 'blocked', fault: 'helicopter-rotor-speed' },
    'rotor-sensor-loss': { status: 'blocked', fault: 'helicopter-sensor-invalid' },
    'position-loss': { status: 'blocked', fault: 'estimator-loss' },
    'host-loss': { status: 'host-lost', fault: 'output-lease-expired' },
    'rc-override': { status: 'blocked', fault: 'authority-revoked' },
    'kill': { status: 'blocked', fault: 'authority-revoked' },
    'power-loss': { status: 'blocked', fault: 'helicopter-rotor-speed' },
    // Touchdown is covered in helicopter-autorotation.test.ts; the impact step ends the run here.
    'autorotation': { status: 'blocked', fault: 'helicopter-autorotation-landed' },
  }
  for (const scenario of helicopterScenarios) {
    const run = runVehicleSimulation(createHelicopterProfile(scenario), { scenario, seconds: 120 })
    const last = run.path.at(-1)!
    const airborne = run.path.filter(r => r.measurement && r.measurement.values.onSurface === false).map(r => Number(r.measurement!.values.rotorSpeedRadS))
    if (helicopterCompletingScenarios.includes(scenario)) {
      expect({ scenario, status: run.status, fault: run.fault }).toEqual({ scenario, status: 'completed', fault: null })
      expect(Math.hypot(last.truthPositionM[0], last.truthPositionM[1])).toBeLessThan(0.5)
      expect(last.truthPositionM[2]).toBe(0)
      expect(-Math.min(...run.path.map(r => r.truthPositionM[2]))).toBeLessThan(9)
      // The governor holds rotor speed unless power runs short, when the rotor droops but stays in band.
      if (scenario === 'power-droop') {
        expect(Math.min(...airborne)).toBeLessThan(0.9 * omega)
        expect(Math.min(...airborne)).toBeGreaterThan(helicopterControl.rotorSpeedBand[0] * omega)
      }
      else expect(Math.min(...airborne)).toBeGreaterThan(0.98 * omega)
    }
    else {
      expect({ scenario, status: run.status, fault: run.fault }).toEqual({ scenario, ...expected[scenario]! })
      if (run.status === 'blocked') expect(last.actuators).toEqual([0, 0, 0, 0, 0])
    }
  }
}, 120000)

test('the mission workspace offers the helicopter with declared assumptions', () => {
  expect(missionWorkspaceProfiles).toContain('helicopter')
  const definition = getMissionWorkspaceDefinition('helicopter', 'crosswind')
  expect(definition.scenarios).toEqual([...helicopterScenarios])
  expect(definition.tasks.some(t => t.kind === 'takeoff')).toBe(true)
  expect(() => getMissionWorkspaceDefinition('helicopter', 'tail-rotor-failure')).toThrow()
})
