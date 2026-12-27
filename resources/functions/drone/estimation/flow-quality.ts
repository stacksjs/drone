/**
 * Optical-flow quality and scale, before fusion.
 *
 * Flow sensors report a per-sample image quality (0 to 255 here), which falls over low texture,
 * low light or defocus, where flow becomes noisy and unreliable. The qualifier refuses samples below
 * a minimum quality or beyond the sensor's measurable rate, widens the variance as quality falls,
 * and after a refusal waits for `recoverSamples` good samples in a row before admitting flow again.
 *
 * A lens or focal-length error scales the whole image flow. `estimateFlowScale` fits that scale by
 * least squares against the flow the filter predicts while another source (for example GNSS) holds
 * velocity, and `applyFlowScale` divides it out. All thresholds are declared defaults to be replaced
 * by a sensor's own specification and measured behaviour.
 */
export const flowQualityPolicy = Object.freeze({
  maximumQuality: 255,
  minimumQuality: 60,
  /** Variance grows with (maximumQuality / quality) ** qualityExponent. */
  qualityExponent: 2,
  /** Image flow, before rotation compensation, beyond which the sensor saturates. */
  maximumImageFlowRadS: 7,
  recoverSamples: 5,
})
export interface FlowQualityPolicy {
  readonly maximumQuality: number
  readonly minimumQuality: number
  readonly qualityExponent: number
  readonly maximumImageFlowRadS: number
  readonly recoverSamples: number
  readonly maximumEpochGapMs?: number
}

export interface FlowQualityReport {
  atMs: number
  quality: number
  /** Image flow as the sensor measured it, including rotation. */
  flowRadS: [number, number]
}

export interface FlowQuality { admitted: boolean, variance: number | null, reasons: string[] }

export function createFlowQualityQualifier(baseVariance: number, policy: FlowQualityPolicy = flowQualityPolicy) {
  if (!(Number.isFinite(baseVariance) && baseVariance > 0)) throw new RangeError('Invalid flow base variance')
  if (!policy || typeof policy !== 'object'
    || !Number.isFinite(policy.maximumQuality) || policy.maximumQuality <= 0
    || !Number.isFinite(policy.minimumQuality) || policy.minimumQuality < 0 || policy.minimumQuality > policy.maximumQuality
    || !Number.isFinite(policy.qualityExponent) || policy.qualityExponent < 0
    || !Number.isFinite(policy.maximumImageFlowRadS) || policy.maximumImageFlowRadS <= 0
    || !Number.isSafeInteger(policy.recoverSamples) || policy.recoverSamples < 0
    || (policy.maximumEpochGapMs !== undefined && (!Number.isFinite(policy.maximumEpochGapMs) || policy.maximumEpochGapMs < 0))) {
    throw new RangeError('Invalid flow quality policy')
  }
  const cfg: FlowQualityPolicy = {
    maximumQuality: policy.maximumQuality,
    minimumQuality: policy.minimumQuality,
    qualityExponent: policy.qualityExponent,
    maximumImageFlowRadS: policy.maximumImageFlowRadS,
    recoverSamples: policy.recoverSamples,
    ...(policy.maximumEpochGapMs !== undefined ? { maximumEpochGapMs: policy.maximumEpochGapMs } : {}),
  }
  let lastAtMs = -Infinity, recovering = 0
  const qualityFloor = cfg.minimumQuality > 0 ? cfg.minimumQuality : 1e-6
  return {
    qualify(report: FlowQualityReport): FlowQuality {
      const refuse = (reason: string): FlowQuality => { recovering = cfg.recoverSamples; return { admitted: false, variance: null, reasons: [reason] } }
      if (!report || !Number.isSafeInteger(report.atMs) || report.atMs < 0 || report.atMs <= lastAtMs || !Number.isFinite(report.quality) || report.quality < 0 || report.quality > cfg.maximumQuality
        || !Array.isArray(report.flowRadS) || report.flowRadS.length !== 2 || !report.flowRadS.every(Number.isFinite)) return refuse('flow-quality-invalid')
      if (cfg.maximumEpochGapMs !== undefined && lastAtMs !== -Infinity && report.atMs - lastAtMs > cfg.maximumEpochGapMs) {
        recovering = cfg.recoverSamples
      }
      lastAtMs = report.atMs
      if (report.quality < cfg.minimumQuality) return refuse('flow-low-quality')
      if (Math.hypot(...report.flowRadS) > cfg.maximumImageFlowRadS) return refuse('flow-saturated')
      if (recovering > 0) { recovering--; return { admitted: false, variance: null, reasons: ['flow-recovering'] } }
      return { admitted: true, variance: baseVariance * (cfg.maximumQuality / Math.max(report.quality, qualityFloor)) ** cfg.qualityExponent, reasons: [] }
    },
  }
}

export interface FlowScaleEstimate {
  scale: number
  /**
   * Rotation between predicted and measured flow. It absorbs a sensor mounting yaw error and the
   * filter's own heading error alike, so it is reported, not applied.
   */
  rotationRad: number
  standardError: number
  samples: number
}

/**
 * Least-squares similarity fit, measured = scale * R(rotation) * predicted, pooled over samples.
 * Fitting the rotation keeps a heading error in the reference from shrinking the scale by its
 * cosine, as a plain dot-product fit would. Returns null with too few samples or too little flow.
 */
export function estimateFlowScale(pairs: readonly { measuredRadS: [number, number], predictedRadS: [number, number] }[], minimum = { samples: 50, sumSquaredRadS2: 1 }): FlowScaleEstimate | null {
  const usable = pairs.filter(pair => [...pair.measuredRadS, ...pair.predictedRadS].every(Number.isFinite))
  let dot = 0, cross = 0, pp = 0
  for (const { measuredRadS: m, predictedRadS: p } of usable) {
    dot += m[0] * p[0] + m[1] * p[1]
    cross += m[1] * p[0] - m[0] * p[1]
    pp += p[0] * p[0] + p[1] * p[1]
  }
  if (usable.length < minimum.samples || pp < minimum.sumSquaredRadS2) return null
  const a = dot / pp, b = cross / pp
  const scale = Math.hypot(a, b)
  if (!(scale > 0.5 && scale < 2)) return null
  let residual = 0
  for (const { measuredRadS: m, predictedRadS: p } of usable) residual += (m[0] - a * p[0] + b * p[1]) ** 2 + (m[1] - b * p[0] - a * p[1]) ** 2
  return { scale, rotationRad: Math.atan2(b, a), standardError: Math.sqrt(residual / Math.max(1, 2 * usable.length - 2) / pp), samples: usable.length }
}

export function applyFlowScale(flowRadS: [number, number], scale: number): [number, number] {
  if (!(Number.isFinite(scale) && scale > 0.5 && scale < 2)) throw new RangeError('Invalid flow scale')
  return [flowRadS[0] / scale, flowRadS[1] / scale]
}
