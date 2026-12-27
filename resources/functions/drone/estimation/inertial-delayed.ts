import type { InertialEkf, InertialEkfState, InertialGnssSample, InertialHeadingSample, InertialImuSample, InertialUpdateResult, InertialVisualVelocitySample } from './inertial-ekf'

/**
 * Delayed and out-of-sequence measurement fusion for the inertial EKF by bounded reprocessing.
 *
 * Every IMU prediction keeps the predicted state and the measurements fused at that epoch. A
 * measurement captured before the newest IMU sample rewinds to its epoch, is fused there, then
 * every later IMU sample and previously fused measurement is replayed in order. The result is the
 * state a filter would hold had the measurement arrived on time. Bounded by `historySamples`.
 */
export const delayedFusionModel = {
  version: 'inertial-delayed-v1',
  defaultHistorySamples: 256,
  maximumHistorySamples: 2048,
  defaultEpochToleranceUs: 5000,
  maximumMeasurementsPerEpoch: 16,
} as const

type Measurement =
  | { kind: 'gnss', sample: InertialGnssSample, capturedAtUs: number, sequence: number }
  | { kind: 'heading', sample: InertialHeadingSample, capturedAtUs: number, sequence: number }
  | { kind: 'visual-velocity', sample: InertialVisualVelocitySample, capturedAtUs: number, sequence: number }

interface Entry {
  atUs: number
  imu: InertialImuSample | null
  /** State after predicting to atUs and before any measurement at this epoch. */
  predicted: InertialEkfState
  measurements: Measurement[]
}

export type DelayedFusionResult =
  | (InertialUpdateResult & { epochUs: number, delayUs: number, replayedSamples: number, replayRejected: number })
  | { accepted: false, reason: 'future-measurement' | 'older-than-history' | 'epoch-unaligned' | 'invalid-capture-time' | 'filter-invalid' | 'epoch-capacity-exceeded', nis: null, dof: number, epochUs: null, delayUs: number | null, replayedSamples: 0, replayRejected: 0 }

