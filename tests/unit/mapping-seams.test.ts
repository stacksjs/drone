import { expect, test } from 'bun:test'
import { seamSupport } from '../../resources/functions/drone/mapping/seam'
import { sharedHomeSurvey } from '../../scripts/qualify-farm-optics'

function photo(flight: number, startM = 0, endM = 10, marginM = 2) {
  return { flight, startM, endM, marginM }
}

test('side-specific second widest crossing and coincident ends determine the common strip', () => {
  const west = [photo(1, 0, 10, 9), photo(2, 0, 4), photo(2, 4, 10, 1)]
  const east = [photo(3), photo(4), photo(5)]
  const review = seamSupport(10, west, east)
  expect(review).toMatchObject({ lengthM: 10, minViews: 2, radiusM: 1, unsupportedM: 0 })
  expect(review.losses[1]).toEqual({ flight: 2, gaps: [{ startM: 0, endM: 10 }], additionalUnsupportedM: 10 })
  expect(review.losses[2]!.additionalUnsupportedM).toBe(0)
  west[2]!.startM = 4.001
  const gap = seamSupport(10, west, east)
  expect(gap.radiusM).toBe(0)
  expect(gap.unsupportedM).toBeCloseTo(.001, 10)
  expect(gap.losses[0]!.additionalUnsupportedM).toBeCloseTo(9.999, 10)
  expect(seamSupport(10, [], east).unsupportedM).toBe(10)
})

test('all subsets of overlapping photos match independent one-metre checks after each flight loss', () => {
  const images = [photo(1), photo(1, 2, 8), photo(2, 0, 6), photo(3, 4, 10),
    photo(1, 0, 3), photo(4), photo(5, 0, 5), photo(6, 2, 10), photo(7, 5, 10)]
  for (let mask = 0; mask < 1 << images.length; mask++) {
    const selected = images.filter((_, i) => mask & (1 << i))
    const sides = [selected.filter(p => images.indexOf(p) < 4), selected.filter(p => images.indexOf(p) >= 4)] as const
    function missing(drop: number) {
      let length = 0
      for (let x = .5; x < 10; x++)
        if (sides.some(side => side.filter(p => p.flight !== drop && p.startM < x && x < p.endM).length < 2)) length++
      return length
    }
    const report = seamSupport(10, ...sides)
    expect(report.unsupportedM).toBe(missing(0))
    for (const loss of report.losses) expect(loss.additionalUnsupportedM).toBe(missing(loss.flight) - missing(0))
  }
})

test('the same optical coverage can have different dependence on each flight', () => {
  const original = sharedHomeSurvey(), split = sharedHomeSurvey('six-loaded'), seven = sharedHomeSurvey('seven-loaded')
  for (const { seams, sites, packs } of [original, split, seven]) {
    expect(seams.segments).toHaveLength(sites + 2 * (sites - 1))
    expect(seams.lengthM).toBeCloseTo(400 + 250 * (sites - 1))
    expect(seams.flightLosses).toHaveLength(packs)
    expect(seams).toMatchObject({ minViews: 6, unsupportedM: 0, alignmentVerified: false, stitchingVerified: false })
  }
  expect(original.seams.radiusM).toBeCloseTo(21.46857)
  expect(split.seams.radiusM).toBe(original.seams.radiusM)
  expect(original.seams.flightLosses[1]!.additionalUnsupportedM).toBeCloseTo(136.86)
  expect(split.seams.flightLosses.every(loss => !loss.additionalUnsupportedM)).toBe(true)
  expect(seven.seams.radiusM).toBeCloseTo(22.65905)
  expect(seven.seams.flightLosses[1]!.additionalUnsupportedM).toBeCloseTo(130.91)
})

test('reject invalid crossing data', () => {
  for (const bad of [photo(0), photo(1, -1), photo(1, 1, 1), photo(1, 2, 11), photo(1, 0, 1, NaN)])
    expect(() => seamSupport(10, [bad], [])).toThrow()
  expect(() => seamSupport(Infinity, [], [])).toThrow()
  expect(() => seamSupport(10, Array(513).fill(photo(1)), [])).toThrow()
})
