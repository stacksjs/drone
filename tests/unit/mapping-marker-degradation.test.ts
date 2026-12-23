import { expect, test } from 'bun:test'
import type { Degradation } from '../../scripts/marker-degradation'
import { degradations, degradeMarkers } from '../../scripts/marker-degradation'

/** The worst level that must still read every face. Beyond it, faces may go missing but never change ID. */
const readable: Record<Degradation, number> = { motion: 8, defocus: 2, glare: 0, contrast: 60, corner: 2, bar: 0 }

for (const kind of Object.keys(degradations) as Degradation[])
  test(`increasing ${kind} loses marks before it can ever change one`, () => {
    let previous = Infinity
    for (const level of degradations[kind].levels) {
      const result = degradeMarkers(kind, level)
      expect(result.wrongIds).toBe(0)
      expect(result.matches + result.missed + result.misplaced).toBe(608)
      expect(result.matches).toBeLessThanOrEqual(previous)
      previous = result.matches
      if (kind === 'contrast' ? level >= readable[kind] : level <= readable[kind]) expect(result.matches).toBe(608)
      // Only a chipped corner can move a centre, because it moves the outline the centre comes from.
      if (kind !== 'corner') expect(result.misplaced).toBe(0)
      expect(result.maxErrorPx).toBeLessThan(1.5)
    }
    // The hardest level must be hard enough to test the refusal.
    expect(previous).toBe(0)
  }, 60_000)
