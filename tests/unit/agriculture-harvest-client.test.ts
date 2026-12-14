import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { harvestRows, readHarvestVisit } from '../../resources/functions/drone/agriculture/harvest-client'
import { compareScouting } from '../../resources/functions/drone/agriculture/scouting'

const at = '2026-09-02T11:00:00Z'
const file = (name: string, folder = '') => new File([readFileSync('examples/harvest/' + folder + name + '.csv')], name + '.csv')
const plan = file('plan'), samples = file('samples'), review = file('review')

test('local harvest review retains unknowns and matches the separate scouting comparison', async () => {
  const initial = await readHarvestVisit([samples, plan], at)
  expect(initial.zones.every(z => z.decision === 'unknown')).toBe(true)
  expect(initial.validation).toBeUndefined()
  const result = await readHarvestVisit([file('outcomes'), review, samples, plan, file('independent')], at)
  const rows = harvestRows(result)
  expect(rows.map(r => r.decision)).toEqual(['ready', 'hold', 'unknown', 'unknown'])
  expect(rows[2]).toMatchObject({ outcome: 'harvested', reasons: 'conflicting samples', check: 'within range' })
  expect(rows[0]!.readings).toContain('67% ± 0.5 pp')
  expect(result.validation!.comparison).toEqual(compareScouting(
    'scouting-v1,synthetic,harvest-ready,h-' + new Bun.CryptoHasher('sha256').update(JSON.stringify([
      result.planSha256, result.samplesSha256, result.reviewSha256, at,
    ])).digest('hex').slice(0, 62) + '\nsample,prediction\nplot-01,flagged\nplot-02,clear\nplot-03,unknown\nplot-04,unknown\n',
    readFileSync('examples/harvest/checks.csv', 'utf8'),
  ))
})

test('refuse ambiguous file selections and invalid bytes before displaying any decisions', async () => {
  for (const files of [
    [plan], [plan, review], [plan, samples, samples], [plan, samples, file('checks')],
    [plan, samples, file('outcomes')], [plan, file('samples', 'trial/')],
    [plan, new File([], 'samples.csv')], [plan, new File([new Uint8Array(1048577)], 'samples.csv')],
    [plan, new File([new Uint8Array([255])], 'samples.csv')], [plan, new File(['\uFEFF', samples], 'samples.csv')],
  ]) await expect(readHarvestVisit(files, at)).rejects.toThrow()
})
