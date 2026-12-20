import { expect, test } from 'bun:test'
import { command } from '@stacksjs/testing'
import { drawMonteCarloSample, monteCarloEnvelope, monteCarloMultirotor, monteCarloRanges, runMonteCarloSample } from '../../resources/functions/drone/controls/monte-carlo'

test('each sample is drawn within the declared ranges and is fixed by the seed and index', () => {
  const a = drawMonteCarloSample(1, 3)
  expect(drawMonteCarloSample(1, 3)).toEqual(a)
  expect(drawMonteCarloSample(1, 4)).not.toEqual(a)
  expect(drawMonteCarloSample(2, 3)).not.toEqual(a)
  for (let index = 0; index < 50; index++) {
    const { sensorErrors: e, sensorDelayMs, plantMismatch: p } = drawMonteCarloSample(7, index)
    const within = (value: number, [low, high]: readonly [number, number]) => value >= low && value <= high
    expect(within(e.gyroNoiseRadS!, monteCarloRanges.gyroNoiseRadS) && within(e.accelNoiseMps2!, monteCarloRanges.accelNoiseMps2)).toBe(true)
    expect(e.gyroBiasRadS!.every(n => within(n, monteCarloRanges.gyroBiasRadS)) && e.accelBiasMps2!.every(n => within(n, monteCarloRanges.accelBiasMps2))).toBe(true)
    expect(within(e.gnssPositionNoiseM!, monteCarloRanges.gnssPositionNoiseM) && within(e.gnssVelocityNoiseMps!, monteCarloRanges.gnssVelocityNoiseMps)).toBe(true)
    expect(Number.isInteger(e.jitterMs) && within(e.jitterMs!, monteCarloRanges.jitterMs)).toBe(true)
    expect(Number.isInteger(sensorDelayMs) && within(sensorDelayMs, monteCarloRanges.sensorDelayMs)).toBe(true)
    expect(within(p.massScale, monteCarloRanges.massScale) && within(p.inertiaScale, monteCarloRanges.inertiaScale)).toBe(true)
    expect(within(p.motorTimeConstantScale, monteCarloRanges.motorTimeConstantScale) && within(p.thrustScale, monteCarloRanges.thrustScale)).toBe(true)
  }
  expect(() => drawMonteCarloSample(-1, 0)).toThrow('Invalid Monte Carlo sample')
  expect(() => drawMonteCarloSample(1, 1.5)).toThrow('Invalid Monte Carlo sample')
})

test('a passing and a failing sample replay exactly from seed 1 and are judged against the envelope', () => {
  // Seed 1 index 11 settles to about 0.04 m; index 3 stays near 0.21 m, outside the 0.15 m envelope.
  const passing = runMonteCarloSample(1, 11), failing = runMonteCarloSample(1, 3)
  expect(passing.passed).toBe(true)
  expect(passing.tailPositionRmsM).toBeLessThan(monteCarloEnvelope.tailPositionRmsM)
  expect(failing.passed).toBe(false)
  expect(failing.active).toBe(true)
  expect(failing.firstInhibitMs).toBeNull()
  expect(failing.tailPositionRmsM).toBeGreaterThan(monteCarloEnvelope.tailPositionRmsM)
  expect(runMonteCarloSample(1, 3)).toEqual(failing)
}, 120000)

test('the sweep summarizes its samples and bounds its own size', () => {
  const sweep = monteCarloMultirotor({ samples: 2, seed: 5, seconds: 10 })
  expect(sweep.physicalFlightEnabled).toBe(false)
  expect(sweep.samples.map(sample => sample.index)).toEqual([0, 1])
  expect(sweep.passed + sweep.failed.length).toBe(2)
  expect(sweep.tailPositionRmsM.worst).toBe(Math.max(...sweep.samples.map(sample => sample.tailPositionRmsM)))
  expect(() => monteCarloMultirotor({ samples: 0, seed: 1 })).toThrow('samples')
  expect(() => monteCarloMultirotor({ samples: 201, seed: 1 })).toThrow('samples')
  expect(() => monteCarloMultirotor({ samples: 1, seed: 1, seconds: 5 })).toThrow('seconds')
}, 120000)

test('native controls sweep command reports a sweep and rejects an invalid size', async () => {
  const result = await command(['controls:sweep', '--samples', '1', '--seed', '1', '--seconds', '10']).withTimeout(60000)
  expect(JSON.parse(result.stdout).evidence).toBe('owned-rigid-body-monte-carlo')
  const invalid = await command(['controls:sweep', '--samples', '0']).withTimeout(30000)
  expect(invalid.exitCode).toBe(1)
}, 120000)
