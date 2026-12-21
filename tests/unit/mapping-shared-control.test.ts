import { expect, test } from 'bun:test'
import { sharedControlPlan } from '../../resources/functions/drone/mapping/shared-control'
import { controlReview } from '../../scripts/qualify-control-layout'
import { stripStations } from '../../scripts/qualify-strip-map'

const frames = stripStations()
for (const layout of ['inside', 'extended'] as const) {
  test(layout + ' keeps checks independent and predicts single-marker losses', () => {
    const { summary, controls, checks, cells, photos } = sharedControlPlan(frames, layout)
    const inside = layout === 'inside'
    expect(summary).toMatchObject({
      observations: inside ? 5774 : 4592, minViews: 6, minAfterLoss: inside ? 0 : 4,
      criticalControls: inside ? 8 : 0, worstMissingM2: inside ? 349.658042 : 0,
      criticalChecks: inside ? 146 : 210, worstLostCheckCells: inside ? 5 : 4,
    })
    expect(summary.outsideControls + summary.outsideChecks).toBe(inside ? 0 : 136)
    const sites = new Set([...controls, ...checks].map(p => p.eastMm + ',' + p.southMm))
    expect(sites.size).toBe(controls.length + checks.length)
    for (const [index, photo] of photos.entries()) {
      const frame = frames[index]!, a = photo.control[0]!, b = photo.control[2]!
      expect(a.eastMm >= frame.left && a.southMm >= frame.top && b.eastMm <= frame.right && b.southMm <= frame.bottom).toBe(true)
      expect(photo.checks.length).toBeGreaterThanOrEqual(4)
      expect(photo.checks.every(p => p.eastMm > a.eastMm && p.eastMm < b.eastMm && p.southMm > a.southMm && p.southMm < b.southMm)).toBe(true)
    }
    const sw = controls.find(p => p.eastMm === 0 && p.southMm === 400000)!
    let pixels = 0, minimum = Infinity
    for (const tile of cells) {
      const x = (tile.left + tile.right) / 2, y = (tile.top + tile.bottom) / 2
      const views = photos.filter(({ control: c }) => c[0]!.eastMm < x && x < c[2]!.eastMm && c[0]!.southMm < y && y < c[2]!.southMm)
      expect(views.length).toBe(tile.views)
      for (const p of new Set(views.flatMap(v => v.control))) {
        const count = views.filter(v => !v.control.includes(p)).length
        minimum = Math.min(minimum, count)
        expect(tile.critical.includes(p)).toBe(count === 0)
        if (p === sw && !count) {
          const centres = (mm: number) => Math.ceil((mm - 250) / 500)
          pixels += (centres(tile.right) - centres(tile.left)) * (centres(tile.bottom) - centres(tile.top))
        }
      }
    }
    expect(minimum).toBe(summary.minAfterLoss)
    expect(pixels).toBe(inside ? 1368 : 0)
    const worst = checks.reduce((a, b) => a.lostCells > b.lostCells ? a : b)
    const remaining = checks.filter(p => p !== worst)
    let uncovered = 0
    for (let x = 2500; x < 250000; x += 5000) for (let y = 2500; y < 400000; y += 5000) {
      if (!remaining.some(p => (Math.abs(x - p.eastMm) + 2500) ** 2 + (Math.abs(y - p.southMm) + 2500) ** 2 <= 20000 ** 2)) uncovered++
    }
    expect(uncovered).toBe(summary.worstLostCheckCells)
    const review = controlReview(layout)
    expect(review.summary).toEqual(summary)
    expect(review.svg).toContain(inside ? 'href="extended.svg"' : 'href="inside.svg"')
  })
}

test('rejects unsafe coordinates, sparse marks and incomplete coverage', () => {
  expect(() => sharedControlPlan([{ ...frames[0]!, top: NaN }], 'inside')).toThrow('bounds')
  expect(() => sharedControlPlan([{ ...frames[0]!, right: frames[0]!.left + 1000 }], 'inside')).toThrow('Too little')
  expect(() => sharedControlPlan(frames.slice(0, 1), 'inside')).toThrow('Incomplete')
})
