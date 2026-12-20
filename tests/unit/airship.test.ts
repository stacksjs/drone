import { expect, test } from 'bun:test'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import { airshipCompletingScenarios, airshipScenarios, createAirshipProfile } from '../../resources/functions/drone/vehicles/airship'
import { createAirshipController } from '../../resources/functions/drone/vehicles/airship/controller'
import { airshipEnvelope, airshipHeliumMassKg, airshipModel, airshipPropulsion, createAirshipPlant, isaAtmosphere, validateAirshipActuators } from '../../resources/functions/drone/vehicles/airship/plant'
import { airshipEnvelopeLimits, qualifyAirshipMeasurement, renderAirshipMeasurement } from '../../resources/functions/drone/vehicles/airship/sensors'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { getMissionWorkspaceDefinition, missionWorkspaceProfiles } from '../../resources/functions/drone/vehicles/workspace'
import { validateVehicleMission } from '../../resources/functions/drone/missions/vehicle'
import { airshipContext } from '../fixtures/airship/context'

const calm = { windMps: [0, 0, 0] as SensorVector, currentMps: [0, 0, 0] as SensorVector }
const pitch = (q: number[]) => Math.asin(2 * (q[0]! * q[2]! - q[3]! * q[1]!))


test('envelope volume balances ideal gas pressure against elastic stress, so buoyancy follows height and superheat', () => {
  const sea = isaAtmosphere(0)
  expect(sea.densityKgM3).toBeCloseTo(1.225, 3)
  expect(sea.temperatureK).toBe(288.15)
  const air = isaAtmosphere(airshipModel.originEllipsoidHeightM), reference = airshipEnvelope(air, air.temperatureK)
  expect(reference.volumeM3).toBeCloseTo(airshipModel.envelopeVolumeM3, 9)
  expect(reference.differentialPressurePa).toBeCloseTo(airshipModel.referencePressurePa, 6)
  // Trimmed slightly heavy, as airships are flown, by an independent weight minus displaced air sum.
  expect(reference.heavinessN).toBeCloseTo((airshipModel.structureMassKg + airshipHeliumMassKg - air.densityKgM3 * reference.volumeM3) * airshipModel.gravityMps2, 9)
  expect(reference.heavinessN).toBeGreaterThan(0.3)
  expect(reference.heavinessN).toBeLessThan(0.6)
  for (const [height, superheat] of [[100, 0], [150, 0], [100, 10], [400, 20]] as const) {
    const ambient = isaAtmosphere(height), helium = ambient.temperatureK + superheat, e = airshipEnvelope(ambient, helium)
    // (p_air + dP) V = m R T must hold for the solved volume.
    expect((ambient.pressurePa + e.differentialPressurePa) * e.volumeM3 / (airshipHeliumMassKg * airshipModel.heliumGasConstant * helium)).toBeCloseTo(1, 12)
  }
  const climbed = airshipEnvelope(isaAtmosphere(150), isaAtmosphere(150).temperatureK)
  expect(climbed.volumeM3).toBeGreaterThan(reference.volumeM3)
  expect(climbed.differentialPressurePa).toBeGreaterThan(reference.differentialPressurePa)
  const heated = airshipEnvelope(air, air.temperatureK + 10)
  expect(heated.heavinessN).toBeLessThan(0)
  expect(heated.differentialPressurePa).toBeGreaterThan(800)
  expect(() => isaAtmosphere(12000)).toThrow()
  expect(() => airshipEnvelope(air, 100)).toThrow()
})

