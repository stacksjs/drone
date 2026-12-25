import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { markerSheet } from '../../scripts/field-marker-sheet'
import { pestHash } from '../../resources/functions/drone/agriculture/pests'
import { createMarkerScanner } from '../../resources/functions/drone/mapping/coded-survey'
import { markerVisitPlan } from '../../resources/functions/drone/mapping/marker-visit'

test('reuse a fixed marker workspace across oversized, masked and clean frames without splitting a dark component', () => {
  const width = 720, height = 720
  const scanner = createMarkerScanner(width, height, 'field-6-v1')
  expect(scanner.scratchBytes).toBe(width * height + 7004 * 4)
  const data = new Uint8Array(width * height * 4).fill(255)
  const image = { width, height, data }
  const sheet = markerSheet([607, 1], 2)
  function row(y: number, start: number, end: number) {
    for (let x = start; x < end; x++) data.fill(0, 4 * (y * width + x), 4 * (y * width + x) + 3)
  }
  for (let y = 0; y < 72; y++)
    data.set(sheet.data.subarray(y * 576, (y + 1) * 576), 4 * (width * (y + 600) + 300))
  const clean = scanner.scan(image)
  expect(clean.readings.map(r => r.code)).toEqual([607, 1])
  // A full-width connected region with a long one-pixel spur into ID 607.
  // Its tail must never be reconsidered as a standalone marker.
  for (let y = 0; y < 500; y++) row(y, 0, width)
  for (let y = 500; y <= 612; y++) row(y, 336, 337)
  expect(scanner.scan(image).readings.map(r => r.code)).toEqual([1])
  data.fill(255, 0, width * 4 * 612)
  expect(scanner.scan(image)).toEqual(clean)
  data[4 * (width * 636 + 336) + 3] = 0
  expect(scanner.scan(image).readings.map(r => r.code)).toEqual([1])
  data.fill(0)
  expect(scanner.scan(image).readings).toEqual([])
  data.fill(255)
  expect(scanner.scan(image).readings).toEqual([])
  expect(() => scanner.scan({ ...image, height: height - 1 })).toThrow()
  expect(() => createMarkerScanner(8192, 8192, 'field-6-v1')).toThrow()
})

test('visit requires a pinned ordered plan, distinct sources and bounded IDs', () => {
  const one = { directory: 'first', manifestSha256: pestHash('one'), expected: [0, 607] }
  const two = { directory: 'second', manifestSha256: pestHash('two'), expected: [] }
  const plan = (frames: unknown[]) => JSON.stringify({ profile: 'field-6-visit-v1', frames })
  const text = plan([one, two])
  expect(markerVisitPlan(text, pestHash(text))).toEqual([one, two])
  expect(() => markerVisitPlan(plan([two, one]), pestHash(text))).toThrow()
  for (const change of [{ directory: '../first' }, { directory: 'first' }, { manifestSha256: one.manifestSha256 },
    { manifestSha256: 'a' }, { expected: [0, 0] }, { expected: [608] }, { expected: [-1] }, { expected: [1.5] },
    { expected: ['0'] }, { expected: Array.from({ length: 133 }, (_, i) => i) }, { extra: true }]) {
    const bad = plan([one, { ...two, ...change }])
    expect(() => markerVisitPlan(bad, pestHash(bad))).toThrow()
  }
  for (const count of [0, 640, 641]) {
    const input = plan(Array.from({ length: count }, (_, i) => ({ ...one, directory: 'f-' + i, manifestSha256: pestHash(String(i)) })))
    if (count === 640) expect(markerVisitPlan(input, pestHash(input))).toHaveLength(640)
    else expect(() => markerVisitPlan(input, pestHash(input))).toThrow()
  }
})

test('missing captures leave no report from Buddy or the standalone entry point', () => {
  const root = mkdtempSync(join(tmpdir(), 'marker-visit-'))
  try {
    const text = JSON.stringify({ profile: 'field-6-visit-v1', frames: [
      { directory: 'first', manifestSha256: pestHash('one'), expected: [1] },
    ] })
    const input = join(root, 'visit.json'), output = join(root, 'new')
    writeFileSync(input, text)
    for (const prefix of [['./buddy'], [process.execPath, '--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts']]) {
      const result = spawnSync(prefix[0]!, [...prefix.slice(1), 'mapping:marker-visit', input, pestHash(text), output],
        { encoding: 'utf8', timeout: 30000 })
      expect(result.status).toBe(1)
      expect(result.stderr).toContain('Marker visit unavailable')
      expect(result.stderr).not.toContain(root)
      expect(existsSync(output)).toBe(false)
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 60000)
