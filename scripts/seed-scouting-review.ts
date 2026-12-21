import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { writeCompletedArtifact } from '../resources/functions/artifacts/completed-directory'
import { pestHash } from '../resources/functions/drone/agriculture/pests'
import { scoutRegisteredMaps } from '../resources/functions/drone/agriculture/pests-export'
import { registerRgbCampaign } from '../resources/functions/drone/mapping/registered-rgb'

const source = 'tests/fixtures/agriculture/unchanged-stripes'
const patch = [18, 19, 20, 26, 27, 28]
const read = (file: string) => readFileSync(file, 'utf8')

// Integrate a continuous patch over each 25 mm square sensor footprint.
// Coordinates are millimetres east and south of the route's NW corner.
async function photo(origin: number, pattern: 10 | 20 | 'solid' | 'removed', secondPatch: boolean, lighting?: 'dimming' | 'bands' | 'speck') {
  const image = createImageData(60, 60, { hasAlpha: true, bitDepth: 8 })
  const overlap = (a: number, b: number, c: number, d: number) => Math.max(0, Math.min(b, d) - Math.max(a, c))
  for (let row = 0; row < 60; row++) {
    const y = row * 25 - 148
    for (let col = 0; col < 60; col++) {
      const x = col * 25 + origin
      let width = 0
      if (pattern === 'solid') width = overlap(x, x + 25, 300, 750)
      if (typeof pattern === 'number') {
        for (let start = 300 + pattern; start < 750; start += 50)
          width += overlap(x, x + 25, start, start + 15)
      }
      const second = secondPatch ? overlap(x, x + 25, 300, 750) * overlap(y, y + 25, 750, 1050) : 0
      const area = width * overlap(y, y + 25, 300, 600) + second
      const base = !lighting || secondPatch ? 100 : (lighting === 'bands' || lighting === 'speck') ? 40 + 2 * (col % 6) : 50
      // Bands scale the rounded baseline pixel identically across RGB.
      const green = (lighting === 'bands' || lighting === 'speck')
        ? Math.round((100 + Math.round(30 * area / 625)) * base / 100)
        : base + Math.round((lighting ? base * 0.3 : 85) * area / 625)
      // One red-channel disturbance in each unchanged northern cell on each revisit.
      const speck = lighting === 'speck' && !secondPatch && row >= 18 && row < 30 && col >= 18 && col < 36
        && row % 6 === 4 && col % 6 === 4
      image.data.set([speck ? base + 6 : base, green, base, 255], (row * 60 + col) * 4)
    }
  }
  return encode(image, 'png')
}

type Scene = 10 | 20 | 'loss' | 'mixed' | 'dimming' | 'bands' | 'speck'

export async function samplingInputs(root: string, samplesPerSide: number, scene: Scene) {
  const changed = scene === 'loss'
  const route = JSON.parse(read(join(source, 'route.json')))
  const fixed = scene === 'dimming' || scene === 'bands' || scene === 'speck'
  route.field = scene === 'mixed' || fixed ? scene : changed ? 'removal' : 'unchanged'
  route.crop = changed || fixed ? 'solid' : 'stripes'
  route.samplesPerSide = samplesPerSide
  const plan = JSON.stringify(route)
  const campaign = JSON.parse(read(join(source, 'campaign.json')))
  campaign.routeSha256 = pestHash(plan)
  campaign.calibrationId = 'box-25mm'
  for (const visit of campaign.visits) {
    const first = visit.sequence === 0
    const origin = first || fixed ? -148 : -127
    const pattern = scene === 'mixed' ? samplesPerSide === 3 ? 10 : 20 : scene
    const photoBytes = pattern === 'dimming' || pattern === 'bands' || pattern === 'speck' ? await photo(origin, 'solid', first, pattern)
      : await photo(origin, pattern === 'loss' ? first ? 'solid' : 'removed' : pattern, first && scene === 'mixed')
    const image = visit.images[0]
    for (const p of [...image.registration.control, ...image.registration.checks]) {
      p.x = (p.eastMm - route.westMm - origin) / 25
      p.y = (route.northMm - p.northMm + 148) / 25
    }
    visit.triggers[0].imageSha256 = pestHash(photoBytes)
    writeFileSync(join(root, image.captureId + '.png'), photoBytes)
  }
  writeFileSync(join(root, 'route.json'), plan)
  writeFileSync(join(root, 'campaign.json'), JSON.stringify(campaign))
}

export async function samplingReview(samplesPerSide: number, scene: Scene) {
  const changed = scene === 'loss'
  const root = mkdtempSync(join(tmpdir(), 'sampling-phase-'))
  try {
    await samplingInputs(root, samplesPerSide, scene)
    const maps = join(root, 'maps'), scout = join(root, 'scout')
    const receipt = await registerRgbCampaign(join(root, 'route.json'), join(root, 'campaign.json'), maps)
    const screen = await scoutRegisteredMaps(maps, receipt.manifestSha256, 3000, scout)
    const blank = read(join(scout, 'blind/checks.csv'))
    const checks = blank.replace(/cell-(\d+),unchecked/g, (_, id) =>
      'cell-' + id + ((changed && patch.includes(Number(id))) || ((scene === 'mixed' || scene === 'dimming' || scene === 'bands' || scene === 'speck') && patch.includes(Number(id) - 24)) ? ',present' : ',absent'))
    const files = ['manifest.json', 'survey.csv', 'blind/locations.geojson', 'registration.json'].map(path =>
      ({ path: path.replace('blind/', ''), contents: read(join(scout, path)) }))
    files.push({ path: 'ground-checks.csv', contents: checks })
    return { files, screen, blank }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}

if (import.meta.main) {
  if (process.argv.length !== 3) throw new Error('Supply a new private folder for the operator exercise')
  const { exportFarmDemo } = await import('./export-farm-demo')
  const entries = [{ path: 'scouting.html', contents: exportFarmDemo('scouting') }]
  const lines = [
    'Synthetic operator exercise only. Keep these files away from blind walks.',
    'Open scouting.html offline. Paste the receipt below for one folder and choose all five files inside it together.',
    'Compare each scene at both sampling densities. Clear the review before switching folders.',
    'The stripes never change. In the removed and mixed scenes a solid patch loses six cells. No pests were measured.',
    'In dimming scenes all channels halve. Compare cell-18 (unchanged) with cell-42 (known removal).',
    'In bands scenes brightness varies by column. Compare the same two cells.',
    'In speck scenes one red pixel per unchanged cell also changes. Compare cell-18 with cell-42.',
    'In mixed scenes compare cell-18 (uncertain stripes) with cell-42 (known removal).',
    '',
  ]
  for (const scene of [10, 20, 'loss', 'mixed', 'dimming', 'bands', 'speck'] as const) {
    for (const grid of [3, 6]) {
      const name = (scene === 'loss' ? 'removed' : typeof scene === 'number' ? 'stripes-' + scene : scene) + '-' + grid + 'x' + grid
      const { files, screen } = await samplingReview(grid, scene)
      lines.push(name, screen.manifestSha256, '')
      for (const file of files) entries.push({ path: name + '/' + file.path, contents: file.contents })
    }
  }
  entries.push({ path: 'START.txt', contents: lines.join('\n') })
  const files = entries.map(({ path, contents }) => ({ path, sha256: pestHash(contents) }))
  await writeCompletedArtifact(process.argv[2]!, entries, JSON.stringify({ profile: 'sampling-review-v1', synthetic: true, files }) + '\n')
}