test('propeller vectoring, differential thrust and the stern thruster produce their declared forces and moments', () => {
  const forward = airshipPropulsion(2, 2, 0, 0)
  expect(forward.forceN).toEqual([4, 0, 0])
  expect(forward.torqueNm[0]).toBeCloseTo(0, 12)
  expect(forward.torqueNm[1]).toBeCloseTo(2 * 2 * airshipModel.propellerArmM[2], 12)
  expect(forward.torqueNm[2]).toBeCloseTo(0, 12)
  // More port thrust yaws the nose right, positive about NED down.
  expect(airshipPropulsion(2, -2, 0, 0).torqueNm[2]).toBeCloseTo(4 * airshipModel.propellerArmM[1], 12)
  const up = airshipPropulsion(1.5, 1.5, Math.PI / 2, 0)
  expect(up.forceN[0]).toBeCloseTo(0, 12)
  expect(up.forceN[2]).toBeCloseTo(-3, 12)
  const stern = airshipPropulsion(0, 0, 0, 1)
  expect(stern.forceN).toEqual([0, 1, 0])
  expect(stern.torqueNm[2]).toBeCloseTo(-airshipModel.sternArmM, 12)
  expect(() => validateAirshipActuators([6, 0, 0, 0])).toThrow()
  expect(() => validateAirshipActuators([0, 0, 2, 0])).toThrow()
  expect(() => validateAirshipActuators([0, 0, 0, 0])).not.toThrow()
})

test('the hull sinks at its effective heave mass, the pendulum restores pitch and the fins weathercock it into the airflow', () => {
  // The helium starts at ambient temperature 10 m above the origin.
  const air = isaAtmosphere(airshipModel.originEllipsoidHeightM), aloft = isaAtmosphere(airshipModel.originEllipsoidHeightM + 10), e = airshipEnvelope(aloft, aloft.temperatureK)
  const heaveMass = airshipModel.structureMassKg + airshipHeliumMassKg + airshipModel.addedMassCoefficients[1] * air.densityKgM3 * airshipModel.envelopeVolumeM3
  const drift = createAirshipPlant({ positionM: [0, 0, -10] }).step([0, 0, 0, 0], 0.004, calm)
  expect(drift.accelerationMps2[2]).toBeCloseTo(e.heavinessN / heaveMass, 5)
  expect(drift.onSurface).toBe(false)

  const swing = createAirshipPlant({ positionM: [0, 0, -20] }), pitches: number[] = []
  for (let k = 0; k < 250; k++) swing.step([3, 3, 0, 0], 0.004, calm)
  for (let k = 0; k < 7500; k++) pitches.push(pitch(swing.step([0, 0, 0, 0], 0.004, calm).quaternionWxyz))
  const peak = Math.max(...pitches.map(Math.abs)), tail = Math.max(...pitches.slice(-1250).map(Math.abs))
  expect(peak).toBeGreaterThan(0.05)
  expect(tail).toBeLessThan(peak / 3)

  // Cruise, kick the heading with the stern thruster, then hold thrust: yaw rate and sideslip die out.
  const cruise = createAirshipPlant({ positionM: [0, 0, -20] })
  for (let k = 0; k < 2500; k++) cruise.step([2, 2, 0.2, 0], 0.004, calm)
  for (let k = 0; k < 250; k++) cruise.step([2, 2, 0.2, 1.5], 0.004, calm)
  let state = cruise.snapshot()
  const kicked = Math.abs(state.angularRateRadS[2])
  expect(kicked).toBeGreaterThan(0.05)
  for (let k = 0; k < 5000; k++) state = cruise.step([2, 2, 0.2, 0], 0.004, calm)
  expect(Math.abs(state.angularRateRadS[2])).toBeLessThan(kicked / 10)
  expect(Math.abs(Number(state.details.swayAirspeedMps))).toBeLessThan(0.05)
  expect(Math.hypot(state.velocityMps[0], state.velocityMps[1])).toBeGreaterThan(1)

  const plant = createAirshipPlant()
  const copy = plant.snapshot(); copy.positionM[0] = 99
  expect(plant.snapshot().positionM[0]).toBe(0)
  expect(() => plant.step([0, 0, 0, 0], 0.02, calm)).toThrow()
  expect(() => plant.step([0, 0, 0, 0], 0.004, { ...calm, windMps: [30, 0, 0] })).toThrow()
})

