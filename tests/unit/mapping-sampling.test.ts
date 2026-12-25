import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { scoutRegisteredMaps } from '../../resources/functions/drone/agriculture/pests-export'
import { writeCellTrace } from '../../resources/functions/drone/mapping/cell-trace'
import { registerRgbCampaign, weightedGreen } from '../../resources/functions/drone/mapping/registered-rgb'
import { reviewGround } from '../../resources/functions/drone/agriculture/ground-review'
import { samplingInputs, samplingReview } from '../../scripts/seed-scouting-review'

const patch = [18, 19, 20, 26, 27, 28]

test('interpolation uses pixel centres and refuses gaps without borrowing zero-weight neighbours', () => {
  const rgb = Uint8Array.from([80, 80, 80, 80, 100, 80, 80, 120, 80, 80, 160, 80])
  expect(weightedGreen(rgb, 2, 3, 0.5, 0.5)).toBe(0)
  expect(weightedGreen(rgb, 2, 3, 1.5, 1.5)).toBe(160)
  expect(weightedGreen(rgb, 2, 3, 0.75, 1)).toBe(55)
  expect(weightedGreen(rgb, 2, 3, 0.49, 1)).toBeNaN()
  expect(weightedGreen(rgb, 2, 3, 1, 1.51)).toBeNaN()
  rgb[9] = 255
  expect(weightedGreen(rgb, 2, 3, 1, 1)).toBeNaN()
  expect(weightedGreen(rgb, 2, 3, 0.5, 1)).toBe(40)
  const rgba = Uint8Array.from([80, 100, 80, 255, 80, 120, 80, 0])
  expect(weightedGreen(rgba, 2, 4, 0.5, 0.5)).toBe(40)
  expect(weightedGreen(rgba, 2, 4, 0.51, 0.5)).toBeNaN()
})

