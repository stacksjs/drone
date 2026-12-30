import { expect, test } from 'bun:test'
import { bladeElementRotor, createHelicopterController, createHelicopterPlant, createHelicopterProfile, empiricalInducedRatio, helicopterAutorotation, helicopterModel } from '../../resources/functions/drone/vehicles/helicopter'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

const m = helicopterModel, omega = m.nominalRotorSpeedRadS
const rotor = (pitch: number, descentMps: number) => bladeElementRotor(pitch, omega, m.rotorRadiusM, m.rotorSolidity, -descentMps, 0, 'empirical-descent-v1')

test('the empirical inflow joins momentum theory and admits a powerless steady descent', () => {
  // Hover and climb are momentum theory exactly, so the retained rotor is unchanged where both apply.
  expect(empiricalInducedRatio(0)).toBe(1)
  for (const climb of [0, 1, 3]) {
    const a = bladeElementRotor(0.06, omega, m.rotorRadiusM, m.rotorSolidity, climb, 0), b = bladeElementRotor(0.06, omega, m.rotorRadiusM, m.rotorSolidity, climb, 0, 'empirical-descent-v1')
    expect(b.thrustN).toBeCloseTo(a.thrustN, 6)
    expect(b.torqueNm).toBeCloseTo(a.torqueNm, 6)
  }
  // The quartic meets the windmill brake branch at -2 within 4%.
  expect(Math.abs(empiricalInducedRatio(-2.0001) - empiricalInducedRatio(-1.9999))).toBeLessThan(0.04)
  // At flat pitch the rotor needs power in hover and is driven by the air in a steep enough descent.
  expect(rotor(-0.02, 0).torqueNm).toBeGreaterThan(0.5)
  expect(rotor(-0.02, 8).torqueNm).toBeLessThan(0)
  expect(rotor(-0.02, 8).thrustN).toBeGreaterThan(0.5 * m.massKg * m.gravityMps2)
  expect(() => createHelicopterPlant({ inflow: 'vortex' as never })).toThrow()
  expect(() => createHelicopterController({ powerLossResponse: 'glide' as never })).toThrow()
})

test('without autorotation a total power loss latches the rotor speed fault in the air', () => {
  const run = runVehicleSimulation(createHelicopterProfile('power-loss'), { scenario: 'power-loss', seconds: 40 })
  expect({ status: run.status, fault: run.fault }).toEqual({ status: 'blocked', fault: 'helicopter-rotor-speed' })
  expect(run.path.at(-1)!.truthPositionM[2]).toBeLessThan(-5)
  expect(run.path.at(-1)!.actuators).toEqual([0, 0, 0, 0, 0])
}, 120000)

test('autorotation keeps the rotor turning, flares and touches down slowly after a total power loss', () => {
  const run = runVehicleSimulation(createHelicopterProfile('autorotation'), { scenario: 'autorotation', seconds: 40 })
  const after = run.path.filter(r => r.atMs > 18000)
  // Plant time starts at 600 ms, so the declared 18 s power cut first shows in torque telemetry after 18.6 s.
  const lost = after.find(r => r.measurement?.values.motorTorqueNm === 0)!, entry = after.find(r => r.actuators[4] === 0)!
  expect(lost.atMs).toBeGreaterThan(18600)
  // Detection waits the declared window of motor torque telemetry near zero against commanded throttle.
  expect(entry.atMs - lost.atMs).toBeGreaterThanOrEqual(helicopterAutorotation.detectMs - 20)
  expect(entry.atMs - lost.atMs).toBeLessThanOrEqual(helicopterAutorotation.detectMs + 40)
  const powered = after.filter(r => r.atMs >= entry.atMs)
  expect(powered.every(r => r.actuators[4] === 0)).toBe(true)
  // The rotor recovers toward nominal in the descent and never drops below the declared floor in the air.
  const airborneSpeeds = powered.filter(r => r.measurement?.values.onSurface === false && r.truthPositionM[2] < -0.05).map(r => Number(r.measurement!.values.rotorSpeedRadS))
  expect(Math.min(...airborneSpeeds)).toBeGreaterThan(helicopterAutorotation.minimumRotorFraction * omega)
  expect(Math.max(...airborneSpeeds.slice(-60))).toBeGreaterThan(0.9 * omega)
  // Touchdown: the first sample at the ground, with its vertical and horizontal speed from the truth path.
  // The path keeps every 20 ms, so the contact itself can fall between two samples.
  const index = run.path.findIndex(r => r.atMs > entry.atMs && r.truthPositionM[2] >= -0.005)
  expect(index).toBeGreaterThan(0)
  const a = run.path[index - 1]!, b = run.path[index]!, dt = (b.atMs - a.atMs) / 1000
  const descent = (b.truthPositionM[2] - a.truthPositionM[2]) / dt, peakDescent = Math.max(...powered.slice(1).map((r, i) => (r.truthPositionM[2] - powered[i]!.truthPositionM[2]) / dt))
  expect(peakDescent).toBeGreaterThan(6)
  expect(descent).toBeLessThan(1.5)
  expect(Math.hypot(b.truthPositionM[0] - a.truthPositionM[0], b.truthPositionM[1] - a.truthPositionM[1]) / dt).toBeLessThan(0.5)
  // It never climbs away again on the energy left in the rotor.
  expect(Math.min(...run.path.slice(index).map(r => r.truthPositionM[2]))).toBeGreaterThan(-0.015)
  const reasons = new Set(run.trace.rows.map(r => r.result.reason))
  expect(reasons.has('task-entered')).toBe(true)
  expect({ status: run.status, fault: run.fault }).toEqual({ status: 'blocked', fault: 'helicopter-autorotation-landed' })
  expect(run.path.at(-1)!.actuators).toEqual([0, 0, 0, 0, 0])
}, 120000)