test('airship measurements are bounded and qualified against the estimate reference and receipt epoch', () => {
  const context = airshipContext(), m = context.measurement!
  const reference = m.reference
  const aloft = isaAtmosphere(airshipModel.originEllipsoidHeightM + 10)
  expect(qualifyAirshipMeasurement(m, 1000, reference).values.envelopePressurePa).toBe(Math.round(airshipEnvelope(aloft, aloft.temperatureK).differentialPressurePa))
  expect(() => qualifyAirshipMeasurement(m, 1000, '2:0,0,0,0,0')).toThrow('airship-sensor-invalid')
  expect(() => qualifyAirshipMeasurement(m, 960, reference)).toThrow()
  expect(() => qualifyAirshipMeasurement(m, 1100, reference)).toThrow()
  expect(() => qualifyAirshipMeasurement({ ...m, values: { ...m.values, heliumTemperatureK: 500 } }, 1000, reference)).toThrow()
  expect(() => qualifyAirshipMeasurement({ ...m, values: { ...m.values, swayAirspeedMps: Number.NaN } }, 1000, reference)).toThrow()
  const rendered = renderAirshipMeasurement(createAirshipPlant().snapshot(), 0, reference, 1)
  expect(rendered.receivedAtMs).toBe(40)
  expect(rendered.values.onSurface).toBe(true)
})

test('airship control inhibits without authority, vectors toward the target and latches envelope, replay and clock faults', () => {
  const disabled = createAirshipController().step({ ...airshipContext(), enabled: false })
  expect(disabled.inhibited).toBe(true)
  expect(disabled.reason).toBe('airship-authority-inhibited')

  const controller = createAirshipController(), first = controller.step(airshipContext(1000))
  expect(first.inhibited).toBe(false)
  expect(first.reason).toBe('airship-vectored-track')
  expect(() => validateAirshipActuators(first.actuators)).not.toThrow()
  // Heading north at rest toward a target 30 m north: forward thrust, equal on both sides.
  expect(first.actuators[0]! + first.actuators[1]!).toBeGreaterThan(0)
  expect(first.actuators[0]).toBeCloseTo(first.actuators[1]!, 9)
  expect(first.physicalFlightEnabled).toBe(false)
  expect(first.boardOutputsInhibited).toBe(true)

  const replayed = airshipContext(1020)
  replayed.measurement = { ...replayed.measurement!, sequence: 50, values: { ...replayed.measurement!.values, ambientTemperatureK: 287 } }
  expect(controller.step(replayed).reason).toBe('airship-sensor-replay')
  expect(controller.step(airshipContext(1040)).reason).toBe('airship-sensor-replay')

  const overpressure = createAirshipController(), stressed = airshipContext()
  stressed.measurement = { ...stressed.measurement!, values: { ...stressed.measurement!.values, envelopePressurePa: airshipEnvelopeLimits.maximumPa + 1 } }
  const latched = overpressure.step(stressed)
  expect(latched.inhibited).toBe(true)
  expect(latched.reason).toBe('airship-envelope-pressure')
  expect(latched.actuators).toEqual([0, 0, 0, 0])
  expect(overpressure.step(airshipContext(1020)).reason).toBe('airship-envelope-pressure')

  const slack = createAirshipController(), limp = airshipContext()
  limp.measurement = { ...limp.measurement!, values: { ...limp.measurement!.values, envelopePressurePa: airshipEnvelopeLimits.minimumPa - 1 } }
  expect(slack.step(limp).reason).toBe('airship-envelope-pressure')

  const gap = createAirshipController()
  gap.step(airshipContext(1000))
  expect(gap.step(airshipContext(1100)).reason).toBe('airship-control-clock-gap')

  const stale = airshipContext(1000)
  stale.estimate.attitude!.capturedAtMs = 900
  expect(createAirshipController().step(stale).reason).toBe('airship-estimate-epoch')
})

