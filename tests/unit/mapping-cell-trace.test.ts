import { expect, test } from 'bun:test'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { command } from '@stacksjs/testing'
import { createImageData, decode, encode } from 'ts-images'
import { samplingInputs } from '../../scripts/seed-scouting-review'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { writeCellTrace } from '../../resources/functions/drone/mapping/cell-trace'
import { registerRgbCampaign, traceRgbCell, traceRgbPixel } from '../../resources/functions/drone/mapping/registered-rgb'

async function workspace(check: (root: string, maps: string) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'drone-cell-'))
  try { await check(root, join(root, 'maps')) }
  finally { await rm(root, { recursive: true, force: true }) }
}

test('verified baseline and latest preserve winners, omit the middle and refuse altered registration', () => workspace(async (root, maps) => {
  const { manifestSha256: digest } = await registerRgbCampaign('examples/pests/route.json', 'examples/registration/campaign.json', maps)
  const output = join(root, 'cell')
  const report = await writeCellTrace(maps, digest, 'cell-42', output)
  expect(report).toMatchObject({ partial: false, surveyVisits: 3, treatmentAuthorized: false, eastM: 500006.5, northM: 4099996.5 })
  expect(report.visits.map(v => [v.visitId, v.green, v.photos])).toEqual([['visit-0', 9, 2], ['visit-2', 9, 2]])
  expect((await readdir(join(output, 'images'))).sort()).toEqual(['frame-0-0.png', 'frame-0-4.png', 'frame-2-0.png', 'frame-2-4.png'])
  const manifest = await readFile(join(output, 'manifest.json'))
  expect(pestHash(manifest)).toBe(report.manifestSha256)
  const csv = await readFile(join(output, 'samples.csv'), 'utf8')
  expect(pestHash(csv)).toBe(JSON.parse(manifest.toString()).samplesSha256)
  const rows = csv.trim().split('\n').slice(1)
  expect(rows).toHaveLength(18)
  for (const line of rows) {
    const [visit, col, row, views, state, withheld, frame, x, y, ...channels] = line.split(',')
    expect([views, state, withheld]).toEqual(['2', 'green', 'false'])
    const original = await readFile(join(output, 'images', frame + '.png'))
    const photo = await decode(original)
    const index = (Number(y) * photo.width + Number(x)) * (photo.data.length / (photo.width * photo.height))
    expect([...photo.data.slice(index, index + 3)]).toEqual(channels.map(Number))
    const { point } = await traceRgbPixel(maps, digest, visit!, Number(col), Number(row))
    expect(point.photo).toMatchObject({ captureId: frame, column: Number(x), row: Number(y), imageSha256: pestHash(original) })
  }
  await expect(writeCellTrace(maps, digest, 'cell-42', output)).rejects.toThrow()
  await expect(writeCellTrace(maps, digest, 'cell-42', join(maps, 'nested'))).rejects.toThrow()
  for (const bad of ['cell-01', 'cell-96', 'cell--1', 'cell-0/..'])
    await expect(traceRgbCell(maps, digest, bad)).rejects.toThrow()
  await writeFile(join(maps, 'images', 'frame-1-0.png'), 'changed')
  await expect(writeCellTrace(maps, digest, 'cell-42', join(root, 'bad'))).rejects.toThrow()
  expect(await readdir(root)).not.toContain('bad')
}), 30000)

test('Buddy keeps a withheld apparent change separate from a known removal', () => workspace(async (root, maps) => {
  await samplingInputs(root, 3, 'mixed')
  const { manifestSha256 } = await registerRgbCampaign(join(root, 'route.json'), join(root, 'campaign.json'), maps)
  const invoke = (id: string, sha = manifestSha256) => command(['mapping:trace-cell', maps, sha, id, join(root, id)]).withTimeout(60000)
  const withheld = await invoke('cell-18')
  expect(withheld.exitCode).toBe(2)
  const report = JSON.parse(withheld.stdout)
  expect(report.visits[1]).toMatchObject({ green: null, withheld: true, missing: 0, repeated: 0 })
  expect(report.visits[0].surroundingMeanDn - report.visits[1].surroundingMeanDn).toBeLessThanOrEqual(4)
  const removed = await invoke('cell-42')
  expect(removed.exitCode).toBe(2)
  expect(JSON.parse(removed.stdout).visits.map((v: { green: number }) => v.green)).toEqual([9, 0])
  const denied = await invoke('cell-1', '0'.repeat(64))
  expect(denied.exitCode).toBe(1)
  expect(denied.stderr).not.toContain(root)
  expect(await readdir(root)).not.toContain('cell-1')
}), 190000)

test('repeated source addresses remain unknown on both visits', () => workspace(async (root, maps) => {
  const base = 'tests/fixtures/agriculture/unchanged-stripes/'
  const { manifestSha256 } = await registerRgbCampaign(base + 'route.json', base + 'campaign.json', maps)
  const report = await writeCellTrace(maps, manifestSha256, 'cell-0', join(root, 'repeats'))
  expect(report.visits.map(v => [v.green, v.repeated])).toEqual([[null, 5], [null, 3]])
  expect(report.partial).toBe(true)
}))

test('a transparent gap and a clipped sample have separate causes and no cover score', () => workspace(async (root, maps) => {
  await samplingInputs(root, 3, 'mixed')
  const file = join(root, 'source-0.png')
  const decoded = await decode(await readFile(file))
  const image = createImageData(decoded.width, decoded.height, { hasAlpha: true, bitDepth: 8 })
  const channels = decoded.data.length / (decoded.width * decoded.height)
  for (let i = 0; i < decoded.width * decoded.height; i++)
    image.data.set([...decoded.data.slice(i * channels, i * channels + 3), 255], i * 4)
  image.data[(18 * decoded.width + 18) * 4 + 3] = 0
  image.data[(18 * decoded.width + 20) * 4] = 255
  const bytes = await encode(image, 'png')
  await writeFile(file, bytes)
  const path = join(root, 'campaign.json')
  const campaign = JSON.parse(await readFile(path, 'utf8'))
  campaign.visits[0].triggers[0].imageSha256 = pestHash(bytes)
  await writeFile(path, JSON.stringify(campaign))
  const { manifestSha256 } = await registerRgbCampaign(join(root, 'route.json'), path, maps)
  const result = await writeCellTrace(maps, manifestSha256, 'cell-18', join(root, 'inspection'))
  expect(result.visits[0]).toMatchObject({ green: null, clipped: 1, missing: 1, surroundingMeanDn: null })
  expect(result.partial).toBe(true)
}))
