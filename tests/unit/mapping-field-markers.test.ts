import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createHash } from 'node:crypto'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encode } from 'ts-images'
import { codedSurvey } from '../../resources/functions/drone/mapping/coded-survey'
import { fieldMarkerWords } from '../../resources/functions/drone/mapping/field-markers'
import { benchmarkFieldMarkers } from '../../scripts/benchmark-field-markers'
import { rotationTrial } from '../../scripts/benchmark-marker-rotation'
import { markerSheet } from '../../scripts/field-marker-sheet'
import { faces, render } from '../../scripts/coded-survey-fixture'

const family = 'field-6-v1'
const words = fieldMarkerWords()
const ids = words.map((_, i) => i)

test('all orientations retain ten cells of separation and reject mirrored prints', () => {
  expect(words).toHaveLength(608)
  expect(createHash('sha256').update(words.join('')).digest('hex'))
    .toBe('3fa58945fef8097e1a0f3108efe2c6bb4f3d011d3ee835d634060d8761e3aaef')
  // Independent counterclockwise transform and two 18-bit distance tables.
  const counts = Uint8Array.from({ length: 2 ** 18 }, (_, i) => i.toString(2).replaceAll('0', '').length)
  const halves = (s: string) => [Number.parseInt(s.slice(0, 18), 2), Number.parseInt(s.slice(18), 2)] as const
  const turns = words.flatMap((word) => {
    expect(word.replaceAll('0', '')).toHaveLength(18)
    let rows: string[] = word.match(/.{6}/g)!
    return Array.from({ length: 4 }, () => {
      rows = rows.map((_, x) => rows.map(row => row[5 - x]).join(''))
      return halves(rows.join(''))
    })
  })
  let minimum = 36, reflected = 36
  for (const [i, [left, right]] of turns.entries()) {
    for (let j = 0; j < i; j++) {
      const [a, b] = turns[j]!
      minimum = Math.min(minimum, counts[a ^ left]! + counts[b ^ right]!)
    }
  }
  for (const word of words) {
    const [left, right] = halves(word.match(/.{6}/g)!.map(row => [...row].reverse().join('')).join(''))
    for (const [a, b] of turns) reflected = Math.min(reflected, counts[a ^ left]! + counts[b ^ right]!)
  }
  expect(minimum).toBe(10)
  expect(reflected).toBe(6)
})

test('all 608 printed patterns survive image rotation and never supply registration', () => {
  for (let start = 0; start < ids.length; start += 32) {
    const image = markerSheet(ids.slice(start, start + 32), 8)
    const { width, height } = image
    for (let degrees = 0; degrees < 360; degrees += 15) {
      const c = Math.cos(degrees * Math.PI / 180), s = Math.sin(degrees * Math.PI / 180)
      const data = new Uint8Array(width * height * 4).fill(255)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const dx = x % 72 - 35.5, dy = y % 72 - 35.5
        const u = Math.floor(36 + c * dx + s * dy), v = Math.floor(36 + c * dy - s * dx)
        if (Math.min(u, v) < 0 || Math.max(u, v) >= 72) continue
        const source = (y - y % 72 + v) * width + x - x % 72 + u
        if (!image.data[4 * source]) data.fill(0, (y * width + x) * 4, (y * width + x) * 4 + 3)
      }
      const scan = codedSurvey({ width, height, data }, family)
      expect(scan.registrationAllowed).toBe(false)
      expect(scan.duplicates).toEqual([])
      expect(scan.readings).toHaveLength(32)
      for (const row of scan.readings) {
        const index = row.code - start
        expect(Math.hypot(row.x - (index % 8 * 72 + 36), row.y - (Math.floor(index / 8) * 72 + 36))).toBeLessThan(1.5)
      }
    }
  }
}, 30000)