test('airship missions take off and land, never stop in the air, and keep their energy reserve', () => {
  const profile = createAirshipProfile()
  const { plan, worstCaseMs, requiredWh } = validateVehicleMission(profile.mission)
  expect(plan.tasks.map(t => t.kind)).toEqual(['start', 'takeoff', 'waypoint', 'waypoint', 'land'])
  expect(worstCaseMs).toBeLessThanOrEqual(180000)
  expect(requiredWh).toBeLessThan(plan.power.availableWh * (1 - plan.power.reservePercent / 100))
  const stop = structuredClone(profile.mission)
  stop.tasks[4] = { id: 'land', kind: 'stop', positionM: [0, 0, 0], acceptanceM: 1, maxArrivalSpeedMps: 0.4, settleMs: 0, timeoutMs: 10000 }
  expect(() => validateVehicleMission(stop)).toThrow()
  expect(() => createAirshipProfile('storm' as never)).toThrow()
  expect(() => profile.faults('storm', 1000)).toThrow()
  expect(profile.faults('headwind', 1000).windMps).toEqual([-1.2, 0, 0])
  expect(profile.faults('gust', 20000).windMps).toEqual([0, 2.5, 0])
  expect(profile.faults('gust', 30000).windMps).toEqual([0, 0, 0])
})

test('the modeled runtime lands wind and superheat missions at the origin and stops every fault scenario', () => {
  const expected: Record<string, { status: 'blocked' | 'host-lost', fault: string }> = {
    'overpressure': { status: 'blocked', fault: 'airship-envelope-pressure' },
    'position-loss': { status: 'blocked', fault: 'estimator-loss' },
    'sensor-loss': { status: 'blocked', fault: 'airship-sensor-invalid' },
    'host-loss': { status: 'host-lost', fault: 'output-lease-expired' },
    'rc-override': { status: 'blocked', fault: 'authority-revoked' },
    'kill': { status: 'blocked', fault: 'authority-revoked' },
  }
  for (const scenario of airshipScenarios) {
    const run = runVehicleSimulation(createAirshipProfile(scenario), { scenario, seconds: 180 })
    const last = run.path.at(-1)!, pressures = run.path.filter(r => r.measurement).map(r => Number(r.measurement!.values.envelopePressurePa))
    if (airshipCompletingScenarios.includes(scenario)) {
      expect({ scenario, status: run.status, fault: run.fault }).toEqual({ scenario, status: 'completed', fault: null })
      expect(Math.hypot(last.truthPositionM[0], last.truthPositionM[1])).toBeLessThan(2.5)
      expect(last.truthPositionM[2]).toBe(0)
      expect(Math.max(...pressures)).toBeLessThan(airshipEnvelopeLimits.maximumPa)
      expect(Math.min(...run.path.map(r => r.truthPositionM[2]))).toBeGreaterThan(-14)
      if (scenario === 'superheat') expect(Math.max(...pressures)).toBeGreaterThan(800)
      if (scenario === 'gust') expect(Math.max(...run.path.filter(r => r.mission.taskId === 'north').map(r => Math.abs(r.truthPositionM[1])))).toBeLessThan(6)
    }
    else {
      expect({ scenario, status: run.status, fault: run.fault }).toEqual({ scenario, ...expected[scenario]! })
      if (run.status === 'blocked') expect(last.actuators).toEqual([0, 0, 0, 0])
    }
  }
}, 120000)

test('the mission workspace offers the airship with declared assumptions', () => {
  expect(missionWorkspaceProfiles).toContain('airship')
  const definition = getMissionWorkspaceDefinition('airship', 'gust')
  expect(definition.version).toBe(2)
  expect(definition.scenarios).toEqual([...airshipScenarios])
  expect(definition.tasks.some(t => t.kind === 'land')).toBe(true)
  expect(definition.budget.requiredWh).toBeLessThanOrEqual(definition.budget.usableWh)
  expect(() => getMissionWorkspaceDefinition('airship', 'storm')).toThrow()
})
