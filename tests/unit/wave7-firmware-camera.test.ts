import { describe, expect, test } from 'bun:test'
import { inspectRuntimeCapture } from '../../resources/functions/drone/runtime/capture'
import { commandFrame, encodeRuntimeFrame, runtimeFlags, type RuntimeFrame } from '../../resources/functions/drone/runtime/protocol'

const statusFrame = (overrides: Partial<RuntimeFrame> = {}): RuntimeFrame => ({
  ...commandFrame('hello', 1, 12n, 77n),
  kind: 'status',
  sampleTimeUs: 1000n,
  ticks: 1,
  sample: -999,
  flags: runtimeFlags.synthetic | runtimeFlags.neutralOnly | runtimeFlags.sampleValid,
  stateBytes: 88,
  ...overrides,
})

describe('Wave 7 Chunk 2 runtime capture hardening', () => {
  test('inspectRuntimeCapture rejects inconsistent lease flags and excessive leaseUs', () => {
    const leasedWithoutUs = encodeRuntimeFrame(statusFrame({ flags: 67 | runtimeFlags.leased, leaseUs: 0 }))
    const usWithoutLeased = encodeRuntimeFrame(statusFrame({ flags: 67, leaseUs: 1000 }))
    const excessiveLease = encodeRuntimeFrame(statusFrame({ flags: 67 | runtimeFlags.leased, leaseUs: 2_000_000 }))
    expect(() => inspectRuntimeCapture(leasedWithoutUs)).toThrow('No compatible')
    expect(() => inspectRuntimeCapture(usWithoutLeased)).toThrow('No compatible')
    expect(() => inspectRuntimeCapture(excessiveLease)).toThrow('No compatible')
  })

  test('inspectRuntimeCapture counts corrupt DS candidates and non-monotonic frames', () => {
    const good1 = encodeRuntimeFrame(statusFrame({ sequence: 2, ticks: 2, sampleTimeUs: 2000n }))
    const good2 = encodeRuntimeFrame(statusFrame({ sequence: 1, ticks: 1, sampleTimeUs: 1000n }))
    const badDs = new Uint8Array(128)
    badDs[0] = 68 // 'D'
    badDs[1] = 83 // 'S'
    const combined = new Uint8Array(badDs.length + good1.length + good2.length)
    combined.set(badDs, 0)
    combined.set(good1, badDs.length)
    combined.set(good2, badDs.length + good1.length)
    const report = inspectRuntimeCapture(combined)
    expect(report.frames).toBe(2)
    expect(report.corruptCandidates).toBeGreaterThanOrEqual(1)
    expect(report.nonMonotonicFrames).toBe(1)
  })
})