test('interior grid lines locate fractional centres independently of the outer pixel box', () => {
  // Resample the printed face at 35.68 pixels across at several pixel phases.
  // The scanner receives neither the print size nor the expected translation.
  const source = markerSheet([0], 1, 4)
  for (const cx of [31.7, 32.1, 32.3, 32.4]) {
    const data = new Uint8Array(64 * 64 * 4).fill(255)
    for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
      const u = Math.floor((x + .5 - cx) * 32 / 35.68 + 24)
      const v = Math.floor((y + .5 - 32.3) * 32 / 35.68 + 24)
      if (u < 0 || v < 0 || u >= 48 || v >= 48 || source.data[4 * (v * 48 + u)]) continue
      const offset = 4 * (y * 64 + x)
      data.fill(0, offset, offset + 3)
    }
    const scan = codedSurvey({ width: 64, height: 64, data }, family)
    expect(scan.registrationAllowed).toBe(false)
    expect(scan.readings).toHaveLength(1)
    const point = scan.readings[0]!
    expect(point.code).toBe(0)
    expect(Math.hypot(point.x - cx, point.y - 32.3)).toBeLessThan(.08)
    // A white notch in one row contradicts a vertical edge. Keep both
    // coordinates from the original quadrilateral, never a mixed estimate.
    const left = Math.ceil(cx - 35.68 / 2 - .5)
    const notch = 4 * (32 * 64 + left)
    data.fill(255, notch, notch + 3)
    const [changed] = codedSurvey({ width: 64, height: 64, data }, family).readings
    expect(changed!.x).toBeCloseTo((left + Math.ceil(cx + 35.68 / 2 - .5)) / 2)
    expect(changed!.y).toBeCloseTo((14 + 50) / 2)
  }
})

test('rotated targets retain identity and subpixel repeatability across the printed set', () => {
  for (const angle of [0, .5, 1, 3, 15, 30, 45]) {
    const result = rotationTrial(angle)
    expect(result.pairs).toBe(608)
    expect(result.missing).toBe(0)
    expect(result.maximumErrorPx!).toBeLessThan(.22)
    expect(result.maximumShiftPx!).toBeLessThan(.30)
  }
}, 60000)

test('transparent pixels around a rotated face cannot supply outer edge measurements', () => {
  const source = markerSheet([37], 1, 4)
  const data = new Uint8Array(64 * 64 * 4).fill(255)
  const image = { width: 64, height: 64, data }
  let left = 64
  for (let y = 0; y < 64; y++) for (let x = 0; x < 64; x++) {
    const dx = x + .5 - 31.7, dy = y + .5 - 32.4
    const u = Math.floor(24 + .78 * dx + .45 * dy), v = Math.floor(24 - .45 * dx + .78 * dy)
    if (u < 0 || v < 0 || u >= 48 || v >= 48 || source.data[4 * (48 * v + u)]) continue
    left = Math.min(left, x)
    const offset = 4 * (y * 64 + x)
    data.fill(0, offset, offset + 3)
  }
  const [clean] = codedSurvey(image, family).readings
  expect(Math.hypot(clean!.x - 31.7, clean!.y - 32.4)).toBeLessThan(.1)
  const outside = 4 * (32 * 64 + left - 1)
  data[outside + 3] = 0
  const [withoutEdge] = codedSurvey(image, family).readings
  expect(withoutEdge!.code).toBe(37)
  expect(withoutEdge).not.toEqual(clean)
  data.fill(150, outside, outside + 3)
  expect(codedSurvey(image, family).readings).toEqual([withoutEdge!])
  data[outside + 7] = 0
  expect(codedSurvey(image, family).readings).toEqual([])
})

test('a changed cell, missing half or transparent support cannot silently assign another field ID', () => {
  expect(codedSurvey(render(faces), family).readings).toEqual([])
  for (let start = 0; start < ids.length; start += 32) {
    const image = markerSheet(ids.slice(start, start + 32), 8, 4)
    const { width, height } = image
    expect(codedSurvey({ width, height, data: new Uint8Array(image.data) }, family).readings).toHaveLength(32)
    for (let change = 0; change < 39; change++) {
      const data = new Uint8Array(image.data)
      for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
        const u = x % 48, v = y % 48, offset = (y * width + x) * 4
        if (change < 36 && Math.floor(u / 4) === 3 + change % 6 && Math.floor(v / 4) === 3 + Math.floor(change / 6))
          data.fill(255 - data[offset]!, offset, offset + 3)
        if ((change === 36 || change === 37) && u >= 8 && u < 24 && v >= 8 && v < 40)
          data.fill(change === 36 ? 0 : 255, offset, offset + 3)
        if (change === 38 && u === 24 && v === 24) data[offset + 3] = 0
      }
      expect(codedSurvey({ width, height, data }, family).readings).toEqual([])
    }
  }
}, 30000)