test('two grids of one maize image withhold cell 43 through registration, trace and blind comparison', async () => {
  const base = 'tests/fixtures/agriculture/maize-offsets'
  const root = mkdtempSync(join(tmpdir(), 'maize-grid-'))
  try {
    const maps = join(root, 'maps'), scout = join(root, 'scout')
    const map = await registerRgbCampaign(join(base, 'route.json'), join(base, 'campaign.json'), maps)
    expect(map).toMatchObject({ unknownPixels: 0, unsupportedLossCells: 1 })
    const trace = await writeCellTrace(maps, map.manifestSha256, 'cell-43', join(root, 'trace'))
    const [first, last] = trace.visits
    expect(first).toMatchObject({ green: 4, repeated: 0, withheld: false })
    expect(last).toMatchObject({ green: null, repeated: 0, withheld: true })
    expect(first!.surroundingMeanDn! - last!.surroundingMeanDn!).toBeCloseTo(6.778, 3)
    expect(first!.weightedMeanDn! - last!.weightedMeanDn!).toBeCloseTo(0.485, 3)
    const screen = await scoutRegisteredMaps(maps, map.manifestSha256, 2000, scout)
    expect(screen).toMatchObject({ status: 'partial', currentAlerts: 0, unknownCells: 1,
      pestVerified: false, treatmentAuthorized: false, registration: { unsupportedCellsByVisit: [[], [43]] } })
    const blank = readFileSync(join(scout, 'blind/checks.csv'), 'utf8')
    expect(blank.match(/,unchecked\n/g)).toHaveLength(64)
    expect(blank).not.toMatch(/flagged|clear|unknown/)
    const files = ['manifest.json', 'survey.csv', 'blind/locations.geojson', 'registration.json'].map(path =>
      new File([readFileSync(join(scout, path), 'utf8')], path.replace('blind/', '')))
    files.push(new File([blank.replaceAll(',unchecked', ',absent')], 'ground-checks.csv'))
    const review = await reviewGround(files, screen.manifestSha256)
    expect(review.totals).toMatchObject({ comparable: 63, unknownCoverage: 1, falseAlarms: 0 })
    expect(review.sites.find(site => site.sample === 'cell-43')).toMatchObject({ unsupportedLoss: true, status: 'Unknown survey' })
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

async function compare(grid: number, scene: 10 | 20 | 'loss' | 'mixed' | 'dimming' | 'bands' | 'speck') {
  const { files, screen, blank } = await samplingReview(grid, scene)
  expect(screen).toMatchObject({ currentAlerts: 0, pestVerified: false, treatmentAuthorized: false })
  expect(screen.registration.unknownPixels).toBe(0)
  expect(screen.registration.reusedPixelCells).toBeUndefined()
  expect(screen.alignment?.passed).toBe(true)
  const withheld = scene === 'speck' || scene === 'bands' || scene === 'dimming' || scene === 'mixed' || scene === (grid === 3 ? 10 : 20)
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

  for (const scene of ['dimming', 'bands', 'speck'] as const) test('registered ' + grid + 'x' + grid + ' separates ' + scene + ' from removal', async () => {
    const review = await compare(grid, scene)
    expect(review.totals).toMatchObject({ comparable: 58, unknownCoverage: 6, falseAlarms: 0, misses: 0,
      flagged: { present: 6 }, clear: { absent: 52 }, unknown: { absent: 6 } })
    expect(review.sites.filter(s => s.unsupportedLoss).map(s => s.sample)).toEqual(patch.map(i => 'cell-' + i))
    expect(review.sites.filter(s => s.status === 'Found').map(s => s.sample)).toEqual(patch.map(i => 'cell-' + (i + 24)))
  })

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
      const green = [118, 116, 108][visit.sequence]!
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

test('one gain must explain all three channels with rounding uncertainty on both visits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'gain-interval-'))
  try {
    await samplingInputs(root, 3, 'dimming')
    const path = join(root, 'campaign.json')
    const campaign = JSON.parse(readFileSync(path, 'utf8'))
    // 101 and 130 can both round from values scaled by 0.468 to 47 and 61.
    // Dropping only blue to 46 rules out the common factor.
    const colours = [[101, 130, 101, 255], [47, 61, 47, 255], [47, 61, 46, 255]]
    for (const visit of campaign.visits) {
      const image = createImageData(60, 60, { hasAlpha: true, bitDepth: 8 })
      for (let i = 0; i < 3600; i++) image.data.set(colours[visit.sequence]!, i * 4)
      const bytes = await encode(image, 'png')
      visit.triggers[0].imageSha256 = pestHash(bytes)
      writeFileSync(join(root, visit.images[0].captureId + '.png'), bytes)
    }
    writeFileSync(path, JSON.stringify(campaign))
    const maps = join(root, 'maps')
    const receipt = await registerRgbCampaign(join(root, 'route.json'), path, maps)
    expect(receipt.unsupportedLossCells).toBe(64)
    const visits = JSON.parse(readFileSync(join(maps, 'manifest.json'), 'utf8')).results
    expect(visits[1].unsupportedCells).toHaveLength(64)
    expect(visits[2].unsupportedCells).toBeUndefined()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('a single incompatible centre cannot promote eight dimmed centres into a supported loss', async () => {
  const root = mkdtempSync(join(tmpdir(), 'varying-gain-'))
  try {
    await samplingInputs(root, 3, 'bands')
    const path = join(root, 'campaign.json')
    const campaign = JSON.parse(readFileSync(path, 'utf8'))
    for (const visit of campaign.visits) {
      const image = createImageData(60, 60, { hasAlpha: true, bitDepth: 8 })
      for (let i = 0; i < 3600; i++) {
        const base = visit.sequence === 0 ? 100 : i % 6 < 2 ? 40 : 50
        image.data.set([base, base * 1.3, base, 255], i * 4)
      }
      // Only the final centre of cell 0 sees this grey patch.
      if (visit.sequence === 2)
        for (const y of [10, 11]) for (const x of [10, 11]) image.data[(60 * y + x) * 4 + 1] = 50
      const bytes = await encode(image, 'png')
      visit.triggers[0].imageSha256 = pestHash(bytes)
      writeFileSync(join(root, visit.images[0].captureId + '.png'), bytes)
    }
    writeFileSync(path, JSON.stringify(campaign))
    const maps = join(root, 'maps')
    const receipt = await registerRgbCampaign(join(root, 'route.json'), path, maps)
    const visits = JSON.parse(readFileSync(join(maps, 'manifest.json'), 'utf8')).results
    expect(visits[1].unsupportedCells).toHaveLength(64)
    expect(visits[2].unsupportedCells).toHaveLength(64)
    const first = await writeCellTrace(maps, receipt.manifestSha256, 'cell-0', join(root, 'partial'))
    expect(first.visits[1]).toMatchObject({ green: null, withheld: true, commonGainPossible: false, varyingGainOnly: false,
      partialGain: { ambiguousLosses: 8, remainingNetLoss: 1, requiredLoss: 4 } })
    const trace = await writeCellTrace(maps, receipt.manifestSha256, 'cell-1', join(root, 'trace'))
    expect(trace.visits[1]).toMatchObject({ green: null, withheld: true, commonGainPossible: false, varyingGainOnly: true })
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('net colour support retains new green votes and requires four of nine losses after discounting light', async () => {
  const root = mkdtempSync(join(tmpdir(), 'loss-votes-'))
  try {
    await samplingInputs(root, 3, 'bands')
    const path = join(root, 'campaign.json')
    const campaign = JSON.parse(readFileSync(path, 'utf8'))
    for (const visit of campaign.visits) {
      const image = createImageData(60, 60, { hasAlpha: true, bitDepth: 8 })
      for (let y = 0; y < 60; y++) for (let x = 0; x < 60; x++) {
        const index = Math.floor(y % 6 / 2) * 3 + Math.floor(x % 6 / 2)
        // One new green centre offsets four genuine losses on visit 1
        // and five on visit 2. The other losses can be explained by light.
        const before = index === 8 ? [100, 100, 100] : [100, 130, 100]
        const after = index === 8 ? [100, 130, 100] : index < visit.sequence + 3 ? [50, 50, 50] : [50, 65, 50]
        image.data.set([...(visit.sequence === 0 ? before : after), 255], 4 * (60 * y + x))
      }
      const bytes = await encode(image, 'png')
      visit.triggers[0].imageSha256 = pestHash(bytes)
      writeFileSync(join(root, visit.images[0].captureId + '.png'), bytes)
    }
    writeFileSync(path, JSON.stringify(campaign))
    const maps = join(root, 'maps')
    const receipt = await registerRgbCampaign(join(root, 'route.json'), path, maps)
    const visits = JSON.parse(readFileSync(join(maps, 'manifest.json'), 'utf8')).results
    expect(visits[1].unsupportedCells).toHaveLength(64)
    expect(visits[2].unsupportedCells ?? []).toEqual([])
    const trace = await writeCellTrace(maps, receipt.manifestSha256, 'cell-0', join(root, 'trace'))
    expect(trace.visits[1]).toMatchObject({ green: 1, withheld: false })
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})
