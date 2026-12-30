import { expect, test } from 'bun:test'
import type { SitePoint } from '../../resources/functions/drone/vehicles/ground/site-coverage'
import { planSiteCoverage, pointInPolygon, segmentSegmentDistance } from '../../resources/functions/drone/vehicles/ground/site-coverage'

const edgesOf = (polygon: SitePoint[]) => polygon.map((a, i) => [a, polygon[(i + 1) % polygon.length]!] as const)
const distanceToPolygon = (a: SitePoint, b: SitePoint, polygon: SitePoint[]) => Math.min(...edgesOf(polygon).map(([c, d]) => segmentSegmentDistance(a, b, c, d)))

test('a rectangle gives boustrophedon lanes held one headland from every edge', () => {
  const plan = planSiteCoverage({ boundaryM: [[0, 0], [10, 0], [10, 6], [0, 6]], swathM: 1, headlandM: 1, clearanceM: 0.3, laneHeadingRad: 0 })
  expect(plan.lanes).toBe(5)
  const lanes = plan.legs.filter(l => l.kind === 'lane').map(l => l.pointsM.map(p => p.map(n => Number(n.toFixed(9)))))
  expect(lanes).toEqual([[[1, 1], [9, 1]], [[9, 2], [1, 2]], [[1, 3], [9, 3]], [[9, 4], [1, 4]], [[1, 5], [9, 5]]])
  expect(plan.laneM).toBeCloseTo(40, 9)
  expect(plan.transitM).toBeCloseTo(4, 9)
  expect(plan.workableAreaM2).toBe(60)
  expect(plan.modeledCoverageFraction).toBeCloseTo(40 / 60, 9)
  // The default heading follows the longest edge.
  expect(planSiteCoverage({ boundaryM: [[0, 0], [10, 0], [10, 6], [0, 6]], swathM: 1, headlandM: 1, clearanceM: 0.3 }).laneHeadingRad).toBe(0)
})

test('a keep-out splits lanes, keeps the swath edge clear and is never crossed in transit', () => {
  const boundary: SitePoint[] = [[0, 0], [20, 0], [20, 12], [0, 12]], zone: SitePoint[] = [[8, 4], [12, 4], [12, 8], [8, 8]]
  const plan = planSiteCoverage({ boundaryM: boundary, swathM: 1, headlandM: 1, clearanceM: 0.4, keepOutM: [zone], laneHeadingRad: 0 })
  expect(plan.pieces).toBeGreaterThan(plan.lanes)
  for (const leg of plan.legs) {
    for (let i = 1; i < leg.pointsM.length; i++) {
      const [a, b] = [leg.pointsM[i - 1]!, leg.pointsM[i]!]
      const needed = leg.kind === 'lane' ? 0.5 + 0.4 : 0.4
      expect(distanceToPolygon(a, b, zone)).toBeGreaterThanOrEqual(needed - 1e-6)
      expect(distanceToPolygon(a, b, boundary)).toBeGreaterThanOrEqual((leg.kind === 'lane' ? 1 : 0.4) - 1e-6)
    }
  }
  // Every lane piece is driven exactly once.
  expect(plan.legs.filter(l => l.kind === 'lane')).toHaveLength(plan.pieces)
  expect(plan.workableAreaM2).toBe(240 - 16)
})

test('a transit blocked by a keep-out bends around its corners', () => {
  // One lane on each side of a wall-like keep-out: the straight transit between them would cross it.
  const boundary: SitePoint[] = [[0, 0], [10, 0], [10, 10], [0, 10]], wall: SitePoint[] = [[0.2, 4.5], [8.5, 4.5], [8.5, 5.5], [0.2, 5.5]]
  const plan = planSiteCoverage({ boundaryM: boundary, swathM: 1, headlandM: 1, clearanceM: 0.3, keepOutM: [wall], laneHeadingRad: Math.PI / 2 })
  const bent = plan.legs.filter(l => l.kind === 'transit' && l.pointsM.length > 2)
  expect(bent.length).toBeGreaterThan(0)
  for (const leg of bent) for (let i = 1; i < leg.pointsM.length; i++) expect(distanceToPolygon(leg.pointsM[i - 1]!, leg.pointsM[i]!, wall)).toBeGreaterThanOrEqual(0.3 - 1e-6)
})

test('a keep-out with a sharp tip is passed around the tip', () => {
  const boundary: SitePoint[] = [[0, 0], [60, 0], [60, 40], [0, 40]], wedge: SitePoint[] = [[26, 0], [34, 0], [30, 30]]
  const plan = planSiteCoverage({ boundaryM: boundary, swathM: 1, headlandM: 2, clearanceM: 0.8, keepOutM: [wedge], laneHeadingRad: Math.PI / 2 })
  for (const leg of plan.legs) for (let i = 1; i < leg.pointsM.length; i++) expect(distanceToPolygon(leg.pointsM[i - 1]!, leg.pointsM[i]!, wedge)).toBeGreaterThanOrEqual(0.8 - 1e-6)
})

test('a concave site keeps lanes inside and routes transits around the reflex corner', () => {
  const boundary: SitePoint[] = [[0, 0], [12, 0], [12, 4], [4, 4], [4, 12], [0, 12]]
  const plan = planSiteCoverage({ boundaryM: boundary, swathM: 1, headlandM: 0.8, clearanceM: 0.3, laneHeadingRad: 0 })
  for (const leg of plan.legs) for (let i = 1; i < leg.pointsM.length; i++) {
    const [a, b] = [leg.pointsM[i - 1]!, leg.pointsM[i]!]
    expect(pointInPolygon([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2], boundary)).toBe(true)
    expect(distanceToPolygon(a, b, boundary)).toBeGreaterThanOrEqual(0.3 - 1e-6)
  }
  expect(plan.modeledCoverageFraction).toBeGreaterThan(0.5)
})

test('invalid sites are refused before planning', () => {
  const square: SitePoint[] = [[0, 0], [10, 0], [10, 10], [0, 10]]
  expect(() => planSiteCoverage({ boundaryM: [[0, 0], [10, 10], [10, 0], [0, 10]], swathM: 1, headlandM: 1, clearanceM: 0.3 })).toThrow('Invalid site coverage')
  expect(() => planSiteCoverage({ boundaryM: square, swathM: 0.1, headlandM: 1, clearanceM: 0.3 })).toThrow('Invalid site coverage')
  expect(() => planSiteCoverage({ boundaryM: [[0, 0], [600, 0], [0, 10]], swathM: 1, headlandM: 1, clearanceM: 0.3 })).toThrow('Invalid site coverage')
  expect(() => planSiteCoverage({ boundaryM: square, swathM: 1, headlandM: 6, clearanceM: 0.3 })).toThrow('no usable lane')
  // A keep-out that seals one region off leaves pieces that cannot be reached.
  expect(() => planSiteCoverage({ boundaryM: square, swathM: 1, headlandM: 1, clearanceM: 0.3, keepOutM: [[[-1, 4], [11, 4], [11, 5], [-1, 5]]], laneHeadingRad: 0 })).toThrow('cannot reach every lane piece')
})