test('Buddy and the onboard CLI agree on the PNG and retain duplicate and empty reviews', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'field-markers-'))
  const file = join(dir, 'sheet.png')
  const args = ['mapping:markers', file]
  const options = { timeout: 30000, encoding: 'utf8' as const }
  const run = () => spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args], options)
  try {
    const png = await encode(markerSheet([0, 607], 2), 'png')
    writeFileSync(file, png)
    const buddy = spawnSync('./buddy', args, options), cli = run()
    expect(buddy.status).toBe(0)
    expect(cli.status).toBe(0)
    expect(cli.stdout).toEqual(buddy.stdout)
    expect(JSON.parse(cli.stdout)).toMatchObject({ family, registrationAllowed: false,
      sha256: createHash('sha256').update(png).digest('hex'), readings: [{ code: 0, x: 36, y: 36 }, { code: 607, x: 108, y: 36 }] })
    writeFileSync(file, await encode(markerSheet([607, 607], 2), 'png'))
    const duplicate = run()
    expect(duplicate.status).toBe(2)
    expect(JSON.parse(duplicate.stdout).duplicates).toEqual([607])
    const blank = markerSheet([0], 1)
    blank.data.fill(255)
    writeFileSync(file, await encode(blank, 'png'))
    expect(run().status).toBe(2)
    writeFileSync(file, png.slice(0, -1))
    expect(run().status).toBe(1)
  }
  finally { rmSync(dir, { recursive: true, force: true }) }
}, 60000)

test('withhold low contrast, severe motion blur, implausible aspect ratios and overloaded sheets', () => {
  const dense = markerSheet(ids, 32, 4)
  expect(codedSurvey({ ...dense, data: new Uint8Array(dense.data) }, family)).toEqual({
    family, status: 'overloaded', readings: [], duplicates: [], registrationAllowed: false,
  })
  for (let start = 0; start < ids.length; start += 32) {
    const image = markerSheet(ids.slice(start, start + 32), 8)
    const { width, height } = image
    const faded = new Uint8Array(image.data)
    const blurred = new Uint8Array(image.data)
    const compressed = new Uint8Array(width * height * 2)
    for (let y = 0; y < height; y++) {
      let total = 0
      const grey = (x: number) => x < 0 || x >= width ? 255 : image.data[4 * (y * width + x)]!
      for (let i = -10; i < 10; i++) total += grey(i)
      for (let x = 0; x < width; x++) {
        const offset = (y * width + x) * 4
        total += grey(x + 10)
        blurred.fill(Math.round(total / 21), offset, offset + 3)
        total -= grey(x - 10)
        faded.fill(grey(x) ? 145 : 110, offset, offset + 3)
        if (!(x % 2)) compressed.set(image.data.subarray(offset, offset + 4), offset / 2)
      }
    }
    for (const data of [faded, blurred]) expect(codedSurvey({ width, height, data }, family).readings).toEqual([])
    expect(codedSurvey({ width: width / 2, height, data: compressed }, family).readings).toEqual([])
  }
})

test('the same extended targets support two synthetic visits only after replanning the frame margins', () => {
  expect(() => benchmarkFieldMarkers('inside', true)).toThrow('Too little shared control')
  const original = benchmarkFieldMarkers('extended')
  expect(original.runs.map(r => r.complete)).toEqual([504, 504])
  const replay = benchmarkFieldMarkers('extended', true)
  expect(replay).toMatchObject({ evidence: 'synthetic', registrationAllowed: false, positions: 588,
    requested: 4480, insetMm: 2500, photos: 560 })
  for (const [index, run] of replay.runs.entries()) {
    expect(run).toMatchObject({ visible: 4480, wrong: 0, complete: 560, heldOut: { count: 2240 }, adjacentStripPairs: { count: 3552 } })
    expect(run.heldOut.maximumMm).toBeCloseTo(index ? 28.860 : 25.277, 2)
    expect(run.adjacentStripPairs.maximumMm).toBeCloseTo(index ? 36.693 : 37.166, 2)
  }
  expect(replay.repeatedChecks.count).toBe(2240)
  expect(replay.repeatedChecks.maximumMm).toBeCloseTo(48.311, 2)
}, 60000)
