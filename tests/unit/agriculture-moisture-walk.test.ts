import { expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { harvestAssessment } from '../../resources/functions/drone/agriculture/harvest'
import { addMoisture, openMoistureWalk, removeMoisture } from '../../resources/functions/drone/agriculture/moisture-client'

const read = (name: string) => readFileSync('examples/harvest/' + name + '.csv', 'utf8')
const plan = new File([read('plan')], 'plan.csv'), cutoff = '2026-09-02T11:00:00Z'
const first = { sample: 'i1', zone: 'plot-01', east: '500030', north: '4100010', radius: '0.5', utc: '2026-09-02T09:30:00Z', moisture: '72', error: '0.50' }
function fields(row = first) {
  const data = new FormData()
  for (const [key, value] of Object.entries(row)) data.set(key, value)
  return data
}

test('independent harvest sampler resumes exact plan-bound measurements without decisions', async () => {
  const empty = await openMoistureWalk([plan], cutoff)
  expect(empty.zones).toHaveLength(4)
  expect(JSON.stringify(empty)).not.toMatch(/decision|moistureBand|surveySha256|reviewedUtc/)
  const one = await addMoisture(empty, fields())
  expect(one.csv).toBe(read('independent').split('\n').slice(0, 3).join('\n') + '\n')
  const resumed = await openMoistureWalk([new File([one.csv], 'independent.csv'), plan], cutoff)
  const two = await addMoisture(resumed, fields({ ...first, sample: 'i2', east: '500010', north: '4100030', utc: '2026-09-02T09:35:00Z', moisture: '71' }))
  expect(two.met).toBe(1)
  expect((await removeMoisture(two, 'i2')).csv).toBe(one.csv)
  const result = await harvestAssessment(read('plan'), read('samples'), cutoff, read('review'), two.csv)
  expect(result.report.validation?.zones[0]?.check).toBe('absent')
  expect(result.report.harvestAuthorized).toBe(false)
})

test('reject stale bindings, leaked review files, invented precision, edge touches and repeated sites', async () => {
  const empty = await openMoistureWalk([plan], cutoff)
  const saved = new File([read('independent')], 'independent.csv')
  await expect(openMoistureWalk([new File([read('plan').replace('rev-03', 'rev-04')], 'plan.csv'), saved], cutoff)).rejects.toThrow()
  await expect(openMoistureWalk([plan, new File([read('samples')], 'samples.csv')], cutoff)).rejects.toThrow()
  for (const change of [{ moisture: '65.001' }, { radius: '0.0005' }, { east: '500000.5' }, { error: '29' },
    { utc: '2026-09-02T11:00:01Z' }, { sample: 'i1,plot' }, { zone: 'plot-02' }])
    await expect(addMoisture(empty, fields({ ...first, ...change }))).rejects.toThrow()
  const one = await addMoisture(empty, fields())
  await expect(addMoisture(one, fields({ ...first, sample: 'i2', east: '500031' }))).rejects.toThrow()
  expect(one.count).toBe(1)
})

test('the trial plan keeps its own digest and stale evidence stays visible', async () => {
  const trial = (name: string) => new File([read('trial/' + name)], name + '.csv')
  const files = [trial('plan'), trial('independent')]
  const current = await openMoistureWalk(files, cutoff)
  expect(current.csv).toBe(read('trial/independent'))
  expect(current.entries.some(row => row.stale)).toBe(false)
  const late = await openMoistureWalk(files, '2026-09-03T11:00:00Z')
  expect(late.entries.every(row => row.stale)).toBe(true)
  expect(late.csv).toBe(current.csv)
  await expect(openMoistureWalk([plan, trial('independent')], cutoff)).rejects.toThrow()
})

test('zone progress checks age on resume and keeps older evidence even with enough recent sites', async () => {
  const csv = read('independent')
  const saved = new File([csv], 'independent.csv')
  const boundary = await openMoistureWalk([plan, saved], '2026-09-02T15:30:00Z')
  expect(boundary.met).toBe(3)
  const mixed = await openMoistureWalk([plan, saved], '2026-09-02T15:30:01Z')
  expect(mixed.met).toBe(2)
  expect(mixed.csv).toBe(csv)
  for (const walk of [boundary, mixed]) {
    const { report } = await harvestAssessment(read('plan'), read('samples'), walk.cutoff, read('review'), walk.csv)
    const site = report.validation!.zones[0]!
    expect(site.check).toBe(walk === boundary ? 'absent' : 'unchecked')
    expect(site.reasons).toEqual(walk === boundary ? [] : ['stale'])
    expect(report.harvestAuthorized).toBe(false)
  }
  expect(mixed.pending.map(z => [z.name, z.recent, z.older, z.shortfall])).toEqual([
    ['plot-01', 1, 1, 1], ['plot-04', 0, 0, 2],
  ])
  const added = await addMoisture(mixed, fields({ ...first, sample: 'i7', east: '500040', utc: '2026-09-02T11:00:00Z' }))
  expect(added.pending[0]).toMatchObject({ name: 'plot-01', recent: 2, older: 1, shortfall: 0 })
  expect(added.met).toBe(2)
  expect(added.csv.startsWith(csv)).toBe(true)
  expect(JSON.stringify(added)).not.toMatch(/decision|moistureBand|reviewedUtc|candidate/)
  const late = await openMoistureWalk([plan, saved], '2026-09-02T15:55:01Z')
  expect(late.met).toBe(0)
  expect(late.pending.map(z => z.shortfall)).toEqual([2, 2, 2, 2])
  expect(late.csv).toBe(csv)
})
