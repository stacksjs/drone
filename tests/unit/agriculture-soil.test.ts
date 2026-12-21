import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeCanopy } from '../../resources/functions/drone/agriculture/canopy'
import { compareCanopySoil } from '../../resources/functions/drone/agriculture/canopy-soil'
import { writeCanopyWalk } from '../../resources/functions/drone/agriculture/canopy-walk'

const source = (name: string) => readFileSync('examples/canopy/' + name + '.json', 'utf8')
const report = analyzeCanopy(source('before')), plan = source('soil-plan'), data = source('soil-checks')
function changed(patch: Record<string, unknown>) {
  const input = JSON.parse(data)
  Object.assign(input.readings[0], patch)
  return JSON.stringify(input)
}

test('soil checks include warm, non-warm, missed, unresolved and unsupported locations', () => {
  const result = compareCanopySoil(report, plan, data)
  expect(result.comparison).toMatchObject({ samples: 7, comparable: 4, misses: 1, falseAlarms: 1, unknownCoverage: 1, unchecked: 2 })
  expect(result.sites[2]).toMatchObject({ thermal: 'unknown', soil: 'present' })
  expect(result.sites[4]).toMatchObject({ thermal: 'clear', soil: 'present' })
  expect(result.sites[5]!.reading?.reason).toBe('threshold-overlap')
  expect(result.sites[6]).toMatchObject({ index: 8, reading: null, soil: 'unchecked' })
  expect(result.status).toBe('partial')
  expect(result.irrigationNeedVerified || result.prescriptionCreated || result.independentSamplingVerified).toBe(false)
  expect(compareCanopySoil(report, plan).status).toBe('planned')
})

test('include full probe and registration bounds, clock error and threshold endpoints', () => {
  const first = (patch: Record<string, unknown>) => compareCanopySoil(report, plan, changed(patch)).sites[0]!
  expect(first({ waterPpm: 190000 }).soil).toBe('unchecked')
  expect(first({ waterPpm: 189999 }).soil).toBe('present')
  expect(first({ waterPpm: 210000 }).soil).toBe('absent')
  expect(first({ measuredAtMs: 1796642099790 }).soil).toBe('present')
  expect(first({ measuredAtMs: 1796642099791 }).reading?.reason).toBe('time-skew')
  expect(first({ positionBoundM: 0.9 }).reading?.reason).toBe('registration')
  for (const patch of [{ index: 1 }, { index: 11 }, { readingId: 'sample-1' }, { depthMm: 199 },
    { measuredAtMs: 1796637600200 }, { positionBoundM: 1 }, { waterPpm: 1 }, { errorPpm: 0.5 }, { calibrationId: null }])
    expect(() => first(patch)).toThrow()
})

test('require the predeclared visit, thresholds, timing and exact evidence digests', () => {
  for (const invalid of [plan.replace('service-before', 'another'), plan.replace('synthetic', 'operator-imported'),
    plan.replace('32611', '32612'), plan.replace('500000', '500001'), plan.replace('0.8', '0.7'),
    plan.replace('0, 1', '1, 1'), plan.replace('1796637600000', '1796641200000')])
    expect(() => compareCanopySoil(report, invalid)).toThrow()
  expect(() => compareCanopySoil(report, plan + ' ', data)).toThrow()
  expect(() => compareCanopySoil(analyzeCanopy(source('before') + ' '), plan, data)).toThrow()
})

test('blind locations stay separate from measured sites, including displaced and unsampled readings', async () => {
  const root = mkdtempSync(join(tmpdir(), 'canopy-soil-'))
  try {
    const output = join(root, 'walk')
    const result = compareCanopySoil(report, plan, changed({ eastM: 500001.2 }))
    await writeCanopyWalk(output, report, result)
    const read = (path: string) => readFileSync(join(output, path), 'utf8')
    const blind = read('blind/locations.geojson')
    expect(blind).not.toMatch(/threshold|warm|thermal|probe|waterPpm|readingId|grower|present|absent/)
    const template = read('blind/soil.template.json')
    expect(() => compareCanopySoil(report, plan, template)).toThrow()
    const planned = JSON.parse(blind).features, actual = JSON.parse(read('soil.geojson')).features
    expect(actual).toHaveLength(7)
    expect(actual[0].geometry.coordinates).not.toEqual(planned[0].geometry.coordinates)
    expect(actual[6].geometry).toEqual(planned[6].geometry)
    expect(actual[6].properties).toMatchObject({ location: 'planned', reason: 'not-sampled', waterPpm: null })
    expect(actual[0].properties).toMatchObject({ location: 'measured', reason: 'below', irrigationNeedVerified: false })
    await expect(writeCanopyWalk(output, report, result)).rejects.toThrow()
  }
  finally { rmSync(root, { recursive: true, force: true }) }
})

test('require comparable samples from both groups and preserve probe evidence without usable imagery', () => {
  const input = JSON.parse(data)
  function evaluate(indices: number[], current = report) {
    const subset = JSON.stringify({ ...JSON.parse(plan), indices })
    const selected = {
      ...input, planSha256: new Bun.CryptoHasher('sha256').update(subset).digest('hex'), visitSha256: current.visit.sourceSha256,
      readings: input.readings.filter((row: { index: number }) => indices.includes(row.index)),
    }
    return compareCanopySoil(current, subset, JSON.stringify(selected))
  }
  expect(evaluate([0, 1]).status).toBe('partial')
  const covered = evaluate([0, 1, 3, 4])
  expect(covered.status).toBe('compared')
  expect(covered.comparison).toMatchObject({ comparable: 4, falseAlarms: 1, misses: 1 })
  const visit = JSON.parse(source('before'))
  visit.weather.windMps = 5
  const noImage = evaluate([0, 1, 3, 4], analyzeCanopy(JSON.stringify(visit)))
  expect(noImage.status).toBe('partial')
  expect(noImage.comparison).toMatchObject({ comparable: 0, unknownCoverage: 4, unknown: { present: 2, absent: 2 } })
})

test('exact touches on the receiver or map uncertainty boundary never count as interior points', () => {
  const first = (patch: Record<string, unknown>) => compareCanopySoil(report, plan, changed(patch)).sites[0]!
  for (const patch of [{ eastM: 500001.1 }, { eastM: 500000.9 }, { northM: 4100005.1 }, { northM: 4100004.9 }]) {
    expect(() => first({ ...patch, positionBoundM: 0.9 })).toThrow()
    expect(first({ ...patch, positionBoundM: 0.899999999 }).reading?.reason).toBe('registration')
    expect(first({ ...patch, positionBoundM: 0.8 }).reading?.reason).toBe('registration')
    expect(first({ ...patch, positionBoundM: 0.799999999 }).reading?.reason).toBe('below')
  }
})
