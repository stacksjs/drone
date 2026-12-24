import type { PlantMismatch } from './physics'
import type { ReferenceDrive, ReferencePlant } from './reference-plant'
import type { PhysicsSensorErrors } from './sensors'
import { simulateMultirotor } from './simulation'

/**
 * Seeded Monte Carlo sweep of the simulated multirotor step case. Each sample draws declared sensor
 * errors, an added sensor delay and a plant mismatch uniformly from declared ranges, runs the full
 * nonlinear path, and is judged against a declared envelope. One seed fixes every draw, so a sweep and
 * each of its samples can be replayed exactly. This is robustness evidence for the invented tuning in
 * simulation, not a flight qualification.
 */
export const monteCarloRanges = Object.freeze({
  gyroNoiseRadS: [0, 0.005],
  accelNoiseMps2: [0, 0.5],
  gyroBiasRadS: [-0.01, 0.01],
  accelBiasMps2: [-0.2, 0.2],
  gnssPositionNoiseM: [0, 0.3],
  gnssVelocityNoiseMps: [0, 0.1],
  jitterMs: [0, 10],
  sensorDelayMs: [0, 20],
  massScale: [0.85, 1.15],
  inertiaScale: [0.85, 1.15],
  motorTimeConstantScale: [0.8, 1.5],
  thrustScale: [0.9, 1.1],
} as const)

/** A sample passes when it flies the whole run uninhibited and settles within these bounds. */
export const monteCarloEnvelope = Object.freeze({ tailPositionRmsM: 0.15, maxTiltRad: 0.45 })

/** Declared variations of the flown path. Omitted fields mean the recorded one. */
export interface MonteCarloVariant { estimatorAiding?: 'gnss-acceleration', plant?: ReferencePlant, drive?: ReferenceDrive }
export interface MonteCarloOptions extends MonteCarloVariant { samples: number, seed: number, seconds?: number }

export interface MonteCarloSample {
  index: number
  seed: number
  sensorDelayMs: number
  sensorErrors: PhysicsSensorErrors
  plantMismatch: Required<PlantMismatch>
  active: boolean
  firstInhibitMs: number | null
  tailPositionRmsM: number
  maxTiltRad: number
  passed: boolean
}

function uniform(seed: number) {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = state
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** Draws one sample's declared conditions. Exposed so a single failing sample can be replayed. */
export function drawMonteCarloSample(seed: number, index: number) {
  if (!Number.isSafeInteger(seed) || seed < 0 || seed > 0xFFFFFFFF || !Number.isSafeInteger(index) || index < 0) throw new RangeError('Invalid Monte Carlo sample')
  const sampleSeed = (Math.imul(seed ^ 0x9E3779B9, 0x85EBCA6B) + Math.imul(index + 1, 0xC2B2AE35)) >>> 0
  const next = uniform(sampleSeed), r = monteCarloRanges
  const draw = ([low, high]: readonly [number, number]) => low + (high - low) * next()
  const vector = (range: readonly [number, number]) => [draw(range), draw(range), draw(range)] as [number, number, number]
  const sensorErrors: PhysicsSensorErrors = {
    seed: sampleSeed,
    gyroNoiseRadS: draw(r.gyroNoiseRadS),
    accelNoiseMps2: draw(r.accelNoiseMps2),
    gyroBiasRadS: vector(r.gyroBiasRadS),
    accelBiasMps2: vector(r.accelBiasMps2),
    gnssPositionNoiseM: draw(r.gnssPositionNoiseM),
    gnssVelocityNoiseMps: draw(r.gnssVelocityNoiseMps),
    jitterMs: Math.round(draw(r.jitterMs)),
  }
  const sensorDelayMs = Math.round(draw(r.sensorDelayMs))
  const plantMismatch = { massScale: draw(r.massScale), inertiaScale: draw(r.inertiaScale), motorTimeConstantScale: draw(r.motorTimeConstantScale), thrustScale: draw(r.thrustScale) }
  return { seed: sampleSeed, sensorErrors, sensorDelayMs, plantMismatch }
}

export function runMonteCarloSample(seed: number, index: number, seconds = 20, variant: MonteCarloVariant = {}): MonteCarloSample {
  const drawn = drawMonteCarloSample(seed, index)
  const report = simulateMultirotor({ scenario: 'step', seconds, sensorDelayMs: drawn.sensorDelayMs, sensorErrors: drawn.sensorErrors, plantMismatch: drawn.plantMismatch, ...variant })
  const m = report.metrics
  const passed = m.active && m.firstInhibitMs === null && m.tailPositionRmsM < monteCarloEnvelope.tailPositionRmsM && m.maxTiltRad < monteCarloEnvelope.maxTiltRad
  return { index, ...drawn, active: m.active, firstInhibitMs: m.firstInhibitMs, tailPositionRmsM: m.tailPositionRmsM, maxTiltRad: m.maxTiltRad, passed }
}

export function monteCarloMultirotor(options: MonteCarloOptions) {
  const seconds = options.seconds ?? 20
  if (!Number.isSafeInteger(options.samples) || options.samples < 1 || options.samples > 200) throw new RangeError('Monte Carlo samples must be 1..200')
  if (!Number.isSafeInteger(seconds) || seconds < 10 || seconds > 60) throw new RangeError('Monte Carlo seconds must be 10..60')
  const variant: MonteCarloVariant = {
    ...(options.estimatorAiding === undefined ? {} : { estimatorAiding: options.estimatorAiding }),
    ...(options.plant === undefined ? {} : { plant: options.plant }),
    ...(options.drive === undefined ? {} : { drive: options.drive }),
  }
  const samples = Array.from({ length: options.samples }, (_, index) => runMonteCarloSample(options.seed, index, seconds, variant))
  const failed = samples.filter(sample => !sample.passed)
  const tails = samples.map(sample => sample.tailPositionRmsM).sort((a, b) => a - b)
  return {
    evidence: 'owned-rigid-body-monte-carlo' as const,
    physicalFlightEnabled: false as const,
    seed: options.seed,
    seconds,
    ...variant,
    ranges: monteCarloRanges,
    envelope: monteCarloEnvelope,
    passed: samples.length - failed.length,
    failed: failed.map(sample => sample.index),
    tailPositionRmsM: { median: tails[Math.floor((tails.length - 1) / 2)]!, worst: tails.at(-1)! },
    worstTiltRad: Math.max(...samples.map(sample => sample.maxTiltRad)),
    samples,
  }
}
