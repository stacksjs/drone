import { expect, test } from 'bun:test'
import { axisMargins, closedLoopMatrix, controlMarginModel, discreteAxisPlant, loopResponse, measurementPeriods, spectralRadius } from '../../resources/functions/drone/controls/margins'
import { multirotorModel } from '../../resources/functions/drone/controls/model'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'

const delays = [0, 20, 40] as const

test('sample age follows the 4 ms delivery, the 20 ms IMU period and the 60 ms refusal', () => {
  expect([0, 16, 17, 36, 37, 56].map(measurementPeriods)).toEqual([1, 1, 2, 2, 3, 3])
  expect(() => measurementPeriods(57)).toThrow('refuses')
  expect(() => measurementPeriods(1.5)).toThrow()
  expect(controlMarginModel.maximumSampleAgeMs).toBe(60)
})

test('the zero-order-hold plant matches a fine independent integration of the declared axis', () => {
  for (const [axis, index] of [['roll', 0], ['yaw', 2]] as const) {
    const { phi, gamma } = discreteAxisPlant(axis)
    const inertia = multirotorModel.inertiaKgM2[index]!, lag = multirotorModel.motorTimeConstantS, drag = multirotorModel.angularDragNms
    const integrate = (x: number[], u: number) => {
      const f = (s: number[]) => [(u - s[0]!) / lag, (s[0]! - drag * s[1]!) / inertia, s[1]!]
      let s = [...x]
      const h = 0.02 / 2000
      for (let k = 0; k < 2000; k++) {
        const k1 = f(s), k2 = f(s.map((v, i) => v + h / 2 * k1[i]!)), k3 = f(s.map((v, i) => v + h / 2 * k2[i]!)), k4 = f(s.map((v, i) => v + h * k3[i]!))
        s = s.map((v, i) => v + h / 6 * (k1[i]! + 2 * k2[i]! + 2 * k3[i]! + k4[i]!))
      }
      return s
    }
    integrate([0, 0, 0], 1).forEach((v, i) => expect(gamma[i]!).toBeCloseTo(v, 12))
    for (let column = 0; column < 3; column++) {
      integrate([0, 1, 2].map(i => i === column ? 1 : 0), 0).forEach((v, i) => expect(phi[i * 3 + column]!).toBeCloseTo(v, 12))
    }
    expect(phi[0]).toBeCloseTo(Math.exp(-0.02 / lag), 14)
  }
})

test('frequency-response gain margins equal the critical gain of the closed-loop matrix', () => {
  for (const axis of ['roll', 'pitch', 'yaw'] as const) {
    for (const sensorDelayMs of delays) {
      const margins = axisMargins(axis, { sensorDelayMs })
      expect(margins.stable).toBe(true)
      expect(Math.abs(margins.upperGainMargin! / margins.criticalRateGainScale - 1)).toBeLessThan(1e-3)
      // At the critical scale one closed-loop pole sits on the unit circle.
      const critical = closedLoopMatrix(axis, { sensorDelayMs, rateGainScale: margins.criticalRateGainScale })
      expect(spectralRadius(critical.matrix, critical.size)).toBeCloseTo(1, 4)
      // Scaling every rate gain scales the loop response.
      const w = margins.phaseCrossoverRadS!, base = loopResponse(axis, { sensorDelayMs }, w), doubled = loopResponse(axis, { sensorDelayMs, rateGainScale: 2 }, w)
      expect(doubled.re).toBeCloseTo(2 * base.re, 12)
      expect(doubled.im).toBeCloseTo(2 * base.im, 12)
    }
  }
})

test('each added sample period costs exactly one period of delay margin', () => {
  for (const axis of ['roll', 'yaw'] as const) {
    const [a, b, c] = delays.map(sensorDelayMs => axisMargins(axis, { sensorDelayMs }))
    expect(a!.gainCrossoverRadS).toBeCloseTo(b!.gainCrossoverRadS!, 9)
    expect(a!.delayMarginMs! - b!.delayMarginMs!).toBeCloseTo(20, 4)
    expect(b!.delayMarginMs! - c!.delayMarginMs!).toBeCloseTo(20, 4)
    expect(a!.upperGainMargin!).toBeGreaterThan(b!.upperGainMargin!)
    expect(b!.upperGainMargin!).toBeGreaterThan(c!.upperGainMargin!)
  }
})

test('the recorded tuning keeps its declared margins; roll is the limiting axis', () => {
  const roll = delays.map(sensorDelayMs => axisMargins('roll', { sensorDelayMs }))
  const yaw = delays.map(sensorDelayMs => axisMargins('yaw', { sensorDelayMs }))
  expect(roll.map(m => Number(m.upperGainMargin!.toFixed(2)))).toEqual([7.95, 4.93, 3.49])
  expect(roll.map(m => Number(m.phaseMarginDeg!.toFixed(1)))).toEqual([30.6, 24.9, 19.2])
  expect(Number(roll[0]!.gainCrossoverRadS!.toFixed(2))).toBe(4.94)
  expect(yaw.map(m => Number(m.phaseMarginDeg!.toFixed(1)))).toEqual([18.3, 15.1, 11.9])
  for (const [i, m] of yaw.entries()) expect(m.upperGainMargin!).toBeGreaterThan(roll[i]!.upperGainMargin!)
})

// Nonlinear check: actual rigid body, sensors, estimator, slew-limited allocation and controller.
test('the nonlinear simulation is stable at 0.9 and unstable at 1.1 times the predicted critical gain', () => {
  for (const sensorDelayMs of delays) {
    const critical = axisMargins('roll', { sensorDelayMs }).criticalRateGainScale
    const run = (factor: number) => {
      const report = simulateMultirotor({ scenario: 'step', seconds: 20, sensorDelayMs, rateGainScale: critical * factor })
      const tail = report.trace.filter(row => row.atMs >= 15000)
      return { report, tailTiltRad: Math.max(...tail.map(row => Math.hypot(row.eulerRad[0], row.eulerRad[1]))) }
    }
    const stable = run(0.9), unstable = run(1.1)
    expect(stable.report.rateGainScale).toBeCloseTo(critical * 0.9, 12)
    expect(stable.report.metrics.firstInhibitMs).toBeNull()
    expect(stable.report.metrics.groundContacts).toBe(0)
    expect(stable.tailTiltRad).toBeLessThan(0.005)
    expect(stable.report.metrics.finalPositionErrorM).toBeLessThan(0.05)
    expect(unstable.tailTiltRad).toBeGreaterThan(0.3)
    expect(unstable.report.metrics.maxRateRadS).toBeGreaterThan(3 * stable.report.metrics.maxRateRadS)
  }
}, 180000)

test('the recorded report is unchanged unless a rate gain scale is declared', () => {
  const recorded = simulateMultirotor({ scenario: 'hover', seconds: 2 })
  expect('rateGainScale' in recorded).toBe(false)
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 2, rateGainScale: 12 })).toThrow('rate gain scale')
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 2, rateGainScale: 0.1 })).toThrow('rate gain scale')
})
