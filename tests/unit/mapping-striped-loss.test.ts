import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { reviewGround } from '../../resources/functions/drone/agriculture/ground-review'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { scoutRegisteredMaps } from '../../resources/functions/drone/agriculture/pests-export'
import { writeCellTrace } from '../../resources/functions/drone/mapping/cell-trace'
import { registerRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'

// Six cells of 50 mm rows can change. Six cells two rows further south never do.
const source = 'tests/fixtures/agriculture/unchanged-stripes', changing = [18, 19, 20, 26, 27, 28]
interface Scene { grid: 3 | 6, plantMm: 15 | 30, phaseMm: number, shiftMm: number, remaining: number, removal: 'thin' | 'rows' }

async function photograph(origin: number, scene: Scene, later: boolean) {
  const image = createImageData(60, 60, { hasAlpha: true, bitDepth: 8 })
  const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c))
  for (let row = 0; row < 60; row++) for (let column = 0; column < 60; column++) {
    const x = column * 25 + origin, y = row * 25 - 148
    let changed = 0, steady = 0
    for (let start = 300 + scene.phaseMm, plant = 0; start < 750; start += 50, plant++) {
      const width = overlap(x, x + 25, start, start + scene.plantMm)
      steady += width
      if (!later) changed += width
      else if (scene.removal === 'thin') changed += width * scene.remaining
      else if (plant % 3 < Math.round(3 * scene.remaining)) changed += width
    }
    const area = changed * overlap(y, y + 25, 300, 600) + steady * overlap(y, y + 25, 750, 1050)
    image.data.set([100, 100 + Math.round(85 * area / 625), 100, 255], 4 * (row * 60 + column))
  }
  return encode(image, 'png')
}

async function survey<T>(scene: Scene, read: (root: string, maps: string, digest: string, grid: number[]) => Promise<T>) {
  const root = mkdtempSync(join(tmpdir(), 'striped-loss-'))
  try {
    const route = { ...JSON.parse(readFileSync(join(source, 'route.json'), 'utf8')), samplesPerSide: scene.grid }
    const plan = JSON.stringify(route), campaign = JSON.parse(readFileSync(join(source, 'campaign.json'), 'utf8'))
    campaign.routeSha256 = pestHash(plan)
    for (const visit of campaign.visits) {
      const origin = -148 + (visit.sequence ? scene.shiftMm : 0), image = visit.images[0]
      const bytes = await photograph(origin, scene, visit.sequence > 0)
      for (const point of [...image.registration.control, ...image.registration.checks]) {
        point.x = (point.eastMm - route.westMm - origin) / 25
        point.y = (route.northMm - point.northMm + 148) / 25
      }
      visit.triggers[0].imageSha256 = pestHash(bytes)
      writeFileSync(join(root, image.captureId + '.png'), bytes)
    }
    writeFileSync(join(root, 'route.json'), plan)
    writeFileSync(join(root, 'campaign.json'), JSON.stringify(campaign))
    const maps = join(root, 'maps')
    const { manifestSha256 } = await registerRgbCampaign(join(root, 'route.json'), join(root, 'campaign.json'), maps)
    await scoutRegisteredMaps(maps, manifestSha256, 3000, join(root, 'scout'))
    const report = JSON.parse(readFileSync(join(root, 'scout/report.json'), 'utf8'))
    return await read(root, maps, manifestSha256, report.timeline.at(-1).grid)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}

/** A miss is a changed cell called clear. Unknown is reported separately and is never a success. */
async function sweep(grid: 3 | 6, plantMm: 15 | 30, remaining: number, removal: Scene['removal']) {
  const tally = { flagged: 0, unknown: 0, missed: 0, falseAlarms: 0 }
  for (const phaseMm of [0, 10, 20, 30]) for (const shiftMm of [0, 10, 21]) {
    await survey({ grid, plantMm, phaseMm, shiftMm, remaining, removal }, async (_root, _maps, _digest, cells) => {
      for (const cell of changing) {
        if (cells[cell] === 1) tally.flagged++
        else if (cells[cell] === -1) tally.unknown++
        else tally.missed++
        if (cells[cell + 24] === 1) tally.falseAlarms++
      }
    })
  }
  return tally
}

for (const grid of [3, 6] as const) for (const plantMm of [15, 30] as const)
  test(`losing 67 to 100% of ${plantMm} mm plants is never clear on a ${grid}x${grid} grid`, async () => {
    for (const [remaining, removal] of [[0, 'thin'], [0.25, 'thin'], [1 / 3, 'rows']] as const) {
      const tally = await sweep(grid, plantMm, remaining, removal)
      expect(tally).toMatchObject({ missed: 0, falseAlarms: 0 })
      expect(tally.flagged + tally.unknown).toBe(72)
      expect(tally.flagged).toBeGreaterThan(0)
    }
  }, 60_000)

test('unchanged rows are never flagged and never called a hidden loss at any grid phase', async () => {
  for (const grid of [3, 6] as const) for (const phaseMm of [0, 10, 20, 30]) for (const shiftMm of [0, 5, 10, 21])
    await survey({ grid, plantMm: 15, phaseMm, shiftMm, remaining: 1, removal: 'thin' }, async (root, maps, digest, cells) => {
      expect(cells).not.toContain(1)
      for (const cell of [18, 20, 27]) {
        const trace = await writeCellTrace(maps, digest, 'cell-' + cell, join(root, 'trace-' + cell))
        expect(trace.visits[1]!.lossMayBeHidden).toBeUndefined()
      }
    })
}, 90_000)

test('a loss between the sampling points is unknown with its reason, through trace and blind review', async () => {
  await survey({ grid: 3, plantMm: 15, phaseMm: 30, shiftMm: 10, remaining: 0.25, removal: 'thin' }, async (root, maps, digest, cells) => {
    const hidden = changing.filter(cell => cells[cell] === -1)
    expect(hidden.length).toBe(6)
    const trace = await writeCellTrace(maps, digest, 'cell-' + hidden[0], join(root, 'trace'))
    // Not one centre saw a plant on the first visit, although the ground was clearly green.
    expect(trace.visits[0]).toMatchObject({ green: 0, withheld: false })
    expect(trace.visits[0]!.fineMeanDn!).toBeGreaterThan(35)
    expect(trace.visits[1]).toMatchObject({ green: null, withheld: true, lossMayBeHidden: true, commonGainPossible: false })
    expect(readFileSync(join(root, 'trace/cell.svg'), 'utf8')).toContain('Loss may be hidden')
    const scout = join(root, 'scout'), read = (path: string) => readFileSync(join(scout, path), 'utf8')
    const files = ['manifest.json', 'survey.csv', 'blind/locations.geojson', 'registration.json'].map(path => new File([read(path)], path.replace('blind/', '')))
    files.push(new File([read('blind/checks.csv').replace(/cell-(\d+),unchecked/g, (_, id) => `cell-${id},${changing.includes(Number(id)) ? 'present' : 'absent'}`)], 'ground-checks.csv'))
    const review = await reviewGround(files, pestHash(read('manifest.json')))
    expect(review.totals).toMatchObject({ misses: 0, falseAlarms: 0, unknown: { present: 6 } })
  })
})
