import { describe, expect, test } from 'bun:test'
import { applyFlowScale, createFlowQualityQualifier, estimateFlowScale, flowQualityPolicy } from '../../resources/functions/drone/estimation/flow-quality'
import { flowQualityCampaign, runFlowQualityCampaign } from '../fixtures/estimation/flow-quality-campaign'

describe('optical-flow quality and scale', () => {
  test('refuses low-quality and saturated flow, widens variance as quality falls and waits to recover', () => {
    expect(() => createFlowQualityQualifier(0)).toThrow('Invalid flow base variance')
    const q = createFlowQualityQualifier(0.001)
    expect(q.qualify({ atMs: 0, quality: 255, flowRadS: [0.2, 0] })).toEqual({ admitted: true, variance: 0.001, reasons: [] })
    expect(q.qualify({ atMs: 50, quality: 127.5, flowRadS: [0.2, 0] }).variance).toBeCloseTo(0.004, 12)
    expect(q.qualify({ atMs: 100, quality: 40, flowRadS: [0.2, 0] }).reasons).toEqual(['flow-low-quality'])
    for (let i = 0; i < flowQualityPolicy.recoverSamples; i++) expect(q.qualify({ atMs: 150 + 50 * i, quality: 200, flowRadS: [0.2, 0] }).reasons).toEqual(['flow-recovering'])
    expect(q.qualify({ atMs: 400, quality: 200, flowRadS: [0.2, 0] }).admitted).toBe(true)
    expect(q.qualify({ atMs: 450, quality: 200, flowRadS: [6, 4] }).reasons).toEqual(['flow-saturated'])
    expect(q.qualify({ atMs: 450, quality: 200, flowRadS: [0.2, 0] }).reasons).toEqual(['flow-quality-invalid'])
    expect(q.qualify({ atMs: 500, quality: 300, flowRadS: [0.2, 0] }).reasons).toEqual(['flow-quality-invalid'])
  })

  test('fits scale and rotation together, so a heading error does not shrink the scale', () => {
    const angle = 0.2, scale = 1.08
    const pairs = Array.from({ length: 100 }, (_, i) => {
      const p: [number, number] = [0.3 * Math.cos(i / 7), 0.25 * Math.sin(i / 5)]
      return { predictedRadS: p, measuredRadS: [scale * (Math.cos(angle) * p[0] - Math.sin(angle) * p[1]), scale * (Math.sin(angle) * p[0] + Math.cos(angle) * p[1])] as [number, number] }
    })
    const fit = estimateFlowScale(pairs)!
    expect(fit.scale).toBeCloseTo(scale, 12)
    expect(fit.rotationRad).toBeCloseTo(angle, 12)
    expect(fit.standardError).toBeLessThan(1e-12)
    expect(estimateFlowScale(pairs.slice(0, 20))).toBeNull()
    expect(estimateFlowScale(pairs.map(p => ({ ...p, predictedRadS: [p.predictedRadS[0] / 100, p.predictedRadS[1] / 100] as [number, number] })))).toBeNull()
    expect(applyFlowScale([0.54, -0.27], 1.08)).toEqual([0.5, -0.25])
    expect(() => applyFlowScale([0.5, 0], 3)).toThrow('Invalid flow scale')
  })

  test('calibrated, qualified flow stays consistent through scale error and low texture', () => {
    const naive = runFlowQualityCampaign('naive'), qualified = runFlowQualityCampaign('qualified')
    expect(Math.abs(qualified.scaleEstimate! - flowQualityCampaign.scale)).toBeLessThan(0.02)
    // Low-texture samples are refused before fusion instead of reaching the filter gate.
    expect(qualified.flowNotAdmitted).toBeGreaterThan(100)
    expect(qualified.flowRejected).toBe(0)
    expect(naive.flowRejected).toBeGreaterThan(30)
    expect(naive.maxNormalizedOutageError).toBeGreaterThan(3)
    expect(qualified.maxNormalizedOutageError).toBeLessThan(2)
    expect(qualified.finalHorizontalErrorM).toBeLessThan(naive.finalHorizontalErrorM)
  })
})
