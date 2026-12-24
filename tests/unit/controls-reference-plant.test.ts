import type { Motors } from '../../resources/functions/drone/controls/model'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import { expect, test } from 'bun:test'
import { command } from '@stacksjs/testing'
import { axisMargins } from '../../resources/functions/drone/controls/margins'
import { multirotorModel as model } from '../../resources/functions/drone/controls/model'
import { runMonteCarloSample } from '../../resources/functions/drone/controls/monte-carlo'
import { createRigidBody } from '../../resources/functions/drone/controls/physics'
import { batteryBusVoltage, createReferencePlant, referenceRotor as rotor, rotorInflow } from '../../resources/functions/drone/controls/reference-plant'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'

const distance = (a: readonly number[], b: readonly number[]) => Math.hypot(...a.map((n, i) => n - b[i]!))
const hoverSpeed = Math.sqrt(model.massKg * model.gravityMps2 / 4 / rotor.staticThrustNS2)
/** Hover bus voltage over the voltage the open-loop throttle was calibrated at. */
const hoverSag = () => simulateMultirotor({ scenario: 'hover', plant: 'reference-rotor-v1' }).plant!.minimumBusV! / rotor.calibratedBusV

test('the recorded plant converges on the independent one at first order through a tumble', () => {
  const environment = { windMps: [3, -2, 0.5] as SensorVector, forceN: [0.2, 0, 0] as SensorVector, torqueNm: [0.002, 0.001, -0.002] as SensorVector }
  const errors = [0.004, 0.002, 0.001].map(dtS => {
    const recorded = createRigidBody({ positionM: [0, 0, -20] }), reference = createReferencePlant({ plant: 'reference-rigid-v1', positionM: [0, 0, -20] })
    let a = recorded.snapshot(), b = reference.snapshot()
    for (let step = 0; step < Math.round(2 / dtS); step++) {
      const t = Math.floor(step * dtS / 0.02 + 1e-6) * 0.02
      const motors = [0, 1, 2, 3].map(i => 3.7 + 0.5 * Math.sin(5 * t + i)) as Motors
      a = recorded.step(motors, dtS, environment); b = reference.step(motors, dtS, environment)
    }
    // q and -q are the same attitude.
    const dot = Math.abs(a.quaternionWxyz.reduce((sum, n, i) => sum + n * b.quaternionWxyz[i]!, 0))
    expect(distance(b.positionM, [0, 0, -20])).toBeGreaterThan(5)
    return { position: distance(a.positionM, b.positionM), rate: distance(a.angularRateRadS, b.angularRateRadS), angle: 2 * Math.acos(Math.min(1, dot)) }
  })
  // Each halving of the step halves the difference, so it is integration error and not a different model.
  for (const key of ['position', 'rate', 'angle'] as const) {
    for (const i of [0, 1]) expect(errors[i]![key] / errors[i + 1]![key]).toBeCloseTo(2, 1)
  }
  expect(errors[2]!.position).toBeLessThan(0.05)
})

test('rotor inflow meets static thrust, momentum theory and its declared limit', () => {
  for (const speed of [300, hoverSpeed, 1000]) {
    const still = rotorInflow(speed, 0, 0)
    expect(still.thrustN).toBeCloseTo(rotor.staticThrustNS2 * speed ** 2, 9)
    expect(still.inducedMps).toBeCloseTo(Math.sqrt(still.thrustN / (2 * rotor.airDensityKgM3 * Math.PI * rotor.radiusM ** 2)), 6)
    // Climbing unloads a rotor, descending and flying sideways load it.
    expect(rotorInflow(speed, 1, 0).thrustN).toBeLessThan(still.thrustN)
    expect(rotorInflow(speed, -1, 0).thrustN).toBeGreaterThan(still.thrustN)
    expect(rotorInflow(speed, 0, 5).thrustN).toBeGreaterThan(still.thrustN)
  }
  expect(rotorInflow(hoverSpeed, -2, 0).momentumValid).toBe(true)
  expect(rotorInflow(hoverSpeed, -4, 0).momentumValid).toBe(false)
  expect(rotorInflow(0, 0, 0).thrustN).toBe(0)
  // The bus voltage satisfies V = E - I R.
  const busV = batteryBusVoltage(15.2, 240)
  expect(busV).toBeCloseTo(15.2 - 240 / busV * rotor.internalResistanceOhm, 9)
})

