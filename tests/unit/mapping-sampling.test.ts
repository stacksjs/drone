import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { registerRgbCampaign } from '../../resources/functions/drone/mapping/registered-rgb'
import { reviewGround } from '../../resources/functions/drone/agriculture/ground-review'
import { samplingInputs, samplingReview } from '../../scripts/seed-scouting-review'

const patch = [18, 19, 20, 26, 27, 28]

async function compare(grid: number, scene: 10 | 20 | 'loss' | 'mixed') {
  const { files, screen, blank } = await samplingReview(grid, scene)
  expect(screen).toMatchObject({ currentAlerts: 0, pestVerified: false, treatmentAuthorized: false })
  expect(screen.registration.unknownPixels).toBe(0)
  expect(screen.registration.reusedPixelCells).toBeUndefined()
  expect(screen.alignment?.passed).toBe(true)
  const withheld = scene === 'mixed' || scene === (grid === 3 ? 10 : 20)
  expect(screen.registration.unsupportedLossCells).toBe(withheld ? 12 : undefined)
  expect(screen.registration.unsupportedCellsByVisit).toEqual(withheld ? [[], patch, patch] : undefined)
  expect(blank.match(/,unchecked\n/g)).toHaveLength(64)
  expect(blank).not.toMatch(/flagged|clear|unknown/)
  const review = await reviewGround(files.map(f => new File([f.contents], f.path)), screen.manifestSha256)
  expect(review.totals.unchecked).toBe(0)
  expect(review.totals.unknownCoverage).toBe(screen.unknownCells)
  return review
}

for (const grid of [3, 6]) {
  test('registered ' + grid + 'x' + grid + ' does not promote unchanged stripes or score unknown cells as correct', async () => {
    const apparent = await compare(grid, grid === 3 ? 10 : 20)
    expect(apparent.totals).toMatchObject({ comparable: 0, unknownCoverage: 64, falseAlarms: 0, bothGroupsChecked: false })
    expect(apparent.unsupportedLossCells).toBe(6)
    expect(apparent.sites.filter(s => s.unsupportedLoss).map(s => s.sample)).toEqual(patch.map(i => 'cell-' + i))
    const flat = await compare(grid, grid === 3 ? 20 : 10)
    expect(flat.totals).toMatchObject({ comparable: 0, unknownCoverage: 64, unknown: { absent: 64 }, bothGroupsChecked: false })
    expect(flat.unsupportedLossCells).toBeUndefined()
    expect(flat.sites.every(s => s.status === 'Unknown survey')).toBe(true)
  }, 15000)

  test('registered ' + grid + 'x' + grid + ' separates a known removal from unchanged stripes within one field', async () => {
    const mixed = await compare(grid, 'mixed')
    expect(mixed.totals).toMatchObject({ comparable: 58, unknownCoverage: 6, falseAlarms: 0, misses: 0,
      flagged: { present: 6 }, clear: { absent: 52 }, unknown: { absent: 6 } })
    expect(mixed.sites.filter(s => s.status === 'Found').map(s => s.sample)).toEqual(patch.map(i => 'cell-' + (i + 24)))
    expect(mixed.sites.filter(s => s.status === 'Unknown survey').map(s => s.sample)).toEqual(patch.map(i => 'cell-' + i))
  }, 15000)

  test('registered ' + grid + 'x' + grid + ' screen finds the same six removed solid cells', async () => {
    const loss = await compare(grid, 'loss')
    expect(loss.totals).toMatchObject({ comparable: 64, falseAlarms: 0, misses: 0, flagged: { present: 6 }, clear: { absent: 58 } })
    expect(loss.sites.filter(s => s.status === 'Found').map(s => s.sample)).toEqual(patch.map(i => 'cell-' + i))
  }, 15000)
}

test('Buddy preserves the observed pixel and returns partial across registration, replay, trace and scouting', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sampling-commands-'))
  const run = (...args: string[]) => {
    const result = spawnSync('./buddy', args, { encoding: 'utf8', timeout: 30000 })
    expect(result.status).toBe(2)
    return JSON.parse(result.stdout)
  }
  try {
    await samplingInputs(root, 3, 'mixed')
    const maps = join(root, 'maps'), trace = join(root, 'trace'), scout = join(root, 'scout')
    const registered = run('mapping:register', join(root, 'route.json'), join(root, 'campaign.json'), maps)
    expect(registered).toMatchObject({ unknownPixels: 0, unsupportedLossCells: 12 })
    const sha = registered.manifestSha256
    const verified = run('mapping:verify', maps, sha)
    expect(verified.unsupportedCellsByVisit).toEqual([[], patch, patch])
    const traced = run('mapping:trace', maps, sha, 'v-2', '6', '6', trace)
    expect(traced).toMatchObject({ status: 'observed', point: { sample: 'cell-18', unsupportedLoss: true, photo: { captureId: 'source-2' } } })
    expect(readFileSync(join(trace, 'trace.svg'), 'utf8')).toContain('Insufficient colour evidence')
    const review = run('farming:scout', maps, sha, '3000', scout)
    expect(review).toMatchObject({ status: 'partial', unknownCells: 6, registration: verified })
    expect(readFileSync(join(scout, 'blind/locations.geojson'), 'utf8')).not.toMatch(/unsupported|flagged|unknown/)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 125000)

test('four units of colour difference stay uncertain and clipped quadrant data cannot support a stronger change', async () => {
  const root = mkdtempSync(join(tmpdir(), 'sampling-bound-'))
  try {
    await samplingInputs(root, 3, 'loss')
    const path = join(root, 'campaign.json')
    const campaign = JSON.parse(readFileSync(path, 'utf8'))
    for (const visit of campaign.visits) {
      const image = createImageData(60, 60, { hasAlpha: true, bitDepth: 8 })
      const green = [118, 116, 115][visit.sequence]!
      for (let i = 0; i < 3600; i++) image.data.set([100, green, 100, 255], i * 4)
      // The first centre maps to (6, 6) on a follow-up. Its NW quarter
      // lands at (5, 6), which is never used as a centre.
      if (visit.sequence === 2) image.data[4 * (6 * 60 + 5)] = 255
      const bytes = await encode(image, 'png')
      visit.triggers[0].imageSha256 = pestHash(bytes)
      writeFileSync(join(root, visit.images[0].captureId + '.png'), bytes)
    }
    writeFileSync(path, JSON.stringify(campaign))
    const maps = join(root, 'maps')
    const report = await registerRgbCampaign(join(root, 'route.json'), path, maps)
    expect(report).toMatchObject({ unsupportedLossCells: 65, unknownPixels: 0 })
    const visits = JSON.parse(readFileSync(join(maps, 'manifest.json'), 'utf8')).results
    expect(visits[1].unsupportedCells).toHaveLength(64)
    expect(visits[2].unsupportedCells).toEqual([0])
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
