import { expect, test } from 'bun:test'
import { reviewGround } from '../../resources/functions/drone/agriculture/ground-review'
import { samplingReview } from '../../scripts/seed-scouting-review'

const patch = [18, 19, 20, 26, 27, 28]

async function compare(grid: number, scene: 10 | 20 | 'loss') {
  const { files, screen, blank } = await samplingReview(grid, scene)
  expect(screen).toMatchObject({ currentAlerts: 0, pestVerified: false, treatmentAuthorized: false })
  expect(screen.registration.unknownPixels).toBe(0)
  expect(screen.registration.reusedPixelCells).toBeUndefined()
  expect(screen.alignment?.passed).toBe(true)
  expect(blank.match(/,unchecked\n/g)).toHaveLength(64)
  expect(blank).not.toMatch(/flagged|clear|unknown/)
  const review = await reviewGround(files.map(f => new File([f.contents], f.path)), screen.manifestSha256)
  expect(review.totals.unchecked).toBe(0)
  expect(review.totals.unknownCoverage).toBe(screen.unknownCells)
  return review
}

// Pin the failures of the current rule so a density change must account
// for both scene placements, lost coverage and real signal removal.
for (const grid of [3, 6]) {
  test('registered ' + grid + 'x' + grid + ' screen is sensitive to the placement of unchanged stripes', async () => {
    const falseLoss = await compare(grid, grid === 3 ? 10 : 20)
    expect(falseLoss.totals).toMatchObject({ comparable: 64, falseAlarms: 6, misses: 0, bothGroupsChecked: true })
    expect(falseLoss.sites.filter(s => s.status === 'False alarm').map(s => s.sample)).toEqual(patch.map(i => 'cell-' + i))
    const flat = await compare(grid, grid === 3 ? 20 : 10)
    expect(flat.totals).toMatchObject({ comparable: 0, unknownCoverage: 64, unknown: { absent: 64 }, bothGroupsChecked: false })
    expect(flat.sites.every(s => s.status === 'Unknown survey')).toBe(true)
  }, 15000)

  test('registered ' + grid + 'x' + grid + ' screen finds the same six removed solid cells', async () => {
    const loss = await compare(grid, 'loss')
    expect(loss.totals).toMatchObject({ comparable: 64, falseAlarms: 0, misses: 0, flagged: { present: 6 }, clear: { absent: 58 } })
    expect(loss.sites.filter(s => s.status === 'Found').map(s => s.sample)).toEqual(patch.map(i => 'cell-' + i))
  }, 15000)
}