export function createDelayedInertialFusion(ekf: InertialEkf, options: { historySamples?: number, epochToleranceUs?: number } = {}) {
  const historySamples = options.historySamples ?? delayedFusionModel.defaultHistorySamples
  const tolerance = options.epochToleranceUs ?? delayedFusionModel.defaultEpochToleranceUs
  if (!Number.isSafeInteger(historySamples) || historySamples < 2 || historySamples > delayedFusionModel.maximumHistorySamples) throw new RangeError('Invalid delayed fusion history length')
  if (!Number.isSafeInteger(tolerance) || tolerance < 0 || tolerance > 50000) throw new RangeError('Invalid delayed fusion epoch tolerance')
  if (!ekf.snapshot().valid) throw new TypeError('Delayed fusion needs a valid filter')
  const history: Entry[] = [{ atUs: ekf.state().atUs, imu: null, predicted: ekf.state(), measurements: [] }]
  let head = 0
  let sequence = 0, replayedTotal = 0, invalid = false
  const count = () => history.length - head
  const oldest = () => history[head]!
  const newestEntry = () => history[history.length - 1]!

  function apply(measurement: Measurement, replay: boolean): InertialUpdateResult {
    const opts = replay ? { replay: true } : undefined
    if (measurement.kind === 'gnss') return ekf.correctGnss(measurement.sample, opts)
    return measurement.kind === 'heading' ? ekf.correctHeading(measurement.sample, opts) : ekf.correctVisualVelocity(measurement.sample, opts)
  }

  function imu(sample: InertialImuSample) {
    if (invalid) return { accepted: false, reason: 'filter-invalid' }
    const result = ekf.predict(sample)
    if (!result.accepted) { invalid = true; return result }
    history.push({ atUs: sample.atUs, imu: { atUs: sample.atUs, angularRateRadS: [...sample.angularRateRadS], specificForceMps2: [...sample.specificForceMps2] }, predicted: ekf.state(), measurements: [] })
    if (count() > historySamples) {
      head++
      if (head >= 64 && head * 2 >= history.length) {
        history.splice(0, head)
        head = 0
      }
    }
    return result
  }

  function fuse(measurement: Measurement, dof: number): DelayedFusionResult {
    const newest = newestEntry()
    const reject = (reason: 'future-measurement' | 'older-than-history' | 'epoch-unaligned' | 'invalid-capture-time' | 'filter-invalid' | 'epoch-capacity-exceeded', delayUs: number | null): DelayedFusionResult => ({ accepted: false, reason, nis: null, dof, epochUs: null, delayUs, replayedSamples: 0, replayRejected: 0 })
    if (invalid) return reject('filter-invalid', null)
    if (!Number.isSafeInteger(measurement.capturedAtUs) || measurement.capturedAtUs < 0) return reject('invalid-capture-time', null)
    const delayUs = newest.atUs - measurement.capturedAtUs
    if (delayUs < -tolerance) return reject('future-measurement', delayUs)
    // The epoch is the nearest retained IMU sample within tolerance of the capture time.
    let index = -1, best = Infinity
    for (let i = history.length - 1; i >= head; i--) {
      const offset = Math.abs(history[i]!.atUs - measurement.capturedAtUs)
      if (offset < best) { best = offset; index = i }
      if (history[i]!.atUs < measurement.capturedAtUs - tolerance) break
    }
    const first = oldest()
    if (index < 0 || best > tolerance) return reject(measurement.capturedAtUs < first.atUs ? 'older-than-history' : 'epoch-unaligned', delayUs)
    if (index === head && first.imu !== null && measurement.capturedAtUs < first.atUs) return reject('older-than-history', delayUs)
    const entry = history[index]!
    if (entry.measurements.length >= delayedFusionModel.maximumMeasurementsPerEpoch) return reject('epoch-capacity-exceeded', delayUs)
    const beforeState = ekf.state()
    const beforeSnap = ekf.snapshot()
    const beforeCounters = { predictions: beforeSnap.predictions, updates: { ...beforeSnap.updates } }
    // Fast-path on-time measurements on the tip entry with no prior measurements: filter is already at entry.predicted.
    const onTimeTip = index === history.length - 1 && entry.measurements.length === 0
    if (!onTimeTip) ekf.restore(entry.predicted)
    const stagedMeasurements = [...entry.measurements, measurement].sort((a, b) => a.capturedAtUs - b.capturedAtUs || a.sequence - b.sequence)
    let own: InertialUpdateResult | null = null, replayRejected = 0, acceptedHeadingInReplay = false, replayedHeadingRejections = 0
    for (const earlier of stagedMeasurements) {
      const result = apply(earlier, earlier !== measurement)
      if (!ekf.snapshot().valid) {
        ekf.restore(beforeState, { counters: beforeCounters })
        return reject('filter-invalid', delayUs)
      }
      if (earlier === measurement) {
        own = result
        if (!result.accepted) break
        if (earlier.kind === 'heading') { acceptedHeadingInReplay = true; replayedHeadingRejections = 0 }
      }
      else if (!result.accepted) {
        replayRejected++
        if (earlier.kind === 'heading' && result.reason === 'innovation-gate') replayedHeadingRejections++
      }
      else if (earlier.kind === 'heading') { acceptedHeadingInReplay = true; replayedHeadingRejections = 0 }
    }
    if (!own!.accepted) {
      const restored = measurement.kind === 'heading' && own!.reason === 'innovation-gate'
        ? { ...beforeState, consecutiveHeadingRejections: beforeState.consecutiveHeadingRejections + 1 }
        : beforeState
      ekf.restore(restored)
      return { ...own!, epochUs: entry.atUs, delayUs, replayedSamples: 0, replayRejected: 0 }
    }
    const stagedPredicted: InertialEkfState[] = []
    for (let i = index + 1; i < history.length; i++) {
      const later = history[i]!
      const predicted = ekf.predict(later.imu!, { replay: true })
      if (!predicted.accepted) {
        ekf.restore(beforeState, { counters: beforeCounters })
        return reject('filter-invalid', delayUs)
      }
      stagedPredicted.push(ekf.state())
      for (const replay of later.measurements) {
        const applied = apply(replay, true)
        if (!ekf.snapshot().valid) {
          ekf.restore(beforeState, { counters: beforeCounters })
          return reject('filter-invalid', delayUs)
        }
        if (!applied.accepted) {
          replayRejected++
          if (replay.kind === 'heading' && applied.reason === 'innovation-gate') replayedHeadingRejections++
        }
        else if (replay.kind === 'heading') { acceptedHeadingInReplay = true; replayedHeadingRejections = 0 }
      }
    }
    // Preserve consecutive heading rejections accumulated since the last accepted heading and
    // include any replayed headings newly rejected by the innovation gate.
    const current = ekf.state()
    const expectedRejections = acceptedHeadingInReplay
      ? replayedHeadingRejections
      : Math.max(current.consecutiveHeadingRejections, beforeState.consecutiveHeadingRejections) + replayedHeadingRejections
    if (current.consecutiveHeadingRejections !== expectedRejections) {
      ekf.restore({ ...current, consecutiveHeadingRejections: expectedRejections })
    }
    entry.measurements = stagedMeasurements
    for (let i = 0; i < stagedPredicted.length; i++) history[index + 1 + i]!.predicted = stagedPredicted[i]!
    const replayedSamples = history.length - 1 - index
    replayedTotal += replayedSamples
    return { ...own!, epochUs: entry.atUs, delayUs, replayedSamples, replayRejected }
  }

  return {
    imu,
    gnss: (sample: InertialGnssSample, capturedAtUs: number) => fuse({ kind: 'gnss', sample: structuredClone(sample), capturedAtUs, sequence: ++sequence }, 6),
    heading: (sample: InertialHeadingSample, capturedAtUs: number) => fuse({ kind: 'heading', sample: { ...sample }, capturedAtUs, sequence: ++sequence }, 1),
    visualVelocity: (sample: InertialVisualVelocitySample, capturedAtUs: number) => fuse({ kind: 'visual-velocity', sample: structuredClone(sample), capturedAtUs, sequence: ++sequence }, 3),
    status: () => {
      let retainedMeasurements = 0
      for (let i = head; i < history.length; i++) retainedMeasurements += history[i]!.measurements.length
      return {
        model: delayedFusionModel.version,
        valid: !invalid && ekf.snapshot().valid,
        oldestEpochUs: oldest().atUs,
        newestEpochUs: newestEntry().atUs,
        retainedSamples: count(),
        retainedMeasurements,
        replayedSamples: replayedTotal,
      }
    },
  }
}
