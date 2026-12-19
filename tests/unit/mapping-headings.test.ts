import { expect, test } from 'bun:test'
import { compareHeadings, headingSummary } from '../../resources/functions/drone/mapping/headings'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { budgetSurveyPacks } from '../../resources/functions/drone/mapping/packs'

const settings = await Bun.file('examples/field-survey.json').json()
const packs = { ...await Bun.file('examples/survey-packs.json').json(), packWh: settings.power.availableWh }
const field = { ...settings, boundary: [[-10, -10], [10, -10], [10, 0], [50, 0], [50, 0.5], [10, 0.5], [10, 10], [-10, 10]], holes: [] }

test('a strip between all grid columns still disqualifies an uncovered direction', async () => {
  const narrow = { ...field, boundary: field.boundary.map(([n, e]: [number, number]) => [n, e === 0.5 ? 0.05 : e]) }
  const original = createSurveyCampaign(narrow)
  expect(headingSummary(original)).toMatchObject({ samples: 1344, missed: 0, singleView: 0, eligible: false })
  const edge = original.coverage.edge
  expect(edge.missingM).toContainEqual([50, 0])
  expect(edge.missingM).toContainEqual([50, 0.025])
  expect(edge.missingM).toContainEqual([50, 0.05])
  expect(edge.missingM.length + edge.singleM.length + edge.multiple).toBe(edge.samples)
  const result = await compareHeadings(original)
  expect(result.options[1]).toMatchObject({ missed: 0, singleView: 0, edgeMissed: 0, edgeSingleView: 61, eligible: false })
  expect(result.best).toMatchObject({ edgeMissed: 0, edgeSingleView: 0, eligible: true })
  expect(result.best!.headingDeg).not.toBe(0)
}, 20000)

test('a cheap heading missing the thin strip cannot win over complete double coverage', async () => {
  const original = createSurveyCampaign(field)
  const result = await compareHeadings(original)
  expect(result.options).toHaveLength(24)
  expect(new Set(result.options.map(o => o.headingDeg)).size).toBe(24)
  expect(result.options[0]).toMatchObject({ headingDeg: 0, missed: 70, eligible: false })
  expect(result.options[1]).toMatchObject({ headingDeg: 15, missed: 0, singleView: 36, eligible: false })
  expect(result.best).toBeDefined()
  expect(result.best?.eligible).toBe(true)
  expect(result.best!.estimatedSeconds).toBeGreaterThan(original.estimatedSeconds)
  expect(original.config.headingDeg).toBe(0)
  for (const row of result.options) {
    if (!row.eligible) continue
    expect(row.missed + row.singleView).toBe(0)
    expect(row.flights).toBeGreaterThanOrEqual(result.best!.flights)
    if (row.flights === result.best!.flights)
      expect(Math.round(row.requiredWh * 1000)).toBeGreaterThanOrEqual(Math.round(result.best!.requiredWh * 1000))
  }
}, 15000)

test('cost ranking replays the selected heading with the same battery and crew ledger', async () => {
  const original = createSurveyCampaign({ ...field, headingDeg: 171.5 })
  const result = await compareHeadings(original, packs)
  expect(result.options[1]!.headingDeg).toBe(-173.5)
  const best = result.best!
  const campaign = createSurveyCampaign({ ...field, headingDeg: best.headingDeg })
  expect(best.totalCents).toBe(budgetSurveyPacks(campaign, packs).selected!.totalCents)
  expect(best.totalCents).toBe(Math.min(...result.options.filter(o => o.eligible).map(o => o.totalCents!)))
  expect((await compareHeadings(original, { ...packs, windowSeconds: 1 })).best).toBeNull()
  await expect(compareHeadings(original, { ...packs, packWh: 1 })).rejects.toThrow()
}, 20000)

test('cancelled comparisons stop before the next campaign and cannot publish partial rankings', async () => {
  const progress: number[] = []
  await expect(compareHeadings(createSurveyCampaign(field), undefined, async done => {
    progress.push(done)
    if (done === 2) throw new Error('Cancelled')
  })).rejects.toThrow('Cancelled')
  expect(progress).toEqual([1, 2])
})

test('a narrow pack budget reports each rejected alternative without selecting an incomplete plan', async () => {
  const campaign = createSurveyCampaign({ ...field, power: { ...field.power, availableWh: 15 } })
  const result = await compareHeadings(campaign)
  expect(result.rejected).toHaveLength(22)
  expect(result.rejected.every(row => row.reason.startsWith('Whole lane exceeds'))).toBe(true)
  expect(result.options.map(row => row.headingDeg)).toEqual([0, 180])
  expect(result.best).toBeNull()
})
