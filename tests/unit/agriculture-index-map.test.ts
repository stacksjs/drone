import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { writeIndexMap } from '../../resources/functions/drone/agriculture/index-map'

const input = 'examples/index-map/input.json'
function fixture(root: string, red: number[], nir: number[]) {
  const data = JSON.parse(readFileSync(input, 'utf8'))
  for (const [name, values] of Object.entries({ red, nir })) {
    const bytes = Buffer.alloc(values.length * 4)
    values.forEach((value, i) => bytes.writeFloatLE(value, i * 4))
    writeFileSync(join(root, name + '.f32'), bytes)
    data[name + 'Sha256'] = createHash('sha256').update(bytes).digest('hex')
  }
  const path = join(root, 'input.json')
  writeFileSync(path, JSON.stringify(data))
  return path
}

test('external band pairs preserve partial coverage and numeric Float32 UTM samples through Buddy', () => {
  const root = mkdtempSync(join(tmpdir(), 'index-')), out = join(root, 'map')
  try {
    const path = fixture(root, [1, 3, 0, 2, -9999, 1, -9999, 0], [3, 1, 5, 0, 1, -9999, -9999, 0])
    const run = spawnSync('./buddy', ['agriculture:index', path, out], { encoding: 'utf8' })
    expect(run.status).toBe(2)
    expect(JSON.parse(run.stdout)).toMatchObject({
      observed: 4, unknown: 4, observedM2: 1, mean: 0, min: -1, max: 1,
      redOnlyMissing: 1, nirOnlyMissing: 1, bothMissing: 1, dark: 1,
      physicalCalibrationVerified: false, registrationVerified: false, agronomicInference: false,
    })
    const bytes = readFileSync(join(out, 'index.tif'))
    const dir = bytes.readUInt32LE(4), tags = new Map<number, number>()
    for (let i = 0; i < bytes.readUInt16LE(dir); i++) {
      const entry = dir + 2 + 12 * i
      tags.set(bytes.readUInt16LE(entry), bytes.readUInt32LE(entry + 8))
    }
    expect([256, 257, 258, 277, 279, 339, 42113].map(tag => tags.get(tag))).toEqual([4, 2, 32, 1, 32, 3, 0x006e616e])
    expect(bytes.readDoubleLE(tags.get(33550)!)).toBe(0.5)
    expect(bytes.readDoubleLE(tags.get(33922)! + 24)).toBe(500000)
    expect(bytes.readDoubleLE(tags.get(33922)! + 32)).toBe(4100000)
    expect(bytes.readUInt16LE(tags.get(34735)! + 30)).toBe(32611)
    const samples = Array.from({ length: 8 }, (_, i) => bytes.readFloatLE(tags.get(273)! + 4 * i))
    expect(samples.slice(0, 4)).toEqual([0.5, -0.5, 1, -1])
    expect(samples.slice(4).every(Number.isNaN)).toBe(true)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 15000)

test('reject stale digests, malformed values, empty support, wrong extents and unsupported geometry before writing', async () => {
  const root = mkdtempSync(join(tmpdir(), 'index-')), out = join(root, 'map')
  try {
    const ones = Array(8).fill(1)
    for (const bad of [NaN, Infinity, -2, -9999, 0]) {
      const values = Array(8).fill(bad)
      await expect(writeIndexMap(fixture(root, values, values), out)).rejects.toThrow()
    }
    await expect(writeIndexMap(fixture(root, ones.slice(1), ones), out)).rejects.toThrow()
    const path = fixture(root, ones, ones)
    const data = JSON.parse(readFileSync(path, 'utf8'))
    for (const patch of [{ westM: 899999 }, { grid: 'unaligned' }, { bands: 'rgb' }, { nirSha256: '0'.repeat(64) }, { pitchM: 0 }, { noData: 0 }]) {
      writeFileSync(path, JSON.stringify({ ...data, ...patch }))
      await expect(writeIndexMap(path, out)).rejects.toThrow()
    }
    expect(existsSync(out)).toBe(false)
    expect((await writeIndexMap(input, out)).mean).toBe(0.28125)
    await expect(writeIndexMap(input, out)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('Buddy maps the northwest grid with clipped edges and no index for incomplete blocks', () => {
  const root = mkdtempSync(join(tmpdir(), 'index-blocks-')), out = join(root, 'map')
  try {
    const path = fixture(root, [1, 3, 0, -9999, 1, 1, 1, 0], [3, 1, 5, 1, 1, 1, 1, 0])
    const run = spawnSync('./buddy', ['agriculture:index', path, out, '--blocks', '3'], { encoding: 'utf8' })
    expect(run.status).toBe(2)
    const receipt = JSON.parse(run.stdout)
    expect(receipt.blocks).toEqual({ pixels: 3, rows: 1, columns: 2, complete: 1, partial: 0, missing: 1 })
    const svg = readFileSync(join(out, 'blocks.svg'), 'utf8')
    expect(svg).toContain('block-1 / missing')
    expect(svg).toContain('No mean')
    expect(svg).not.toMatch(/<script|href=|NaN|Infinity/)
    const bytes = readFileSync(join(out, 'blocks.geojson'))
    expect(receipt.files.at(-1).sha256).toBe(createHash('sha256').update(bytes).digest('hex'))
    const { features } = JSON.parse(bytes.toString())
    expect(features[0].properties).toMatchObject({ visit: 'plot-a', source: 'synthetic', observed: 6, unknown: 0,
      observedM2: 1.5, mean: 1 / 6, westM: 500000, northM: 4100000, eastM: 500001.5, southM: 4099999 })
    expect(features[1].properties).toMatchObject({ observed: 0, unknown: 2, unknownM2: 0.5, mean: null, eastM: 500002 })
    const ring = features[0].geometry.coordinates[0]
    expect(ring[0]).toEqual(ring.at(-1))
    expect(ring[0][0]).toBe(-117)
    expect(ring[0][1]).toBeLessThan(ring[3][1])
    expect(ring[1]).toEqual(features[1].geometry.coordinates[0][0])
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 15000)

test('partial blocks withhold means and invalid block widths leave no publication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'index-blocks-')), out = join(root, 'map')
  try {
    const path = fixture(root, [1, 1, 1, 1, -9999, 1, 1, 1], Array(8).fill(3))
    for (const width of ['0', '02', '2.5', '1e2', '', '16385'])
      await expect(writeIndexMap(path, out, width)).rejects.toThrow()
    expect(existsSync(out)).toBe(false)
    const report = await writeIndexMap(path, out, '2')
    expect(report.blocks).toMatchObject({ partial: 1, complete: 1, missing: 0 })
    const { features } = JSON.parse(readFileSync(join(out, 'blocks.geojson'), 'utf8'))
    expect(features[0].properties).toMatchObject({ mean: null, observed: 3, unknown: 1, observedM2: 0.75, unknownM2: 0.25 })
    expect(features[1].properties.mean).toBe(0.5)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('an entirely partial scouting grid has no colour scale and excessive subdivision is refused', async () => {
  const root = mkdtempSync(join(tmpdir(), 'index-blocks-')), out = join(root, 'map')
  try {
    const path = fixture(root, [1, 1, 1, 1, 1, 1, -9999, 1], Array(8).fill(3))
    await writeIndexMap(path, out, '4')
    const preview = readFileSync(join(out, 'blocks.svg'), 'utf8')
    expect(preview).toContain('No complete blocks')
    expect(preview).not.toMatch(/Infinity|NaN/)
    const data = Array(10001).fill(1)
    fixture(root, data, data)
    const input = JSON.parse(readFileSync(path, 'utf8'))
    writeFileSync(path, JSON.stringify({ ...input, width: 10001, height: 1 }))
    const rejected = join(root, 'excess')
    await expect(writeIndexMap(path, rejected, '1')).rejects.toThrow('Too many index blocks')
    expect(existsSync(rejected)).toBe(false)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

function visit(root: string, name: string, red: number[], nir: number[]) {
  const path = fixture(mkdtempSync(join(root, name)), red, nir)
  const data = { ...JSON.parse(readFileSync(path, 'utf8')), visit: name, profile: 'paired-index-f32le-v2', rowPitchM: 0.75 }
  writeFileSync(path, JSON.stringify(data))
  return { data, path }
}

test('change uses the overlap only and preserves rectangular pixel bounds and clipped edge blocks', () => {
  const root = mkdtempSync(join(tmpdir(), 'change-')), out = join(root, 'map')
  try {
    const a = visit(root, 'before', [0, 1, 1, -9999, 1, 1, 0, -9999], [1, 0, 1, 1, 3, 1, 0, 1])
    const b = visit(root, 'after', [1, 0, -9999, 1, 1, 1, 0, 0], [0, 1, 1, 3, 1, 1, 0, -9999])
    const run = spawnSync('./buddy', ['agriculture:index', b.path, out, '--baseline', a.path, '--blocks', '2'], { encoding: 'utf8' })
    expect(run.status).toBe(2)
    expect(JSON.parse(run.stdout)).toMatchObject({
      profile: 'external-ndvi-change-v1', visit: 'after', baselineVisit: 'before', baselineOnly: 1, currentOnly: 1, neither: 2,
      observed: 4, observedM2: 1.5, unknown: 4, min: -2, max: 2, mean: -0.125, baselineMean: 0.125, currentMean: 0,
      comparableConditionsVerified: false, agronomicInference: false, blocks: { complete: 1, missing: 1 },
    })
    expect(readFileSync(join(out, 'baseline.json'))).toEqual(readFileSync(a.path))
    expect(existsSync(join(out, 'index.tif'))).toBeFalse()
    const map = readFileSync(join(out, 'change.tif'))
    const values = Array.from({ length: 8 }, (_, i) => map.readFloatLE(map.length - 32 + 4 * i))
    expect(values).toEqual([-2, 2, NaN, NaN, -0.5, 0, NaN, NaN])
    const blocks = JSON.parse(readFileSync(join(out, 'blocks.geojson'), 'utf8')).features
    expect(blocks[0].properties).toMatchObject({ mean: -0.125, baselineVisit: 'before', metric: 'current-minus-baseline-ndvi', southM: 4099998.5, eastM: 500001, observedM2: 1.5 })
    expect(blocks[1].properties).toMatchObject({ mean: null, status: 'missing', unknownM2: 1.5 })
    expect(readFileSync(join(out, 'blocks.svg'), 'utf8')).toContain('after minus before')
  }
  finally { rmSync(root, { force: true, recursive: true }) }
})

test('repeat visits reject reused evidence, mixed grids and disjoint support before publication', async () => {
  const root = mkdtempSync(join(tmpdir(), 'change-')), out = join(root, 'map')
  try {
    const red = [1, 2, 1, 1, 1, 1, 1, 1], nir = red.map(() => 1)
    const a = visit(root, 'early', red, nir)
    const b = visit(root, 'late', nir, red)
    for (const patch of [{ source: 'field' }, { visit: 'early' }, { rowPitchM: 0.76 }, { pitchM: 0.51 }, { westM: 500000.001 },
      { northM: 4100000.001 }, { crs: 'EPSG:32612' }, { width: 2, height: 4 }, { rowPitchM: 0 }, { profile: 'paired-index-f32le-v1' }]) {
      writeFileSync(b.path, JSON.stringify({ ...b.data, ...patch }))
      await expect(writeIndexMap(b.path, out, '2', a.path)).rejects.toThrow()
    }
    await expect(writeIndexMap(visit(root, 'copy', red, nir).path, out, '2', a.path)).rejects.toThrow()
    const first = visit(root, 'first', nir.map((v, i) => i < 4 ? v : -9999), nir)
    const last = visit(root, 'last', nir.map((v, i) => i < 4 ? -9999 : v), nir)
    await expect(writeIndexMap(last.path, out, '2', first.path)).rejects.toThrow()
    expect(existsSync(out)).toBeFalse()
    writeFileSync(b.path, JSON.stringify(b.data))
    const report = await writeIndexMap(b.path, out, '3', a.path)
    expect(report.blocks).toMatchObject({ complete: 2 })
    expect(report.unknown).toBe(0)
    expect(report.mean).toBeCloseTo(1 / 12, 7)
  }
  finally { rmSync(root, { force: true, recursive: true }) }
})