test('the rotor plant loses body momentum to a rotor that speeds up', () => {
  // Rotors 1 and 3 speed up together: yaw kicks at once, long before their drag torque has built up.
  const yawAfter = (plant: 'reference-rigid-v1' | 'reference-rotor-v1') => {
    const body = createReferencePlant({ plant, positionM: [0, 0, -50] })
    for (let i = 0; i < 250; i++) body.step([3.7, 3.7, 3.7, 3.7], 0.002)
    const before = body.snapshot().angularRateRadS[2]
    return body.step([4.7, 3.7, 4.7, 3.7], 0.002).angularRateRadS[2] - before
  }
  expect(yawAfter('reference-rotor-v1')).toBeGreaterThan(20 * yawAfter('reference-rigid-v1'))
  expect(yawAfter('reference-rigid-v1')).toBeGreaterThan(0)
})

test('the controller flies every recorded scenario the same way on the independent rigid plant', () => {
  for (const scenario of ['hover', 'step', 'wind', 'delay'] as const) {
    const recorded = simulateMultirotor({ scenario }), reference = simulateMultirotor({ scenario, plant: 'reference-rigid-v1' })
    expect('plant' in recorded).toBe(false)
    expect(reference.metrics.firstInhibitMs).toBeNull()
    for (const [i, row] of reference.trace.entries()) expect(distance(row.positionM, recorded.trace[i]!.positionM)).toBeLessThan(0.03)
    expect(reference.metrics.maxTiltRad).toBeCloseTo(recorded.metrics.maxTiltRad, 1)
  }
  // Losing the IMU inhibits at the same tick on both.
  expect(simulateMultirotor({ scenario: 'imu-loss', seconds: 8, plant: 'reference-rigid-v1' }).metrics.firstInhibitMs).toBe(simulateMultirotor({ scenario: 'imu-loss', seconds: 8 }).metrics.firstInhibitMs)
}, 60_000)

test('rotor aerodynamics stay inside the envelope with wind, delay, noise and an IMU loss', () => {
  const noise = { seed: 1, gyroNoiseRadS: 0.005, accelNoiseMps2: 0.3, gyroBiasRadS: [0.002, -0.002, 0.002] as [number, number, number], gnssPositionNoiseM: 0.1, gnssVelocityNoiseMps: 0.05, jitterMs: 10 }
  for (const options of [{ scenario: 'step' }, { scenario: 'wind' }, { scenario: 'step', sensorDelayMs: 40 }, { scenario: 'step', sensorErrors: noise }] as const) {
    const { metrics, plant } = simulateMultirotor({ ...options, plant: 'reference-rotor-v1', drive: 'bus-compensated-v1' })
    expect(metrics.firstInhibitMs).toBeNull()
    expect(metrics.groundContacts).toBe(0)
    expect(metrics.maxTiltRad).toBeLessThan(0.45)
    expect(metrics.tailPositionRmsM).toBeLessThan(0.15)
    expect(plant!.outsideMomentumTheorySteps).toBe(0)
  }
  expect(simulateMultirotor({ scenario: 'imu-loss', seconds: 8, plant: 'reference-rotor-v1' }).metrics.firstInhibitMs).toBe(3060)
}, 60_000)

test('rotor inertia cuts the yaw gain limit, and the linear reference predicts where', () => {
  // Small-signal: inertia over the slope of reaction torque with rotor speed at hover.
  const rotorLeadS = rotor.inertiaKgM2 / (2 * rotor.staticThrustNS2 * hoverSpeed * model.reactionTorqueM)
  expect(rotorLeadS).toBeCloseTo(0.350, 3)
  const sag = hoverSag()
  for (const sensorDelayMs of [0, 20, 40]) {
    const without = axisMargins('yaw', { sensorDelayMs }), margins = axisMargins('yaw', { sensorDelayMs, rotorLeadS })
    expect(margins.upperGainMargin!).toBeCloseTo(margins.criticalRateGainScale, 2)
    expect(margins.criticalRateGainScale).toBeLessThan(without.criticalRateGainScale / 3)
    // An open-loop drive delivers thrust in proportion to bus voltage squared.
    const critical = margins.criticalRateGainScale / sag ** 2
    const limited = (factor: number) => simulateMultirotor({ scenario: 'hover', plant: 'reference-rotor-v1', sensorDelayMs, targetYawRad: 0.1, rateGainScale: [1, 1, critical * factor] }).metrics.limitedTicks
    // Below the limit the step settles. Above it, yaw keeps hitting the motor slew limit.
    expect(limited(0.9)).toBeLessThan(10)
    expect(limited(1.1)).toBeGreaterThan(400)
  }
  expect(() => axisMargins('roll', { sensorDelayMs: 0, rotorLeadS: 0.35 })).toThrow('yaw')
}, 60_000)

