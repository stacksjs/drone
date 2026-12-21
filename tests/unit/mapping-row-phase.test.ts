import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { reviewGround } from '../../resources/functions/drone/agriculture/ground-review'
import { scoutRegisteredMaps } from '../../resources/functions/drone/agriculture/pests-export'
import { writeCellTrace } from '../../resources/functions/drone/mapping/cell-trace'
import { registerRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'
import { rowPhaseInputs } from '../../scripts/seed-row-phase'

for (const pixel of [125, 50] as const)
  test('unchanged rows stay unknown beside a growing patch at ' + pixel + ' mm per pixel', async () => {
    const root = mkdtempSync(join(tmpdir(), 'row-phase-'))
    try {
      const { plan, input } = await rowPhaseInputs(root, pixel)
      const maps = join(root, 'maps'), scout = join(root, 'scout')
      const receipt = await registerRgbCampaign(plan, input, maps)
      const trace = await writeCellTrace(maps, receipt.manifestSha256, 'cell-19', join(root, 'trace'))
      const screen = await scoutRegisteredMaps(maps, receipt.manifestSha256, 3000, scout)
      const report = JSON.parse(readFileSync(join(scout, 'report.json'), 'utf8'))
      const [first, last] = trace.visits
      expect(first).toMatchObject({ green: 100, repeated: 0, fineMeanDn: pixel === 125 ? 34 : 42.5 })
      expect(last).toMatchObject({ green: null, repeated: 0, withheld: true, fineMeanDn: pixel === 125 ? 34 : 26 })
      expect(first!.surroundingMeanDn! - last!.surroundingMeanDn!).toBe(pixel === 125 ? 7 : 34)
      expect(first!.weightedMeanDn! - last!.weightedMeanDn!).toBeCloseTo(pixel === 125 ? 5.1408 : 15.394, 4)
      expect(Math.abs(first!.staggeredMeanDn! - last!.staggeredMeanDn!)).toBeLessThanOrEqual(4)
      const unchanged = [18, 19, 20, 26, 27, 28]
      expect(screen.registration.unsupportedCellsByVisit).toEqual([[], unchanged, unchanged])
      const removed = [42, 43, 44, 45, 50, 51, 52, 53]
      for (const [day, losses] of [[43, 44, 51, 52], removed].entries()) {
        expect(report.timeline[day].grid).toEqual(Array.from({ length: 64 }, (_, i) =>
          unchanged.includes(i) ? -1 : losses.includes(i) ? 1 : 0))
      }
      expect(screen.alignment?.passed).toBe(true)
      expect(screen).toMatchObject({ unknownCells: 6, currentAlerts: 1, pestVerified: false, treatmentAuthorized: false })
      expect(report.crossings[0]).toMatchObject({ beforeCells: 4, afterCells: 8 })
      const blank = readFileSync(join(scout, 'blind/checks.csv'), 'utf8')
      const files = ['manifest.json', 'survey.csv', 'blind/locations.geojson', 'registration.json'].map(path =>
        new File([readFileSync(join(scout, path), 'utf8')], path.replace('blind/', '')))
      expect(blank).not.toMatch(/flagged|clear|unknown/)
      const answers = blank.replace(/cell-(\d+),unchecked/g, (_, id) =>
        'cell-' + id + (removed.includes(Number(id)) ? ',present' : ',absent'))
      files.push(new File([answers], 'ground-checks.csv'))
      const review = await reviewGround(files, screen.manifestSha256)
      expect(review.totals).toMatchObject({ comparable: 58, unknownCoverage: 6, falseAlarms: 0, misses: 0, flagged: { present: 8 } })
      expect(review.sites.find(site => site.sample === 'cell-19')).toMatchObject({ unsupportedLoss: true, status: 'Unknown survey' })
    }
    finally { rmSync(root, { recursive: true, force: true }) }
  })
