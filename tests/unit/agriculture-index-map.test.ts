import { expect, test } from 'bun:test'
import { spawnSync } from 'node:child_process'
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
