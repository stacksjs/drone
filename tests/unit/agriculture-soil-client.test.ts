import { expect, test } from 'bun:test'
import { soilDecimal, soilPosition } from '../../resources/functions/drone/agriculture/soil-reading'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeCanopy } from '../../resources/functions/drone/agriculture/canopy'
import { compareCanopySoil } from '../../resources/functions/drone/agriculture/canopy-soil'
import { writeCanopyWalk } from '../../resources/functions/drone/agriculture/canopy-walk'
import { openSoilWalk, releaseSoilDownload, soilDownload } from '../../resources/functions/drone/agriculture/soil-client'

const read = (name: string) => readFileSync('examples/canopy/' + name + '.json', 'utf8')
const visit = analyzeCanopy(read('before')), plan = read('soil-plan')
const measurements = read('soil-checks')
const saved = (text: string) => new File([text], 'soil-checks.json')
const roster = (text: string) => new File([text], 'soil-walk.json')

async function exported() {
  const root = mkdtempSync(join(tmpdir(), 'soil-client-'))
  try {
    const dir = join(root, 'walk')
    await writeCanopyWalk(dir, visit, compareCanopySoil(visit, plan))
    return readFileSync(join(dir, 'blind/soil-walk.json'), 'utf8')
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}

test('private walk resumes independent readings and returns the same units and sample identities', async () => {
  const text = await exported()
  expect(text).not.toMatch(/threshold|warm|thermal|probe|grower|calibration|readingId|waterPpm/)
  const { walk, samples } = await openSoilWalk([saved(measurements), roster(text)])
  expect(walk.indices).toEqual([0, 1, 2, 3, 4, 5, 8])
  expect(samples).toEqual(JSON.parse(measurements).readings)
  const file = soilDownload(walk, samples)
  try {
    const output = await (await fetch(file)).text()
    expect(JSON.parse(output)).toEqual(JSON.parse(measurements))
    expect(compareCanopySoil(visit, plan, output).comparison).toEqual(compareCanopySoil(visit, plan, measurements).comparison)
  }
  finally { releaseSoilDownload(file) }
})

test('reject ambiguous selection, a modified visit, wrong depth, duplicates and unfinished readings', async () => {
  const text = await exported()
  const file = roster(text)
  for (const inputs of [[], [saved(measurements)], [file, roster(text)], [file, saved(measurements), saved(measurements)],
    [roster(text.replace('"indices":[0,1', '"indices":[1,1'))], [roster(text.replace('32611', '99999'))],
    [roster(text.replace('{"version"', '{"thermal":0,"version"'))]])
    await expect(openSoilWalk(inputs)).rejects.toThrow()
  for (const input of [
    measurements.replace('sample-0', 'sample-1'), measurements.replace('"index": 0', '"index": 1'),
    measurements.replace('"depthMm": 200', '"depthMm": 250'), measurements.replace('145000', 'null'),
    measurements.replace(JSON.parse(text).visitSha256, '0'.repeat(64)), measurements.replace(JSON.parse(text).planSha256, '0'.repeat(64)),
    measurements.replace('"eastM": 500001', '"eastM": 500003'),
  ]) await expect(openSoilWalk([file, saved(input)])).rejects.toThrow()
})

test('soil form preserves decimal receiver entries and uses the grid origin for fractional cells', () => {
  expect(soilDecimal('0500001.100000000')).toBe(500001.1)
  expect(soilDecimal('0.000000001')).toBe(1e-9)
  expect(() => soilDecimal('9000000.000000001')).toThrow()
  const grid = { westM: 500000.1, southM: 4100000.2, cellSizeM: 0.3, width: 4, height: 3, depthMm: 200, approvedAtMs: 1 }
  // Cell 6 is third from the west, second from the north.
  expect(soilPosition(grid, 6, 500000.85, 4100000.65, 0.149999999).inside).toBeTrue()
  expect(soilPosition(grid, 6, 500000.85, 4100000.65, 0.15).inside).toBeFalse()
  expect(soilPosition(grid, 6, 500000.85, 4100000.8, 0).inside).toBeFalse()
})

test('fractional UTM cells agree with independent whole millimetre checks at corners and interior sites', () => {
  const grid = { westM: 500000.1, southM: 4100000.2, cellSizeM: 0.3, width: 4, height: 3, depthMm: 200, approvedAtMs: 1 }
  const centres = [[0, 500000250, 4100000950], [6, 500000850, 4100000650], [11, 500001150, 4100000350]] as const
  for (const [index, east, north] of centres) {
    for (let x = -150; x <= 150; x += 10) {
      for (let y = -150; y <= 150; y += 10) {
        for (const error of [0, 10, 30, 45, 100, 150]) {
          const eastM = (east + x) / 1000, northM = (north + y) / 1000
          const radial = soilPosition(grid, index, eastM, northM, error / 1000, { maxOffsetM: 0.125 })
          const map = soilPosition(grid, index, eastM, northM, error / 1000, { mapErrorM: 0.02 })
          const reach = Math.max(Math.abs(x), Math.abs(y)) + error
          expect(radial.inside).toBe(reach < 150)
          expect(radial.registered).toBe(error <= 125 && x * x + y * y <= (125 - error) ** 2)
          expect(map.registered).toBe(reach + 20 < 150)
        }
      }
    }
  }
})

test('team files replay the single walk comparison in either selection order', async () => {
  const sheet = roster(await exported())
  const data = JSON.parse(measurements)
  const a = new File([JSON.stringify({ ...data, readings: data.readings.slice(0, 2) })], 'readings-a.json')
  const b = new File([JSON.stringify({ ...data, readings: data.readings.slice(2) })], 'readings-b.json')
  const result = await openSoilWalk([b, sheet, a])
  expect(result).toEqual(await openSoilWalk([sheet, a, b]))
  expect(result.teams).toEqual([{ file: a.name, count: 2 }, { file: b.name, count: data.readings.length - 2 }])
  expect(result.samples).toEqual(data.readings)
  const url = soilDownload(result.walk, result.samples)
  try {
    const output = await (await fetch(url)).text()
    expect(JSON.parse(output)).toEqual(data)
    expect(output).toBe(JSON.stringify(data) + '\n')
    expect(compareCanopySoil(visit, plan, output)).toEqual({
      ...compareCanopySoil(visit, plan, measurements), measurementsSha256: Bun.SHA256.hash(output, 'hex'),
    })
  }
  finally { releaseSoilDownload(url) }
})

test('no partial return for a collision, wrong team file, depth or visit', async () => {
  const sheet = roster(await exported())
  const data = JSON.parse(measurements), [first, second] = data.readings
  const file = (readings: unknown[], name = 'readings-b.json', visitSha256 = data.visitSha256) =>
    new File([JSON.stringify({ ...data, readings, visitSha256 })], name)
  const a = file([first], 'readings-a.json')
  for (const bad of [
    file([{ ...first, readingId: 'distinct' }]), file([{ ...second, readingId: first.readingId }]),
    file([{ ...second, depthMm: 450 }]), file([second], undefined, '0'.repeat(64)),
    file([second], a.name), file([second], 'readings-b (1).json'), file([]),
    file([second], 'soil-checks.json'), new File(['x'.repeat(4 * 1024 * 1024)], 'readings-b.json'),
  ]) await expect(openSoilWalk([sheet, a, bad])).rejects.toThrow()
})
