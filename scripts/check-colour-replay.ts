import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The mixed fixture has two six-cell patches. Only the southern one changes.
export function checkColourReplay(inputs: string, output: string, partial: (...args: string[]) => Record<string, unknown>) {
  const hash = (file: string) => createHash('sha256').update(readFileSync(file)).digest('hex')
  const maps = join(output, 'maps'), scout = join(output, 'scout')
  const registered = partial('mapping:register', join(inputs, 'route.json'), join(inputs, 'campaign.json'), maps)
  const map = hash(join(maps, 'manifest.json'))
  assert.equal(registered.manifestSha256, map)
  assert.equal(registered.unknownPixels, 0)
  assert.equal(registered.unsupportedLossCells, 12)
  const result = partial('farming:scout', maps, map, '3000', scout)
  assert.equal(result.status, 'partial')
  assert.equal(result.unknownCells, 6)
  assert.equal(result.currentAlerts, 0)
  assert.equal(result.treatmentAuthorized, false)
  const file = join(scout, 'survey.csv')
  const survey = hash(file)
  assert.equal(result.surveySha256, survey)
  const uncertain = [18, 19, 20, 26, 27, 28]
  const evidence = JSON.parse(readFileSync(join(scout, 'registration.json'), 'utf8'))
  assert.deepEqual(evidence.unsupportedCellsByVisit, [[], uncertain, uncertain])
  const expected = Array.from({ length: 64 }, (_, i) =>
    'cell-' + i + ',' + (uncertain.includes(i) ? 'unknown' : uncertain.includes(i - 24) ? 'flagged' : 'clear'))
  assert.deepEqual(readFileSync(file, 'utf8').trimEnd().split('\n').slice(2), expected)
  const checks = join(scout, 'blind/checks.csv')
  const ids = expected.map((_, i) => 'cell-' + i).sort()
  assert.equal(readFileSync(checks, 'utf8'), ['checks-v1,' + survey, 'sample,reference',
    ...ids.map(id => id + ',unchecked'), ''].join('\n'))
  return { map, survey, blank: hash(checks) }
}
