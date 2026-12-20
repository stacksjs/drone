import { expect, test } from 'bun:test'
import type { PhysicsSensorErrors } from '../../resources/functions/drone/controls/sensors'
import { capturePhysicsSensorErrors, createPhysicsSensorFeed } from '../../resources/functions/drone/controls/sensors'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { createEstimator } from '../../resources/functions/drone/estimation/estimator'

const atRest = { positionM: [0, 0, 0] as [number, number, number], velocityMps: [0, 0, 0] as [number, number, number], accelerationMps2: [0, 0, 0] as [number, number, number], quaternionWxyz: [1, 0, 0, 0] as [number, number, number, number], angularRateRadS: [0, 0, 0] as [number, number, number] }

/** Stationary feed into the bench estimator; returns the attitude after `seconds`. */
function stationaryAttitude(errors: PhysicsSensorErrors | undefined, seconds: number) {
  const feed = createPhysicsSensorFeed(0, 55n, errors), estimator = createEstimator({ origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, gravityCorrection: 'initialization-only' })
  let estimate = estimator.snapshot(0)
  for (let at = 0; at <= seconds * 1000; at += 4) { feed.capture(atRest, at); estimate = estimator.update(feed.advanceTo(at)) }
  return estimate
}

test('declared sensor errors are bounded, explicit and repeatable from their seed', () => {
  expect(capturePhysicsSensorErrors(undefined)).toBeNull()
  expect(() => capturePhysicsSensorErrors({ seed: -1 })).toThrow()
  expect(() => capturePhysicsSensorErrors({ seed: 1, gyroNoiseRadS: -0.1 })).toThrow()
  expect(() => capturePhysicsSensorErrors({ seed: 1, gyroBiasRadS: [1, 0, 0] })).toThrow()
  expect(() => capturePhysicsSensorErrors({ seed: 1, jitterMs: 101 })).toThrow()
  expect(() => capturePhysicsSensorErrors({ seed: 1, magnetometerNoise: 1 } as never)).toThrow()
  const declared = { seed: 7, accelNoiseMps2: 0.3, gnssPositionNoiseM: 0.5 }
  const captured = capturePhysicsSensorErrors(declared)!
  declared.accelNoiseMps2 = 9
  expect(captured.accelNoiseMps2).toBe(0.3)
  const run = (seed: number) => simulateMultirotor({ scenario: 'hover', seconds: 4, sensorErrors: { seed, accelNoiseMps2: 0.3, gyroNoiseRadS: 0.02 } }).state.positionM
  expect(run(3)).toEqual(run(3))
  expect(run(3)).not.toEqual(run(4))
})

test('stationary alignment widens with declared noise and removes significant gyro bias', () => {
  // Accelerometer noise that the recorded 0.1 m/s² window test rejected now aligns, at its declared variance.
  expect(stationaryAttitude({ seed: 1, accelNoiseMps2: 0.3 }, 2).health.tilt).toBe(true)
  // A 0.05 rad/s bias integrates to 0.5 rad in 10 s; captured during alignment it leaves almost none.
  const biased = stationaryAttitude({ seed: 1, gyroBiasRadS: [0.05, -0.05, 0.02] }, 10)
  expect(biased.health.tilt).toBe(true)
  expect(Math.max(...biased.attitude!.eulerRad.map(Math.abs))).toBeLessThan(0.01)
  // Noise alone has an insignificant mean, so nothing is subtracted and no drift is added.
  const noisy = stationaryAttitude({ seed: 2, gyroNoiseRadS: 0.02 }, 10)
  expect(Math.max(...noisy.attitude!.eulerRad.map(Math.abs))).toBeLessThan(0.02)
  // Without declared errors the recorded alignment is unchanged.
  expect(stationaryAttitude(undefined, 2).attitude!.eulerRad.map(Math.abs).every(n => n < 1e-3)).toBe(true)
})

test('the recorded step holds its envelope under declared noise, bias, jitter and delay, and fails closed beyond it', () => {
  const envelope: [string, Parameters<typeof simulateMultirotor>[0]][] = [
    ['gyro noise', { sensorErrors: { seed: 1, gyroNoiseRadS: 0.05 } }],
    ['accel noise', { sensorErrors: { seed: 1, accelNoiseMps2: 1 } }],
    ['gnss noise', { sensorErrors: { seed: 1, gnssPositionNoiseM: 0.5, gnssVelocityNoiseMps: 0.1 } }],
    ['gyro bias', { sensorErrors: { seed: 1, gyroBiasRadS: [0.05, -0.05, 0.02] } }],
    ['accel bias', { sensorErrors: { seed: 1, accelBiasMps2: [0.2, -0.2, 0.1] } }],
    ['jitter', { sensorErrors: { seed: 1, jitterMs: 30 } }],
    ['delay', { sensorDelayMs: 40 }],
  ]
  for (const [name, options] of envelope) {
    const r = simulateMultirotor({ scenario: 'step', seconds: 20, ...options })
    expect({ name, active: r.metrics.active, inhibit: r.metrics.firstInhibitMs }).toEqual({ name, active: true, inhibit: null })
    expect({ name, ok: r.metrics.tailPositionRmsM < 0.15 }).toEqual({ name, ok: true })
    expect(r.metrics.maxTiltRad).toBeLessThan(0.4)
  }
  // Beyond the 60 ms attitude freshness bound the estimator never reports tilt health and nothing flies.
  const stale = simulateMultirotor({ scenario: 'step', seconds: 6, sensorDelayMs: 60 })
  expect(stale.metrics.active).toBe(false)
  expect(stale.metrics.maxCommandSlewNPerS).toBe(0)
  expect(stale.estimate.health.tilt).toBe(false)
}, 120000)
