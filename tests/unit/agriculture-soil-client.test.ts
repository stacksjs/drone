import { expect, test } from 'bun:test'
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