test('the roll gain limit holds within 10% with rotor aerodynamics once sag is counted', () => {
  const late = (options: Parameters<typeof simulateMultirotor>[0]) => Math.max(...simulateMultirotor({ scenario: 'step', plant: 'reference-rotor-v1', ...options }).trace.filter(row => row.atMs >= 15000).map(row => Math.hypot(row.eulerRad[0], row.eulerRad[1])))
  for (const sensorDelayMs of [0, 20, 40]) {
    const critical = axisMargins('roll', { sensorDelayMs }).criticalRateGainScale / hoverSag() ** 2
    expect(late({ sensorDelayMs, rateGainScale: [0.9 * critical, 0.9 * critical, 1] })).toBeLessThan(0.005)
    expect(late({ sensorDelayMs, rateGainScale: [1.1 * critical, 1.1 * critical, 1] })).toBeGreaterThan(0.1)
  }
}, 60_000)

test('an open-loop drive cannot hold height on a low battery and a compensated one can', () => {
  const fly = (openCircuitV: number, drive: 'open-loop' | 'bus-compensated-v1') => simulateMultirotor({ scenario: 'step', plant: 'reference-rotor-v1', openCircuitV, drive })
  expect(fly(14, 'open-loop').metrics.tailPositionRmsM).toBeGreaterThan(1)
  for (const volts of [13.2, 14, 15.2, 16.8]) {
    const report = fly(volts, 'bus-compensated-v1')
    expect(report.metrics.tailPositionRmsM).toBeLessThan(0.03)
    expect(report.response.positionSettledAtMs!).toBeLessThan(5000)
    expect(report.plant!.minimumBusV!).toBeLessThan(volts)
  }
}, 60_000)

test('a seeded sample replays on the reference plant and keeps its draws', () => {
  // Heavy airframe, weak thrust: the open-loop drive runs out of integral authority.
  const recorded = runMonteCarloSample(1, 9), open = runMonteCarloSample(1, 9, 20, { plant: 'reference-rotor-v1' })
  const compensated = runMonteCarloSample(1, 9, 20, { plant: 'reference-rotor-v1', drive: 'bus-compensated-v1' })
  expect(open.plantMismatch).toEqual(recorded.plantMismatch)
  expect(open.tailPositionRmsM).toBeGreaterThan(3)
  expect(compensated.tailPositionRmsM).toBeLessThan(0.25)
  expect(runMonteCarloSample(1, 9, 20, { plant: 'reference-rotor-v1' })).toEqual(open)
}, 60_000)

test('reference plants refuse undeclared or impossible settings', async () => {
  expect(() => simulateMultirotor({ plant: 'gazebo' as never })).toThrow('Unknown reference plant')
  expect(() => simulateMultirotor({ openCircuitV: 14 })).toThrow('only the rotor plant')
  expect(() => simulateMultirotor({ plant: 'reference-rigid-v1', drive: 'open-loop' })).toThrow('only the rotor plant')
  expect(() => simulateMultirotor({ plant: 'reference-rotor-v1', openCircuitV: 12 })).toThrow('battery voltage')
  expect(() => simulateMultirotor({ plant: 'reference-rotor-v1', payloadRelease: { massKg: 0.1, forwardM: 0, releaseAtMs: 4000 } })).toThrow('no payload')
  expect(() => createReferencePlant({ plant: 'reference-rotor-v1', plantMismatch: { massScale: 3 } })).toThrow('mismatch')
  const body = createReferencePlant({ plant: 'reference-rotor-v1' })
  expect(() => body.step([11, 0, 0, 0], 0.004)).toThrow('motor command')
  expect(() => body.step([1, 1, 1, 1], 0.02)).toThrow('step or disturbance')
  const flown = await command(['controls:simulate', '--scenario', 'hover', '--seconds', '3', '--plant', 'reference-rotor-v1', '--drive', 'bus-compensated-v1', '--battery-v', '14']).withTimeout(30_000)
  expect(JSON.parse(flown.stdout).plant).toMatchObject({ name: 'reference-rotor-v1', drive: 'bus-compensated-v1' })
  expect((await command(['controls:sweep', '--samples', '1', '--plant', 'gazebo']).withTimeout(30_000)).exitCode).toBe(1)
}, 90_000)
