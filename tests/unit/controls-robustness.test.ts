import { expect, test } from 'bun:test'
import type { PhysicsSensorErrors } from '../../resources/functions/drone/controls/sensors'
import { capturePhysicsSensorErrors, createPhysicsSensorFeed } from '../../resources/functions/drone/controls/sensors'
import { liftControlGains, liftObservationLimits } from '../../resources/functions/drone/controls/lift-controller'
import { axisMargins, cascadeClosedLoopMatrix, inertiaStabilityRange } from '../../resources/functions/drone/controls/margins'
import { createRigidBody } from '../../resources/functions/drone/controls/physics'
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

test('a short GNSS outage coasts on the prediction and a long one fails closed at the covariance bound', () => {
  expect(liftObservationLimits).toEqual({ attitudeAgeMs: 60, predictionAgeMs: 40, fixAgeMs: 200, coastMs: 1000, coastSigmaM: 1 })
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 4, gnssOutage: { fromMs: 300, toMs: 900 } })).toThrow()
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 4, gnssOutage: { fromMs: 2000, toMs: 5000 } })).toThrow()
  // Recorded behavior before the coast: one missed fix (120 ms) latched inhibition and the vehicle fell.
  const short = simulateMultirotor({ scenario: 'step', seconds: 12, gnssOutage: { fromMs: 8000, toMs: 8500 } })
  expect(short.metrics.firstInhibitMs).toBeNull()
  expect(short.metrics.groundContacts).toBe(0)
  expect(short.metrics.tailPositionRmsM).toBeLessThan(0.1)
  expect(short.gnssOutage).toEqual({ fromMs: 8000, toMs: 8500 })
  // Constant-velocity prediction reaches 1 m position sigma before 1 s, so the coast ends there.
  const long = simulateMultirotor({ scenario: 'step', seconds: 12, gnssOutage: { fromMs: 8000, toMs: 10000 } })
  expect(long.metrics.firstInhibitMs).toBeGreaterThan(8500)
  expect(long.metrics.firstInhibitMs).toBeLessThanOrEqual(9000)
  expect(long.control?.reason).toBe('stale-control-observation')
}, 120000)

test('declared plant mismatch is bounded and the recorded cascade holds mass, thrust and motor-lag errors', () => {
  expect(() => createRigidBody({ plantMismatch: { massScale: 3 } })).toThrow()
  expect(() => createRigidBody({ plantMismatch: { dragScale: 1 } as never })).toThrow()
  expect(() => createRigidBody({ plantMismatch: { massScale: 1.1 }, carriedPointLoad: { id: 'parcel', massKg: 0.2, forwardM: 0.05 } })).toThrow()
  // Each case settles within 0.15 m tail RMS with no inhibition and stays level once settled.
  for (const plantMismatch of [{ massScale: 0.8 }, { massScale: 1.2 }, { thrustScale: 0.8 }, { thrustScale: 1.2 }, { motorTimeConstantScale: 2 }, { inertiaScale: 0.5 }]) {
    const r = simulateMultirotor({ scenario: 'step', seconds: 20, plantMismatch })
    expect({ plantMismatch, inhibit: r.metrics.firstInhibitMs, ok: r.metrics.tailPositionRmsM < 0.15 }).toEqual({ plantMismatch, inhibit: null, ok: true })
    expect(r.plantMismatch).toEqual(plantMismatch)
  }
  // The down-axis integral, not the horizontal one, carries a hover-thrust error.
  expect(liftControlGains.verticalVelocity.integralLimit).toBeGreaterThan(0.2 * 9.80665)
  expect(liftControlGains.verticalVelocity.outputLimit).toBe(liftControlGains.velocity.outputLimit)
  expect(liftControlGains.velocity.integralLimit).toBe(1.5)
}, 240000)

test('the full-cascade linear reference brackets the nonlinear inertia limit within 10% at every delay', () => {
  const tilt = (r: ReturnType<typeof simulateMultirotor>, fromMs: number, toMs: number) => Math.max(...r.trace.filter(row => row.atMs >= fromMs && row.atMs < toMs).map(row => Math.hypot(row.eulerRad[0], row.eulerRad[1])))
  for (const sensorDelayMs of [0, 20, 40]) {
    const range = inertiaStabilityRange('roll', { sensorDelayMs })
    expect(inertiaStabilityRange('pitch', { sensorDelayMs })).toEqual(range)
    expect(range.upper).toBeGreaterThan(1.1)
    expect(range.upper).toBeLessThan(1.4)
    // The single-axis reference alone calls the upper limit stable: the outer loops cause it.
    expect(axisMargins('roll', { sensorDelayMs, rateGainScale: 1 / range.upper }).stable).toBe(true)
    // Below the limit the excited oscillation decays; above it a bounded limit cycle persists.
    const below = simulateMultirotor({ scenario: 'step', seconds: 30, sensorDelayMs, plantMismatch: { inertiaScale: Math.round(range.upper * 900) / 1000 } })
    const above = simulateMultirotor({ scenario: 'step', seconds: 30, sensorDelayMs, plantMismatch: { inertiaScale: Math.round(range.upper * 1100) / 1000 } })
    expect(tilt(below, 25000, 30000)).toBeLessThan(0.03)
    expect(tilt(below, 25000, 30000)).toBeLessThan(tilt(below, 15000, 20000))
    expect(tilt(above, 25000, 30000)).toBeGreaterThan(0.3)
  }
  // Less inertia meets the rate loop's own gain margin, which the axis-only reference already finds.
  expect(inertiaStabilityRange('roll', { sensorDelayMs: 40 }).lower).toBeCloseTo(0.267, 2)
  expect(() => cascadeClosedLoopMatrix('roll', { sensorDelayMs: 0, inertiaScale: 5 })).toThrow()
}, 600000)
