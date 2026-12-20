import { expect, test } from 'bun:test'
import type { PhysicsSensorErrors } from '../../resources/functions/drone/controls/sensors'
import { createPhysicsSensorFeed } from '../../resources/functions/drone/controls/sensors'
import { monteCarloMultirotor } from '../../resources/functions/drone/controls/monte-carlo'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { createEstimator, gnssAccelerationAiding } from '../../resources/functions/drone/estimation/estimator'

const atRest = { positionM: [0, 0, -1] as [number, number, number], velocityMps: [0, 0, 0] as [number, number, number], accelerationMps2: [0, 0, 0] as [number, number, number], quaternionWxyz: [1, 0, 0, 0] as [number, number, number, number], angularRateRadS: [0, 0, 0] as [number, number, number] }
const noisyBiased: PhysicsSensorErrors = { seed: 3, gyroNoiseRadS: 0.03, gyroBiasRadS: [0.02, -0.02, 0.01] }

function stationary(gravityCorrection: 'initialization-only' | 'gnss-acceleration', seconds: number) {
  const feed = createPhysicsSensorFeed(0, 55n, noisyBiased), estimator = createEstimator({ origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, gravityCorrection })
  let estimate = estimator.snapshot(0)
  for (let at = 0; at <= seconds * 1000; at += 4) { feed.capture(atRest, at); estimate = estimator.update(feed.advanceTo(at)) }
  return estimate
}

test('GNSS acceleration aiding learns observable gyro bias that alignment cannot resolve under noise', () => {
  const recorded = stationary('initialization-only', 30), aided = stationary('gnss-acceleration', 30)
  expect(recorded.attitudeAiding).toBeUndefined()
  // Under 30 mrad/s of noise the 20-sample alignment leaves the bias in place and tilt drifts.
  // Aided, the learned bias wanders within about 5 mrad/s of truth under the same noise.
  expect(Math.max(Math.abs(recorded.attitude!.eulerRad[0]), Math.abs(recorded.attitude!.eulerRad[1]))).toBeGreaterThan(0.2)
  expect(Math.max(Math.abs(aided.attitude!.eulerRad[0]), Math.abs(aided.attitude!.eulerRad[1]))).toBeLessThan(0.02)
  const aiding = aided.attitudeAiding!
  expect(aiding.mode).toBe('gnss-acceleration')
  expect(Math.abs(aiding.gyroBiasRadS[0] - 0.02)).toBeLessThan(0.007)
  expect(Math.abs(aiding.gyroBiasRadS[1] + 0.02)).toBeLessThan(0.007)
  // Gravity carries no heading, so yaw bias stays unobservable at rest.
  expect(Math.abs(aiding.gyroBiasRadS[2])).toBeLessThan(0.002)
  expect(aiding.corrections).toBeGreaterThan(250)
  expect(aiding.rejected).toBe(0)
  expect(gnssAccelerationAiding.maximumBiasRadS).toBe(0.2)
})

test('the aided controlled path flies the step where the recorded one diverges, and stays opt-in', () => {
  const recorded = simulateMultirotor({ scenario: 'step', seconds: 20, sensorErrors: noisyBiased })
  const aided = simulateMultirotor({ scenario: 'step', seconds: 20, sensorErrors: noisyBiased, estimatorAiding: 'gnss-acceleration' })
  expect(recorded.metrics.tailPositionRmsM).toBeGreaterThan(1)
  expect(aided.metrics.tailPositionRmsM).toBeLessThan(0.1)
  expect(aided.metrics.firstInhibitMs).toBeNull()
  expect(aided.estimatorAiding).toBe('gnss-acceleration')
  expect(recorded).not.toHaveProperty('estimatorAiding')
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 2, estimatorAiding: 'compass' as never })).toThrow('Unknown estimator aiding')
  expect(() => createEstimator({ gravityCorrection: 'compass' as never })).toThrow('Invalid gravity correction mode')
  expect(() => createEstimator({ gravityCorrection: 'gnss-acceleration', positionPrediction: 'fixture-imu' })).toThrow('Invalid position prediction mode')
  const sweep = monteCarloMultirotor({ samples: 1, seed: 1, seconds: 10, estimatorAiding: 'gnss-acceleration' })
  expect(sweep.estimatorAiding).toBe('gnss-acceleration')
}, 180000)
