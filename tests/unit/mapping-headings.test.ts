import { expect, test } from 'bun:test'
import { planFieldFiles } from '../../resources/functions/drone/mapping/field-client'
import { compareHeadingScenarios, compareHeadings, headingSummary, prepareDirections } from '../../resources/functions/drone/mapping/headings'
import { campaignDirection, createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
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
  const tight = { ...packs, windowSeconds: 1 }
  const late = await compareHeadings(original, tight)
  expect(late.best).toBeNull()
  expect(await compareHeadingScenarios(original, [packs, tight])).toEqual([result, late])
  await expect(compareHeadingScenarios(original, [packs, { ...packs, packWh: 1 }])).rejects.toThrow()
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

test('recompute the disk series and pack cost for each candidate including reversed sweeps', async () => {
  const config = await Bun.file('examples/survey-74wh.json').json()
  const storage = await Bun.file('examples/survey-series.json').json()
  const inventory = await Bun.file('examples/survey-packs.json').json()
  const original = createSurveyCampaign(config, storage)
  const result = await compareHeadings(original, inventory)
  expect(result.options.length).toBe(24)
  expect(result.simulatorCandidate).toBeNull()
  expect(result.best?.eligible).toBe(true)
  const totals = new Set<number>()
  for (const row of result.options) {
    const exact = createSurveyCampaign({ ...config, headingDeg: row.headingDeg }, storage)
    expect(row.flights).toBe(exact.flights.length)
    expect(row.totalCents).toBe(budgetSurveyPacks(exact, inventory).selected!.totalCents)
    expect(row.series).toEqual(exact.series)
    expect(row.series?.physicalStorageVerified).toBe(false)
    expect(row.series?.cadenceVerified).toBe(false)
    totals.add(row.series!.totalBudgetBytes)
  }
  expect(totals.size).toBeGreaterThan(1)
  expect(result.best!.totalCents).toBe(Math.min(...result.options.filter(row => row.eligible).map(row => row.totalCents!)))
}, 30000)

test('field preview keeps the disk budget without requiring pack prices and rejects ambiguous inputs', async () => {
  const fieldFiles = await Promise.all(['field-camera.json', 'field-plot.geojson', 'survey-series.json'].map(async name =>
    new File([await Bun.file('examples/' + name).text()], name)))
  const source = await planFieldFiles(fieldFiles)
  expect(source.original!.disk).toContain('738 MiB')
  expect(source.preview(15)).toMatchObject({ totalCents: null, photos: 178, series: { photoLimit: 191 } })
  expect(source.preview(15).disk).toContain('714 MiB')
  await expect(planFieldFiles([...fieldFiles, fieldFiles[2]!])).rejects.toThrow()
  const invalid = (text: string) => planFieldFiles([fieldFiles[0]!, fieldFiles[1]!, new File([text], 'survey-series.json')])
  await expect(invalid(' '.repeat(4097))).rejects.toThrow('4 KiB')
  await expect(invalid('{"profile":"imx500-series-v1","perSeriesMiB":768,"maxCycleMs":4000}')).rejects.toThrow('cycle incompatible')
})

test('a rejected first direction preserves the field, disk limit, prices and explicit preview choice', async () => {
  const survey = await Bun.file('examples/field-camera.json').text()
  const polygon = await Bun.file('examples/field-plot.geojson').text()
  const disk = { profile: 'imx500-series-v1', perSeriesMiB: 41, maxCycleMs: 3000 }
  const files = [new File([survey], 'config.json'), new File([polygon], 'field.geojson'),
    new File([JSON.stringify(disk)], 'survey-series.json'), new File([JSON.stringify({ ...packs, packWh: 74 })], 'survey-packs.json')]
  const source = await planFieldFiles(files)
  expect(source.original).toBeNull()
  expect(source.rejection).toContain('series images 23 > 10')
  const result = await source.compare(async () => {})
  expect(result.options.length + result.rejected.length).toBe(24)
  expect(result.rejected[0]).toEqual({ headingDeg: 0, reason: source.rejection })
  expect(result.best).toMatchObject({ eligible: true, series: { photoLimit: 10 } })
  expect(result.best!.totalCents).toBeGreaterThan(0)
  expect(source.preview(90)).toMatchObject({ headingDeg: 90, series: { photoLimit: 10 } })
  expect(() => source.preview(0)).toThrow('series images')
  expect(source.original).toBeNull()
  await expect(source.compare(async () => { throw new Error('Cancelled') })).rejects.toThrow('Cancelled')
}, 30000)

test('a 10 ha comparison retains every failed direction and still checks shared constraints', async () => {
  const config = await Bun.file('examples/survey-74wh.json').json()
  const disk = await Bun.file('examples/survey-series.json').json()
  const task = { ...config, headingDeg: 90, crosshatch: false, boundary: [[-200, -125], [200, -125], [200, 125], [-200, 125]] }
  const start = prepareDirections(task, disk)
  expect(start.original).toBeNull()
  expect(start.rejection).toContain('lane resource budget')
  const report = await start.compare()
  expect(report.best).toBeNull()
  expect(report.options).toEqual([])
  expect(new Set(report.rejected.map(row => row.headingDeg)).size).toBe(24)
  expect(report.rejected.filter(row => row.reason.includes('2048'))).toHaveLength(6)
  expect(report.rejected.filter(row => row.reason.includes('lane resource'))).toHaveLength(18)
  expect(() => prepareDirections(task, disk, packs)).toThrow('declared energy')
  expect(() => prepareDirections(task, { ...disk, maxCycleMs: 60000 })).toThrow('capture cycle')
  expect(() => prepareDirections({ ...task, headingDeg: 181 }, disk)).toThrow('heading')
  expect(() => prepareDirections({ ...task, maxGsdM: .001 }, disk)).toThrow('GSD')
})

test('campaign lanes at right angles are exactly parallel to the field axes', () => {
  const campaign = createSurveyCampaign({ ...field, crosshatch: true, headingDeg: 90 })
  for (const lane of campaign.lanes) {
    const axis = lane.headingDeg === 90 ? 0 : 1
    expect(lane.fromM[axis]).toBe(lane.toM[axis])
  }
})

test('campaign directions track the unit circle throughout both sweeps', () => {
  let maxError = 0
  for (let step = -7200; step <= 10800; step++) {
    const angle = step / 40
    const [north, east] = campaignDirection(angle)
    const radians = angle * Math.PI / 180
    maxError = Math.max(maxError, Math.abs(north - Math.cos(radians)), Math.abs(east - Math.sin(radians)),
      Math.abs(north * north + east * east - 1))
  }
  expect(maxError).toBeLessThan(2e-15)
  expect(campaignDirection(120)).toEqual([-.5, Math.sqrt(3) / 2])
  expect(campaignDirection(-120)).toEqual([-.5, -Math.sqrt(3) / 2])
  for (const invalid of [NaN, Infinity, -181, 271]) expect(() => campaignDirection(invalid)).toThrow()
})

test('the 120 degree field preview separates a pack just below the lane 12 cutoff from an exact fit', async () => {
  const config = await Bun.file('examples/field-camera.json').json()
  const other = await Promise.all(['field-plot.geojson', 'survey-series.json'].map(async name =>
    new File([await Bun.file('examples/' + name).text()], name)))
  async function preview(availableWh: number) {
    const input = { ...config, headingDeg: 120, power: { ...config.power, availableWh } }
    return (await planFieldFiles([new File([JSON.stringify(input)], 'camera.json'), ...other])).original!
  }
  const lower = await preview(58.444738270638304)
  expect(lower.flightRows).toEqual([
    'Flight 1 · lane-1 to lane-9 · 80 photos · 9.52 Wh above reserve',
    'Flight 2 · lane-10 to lane-20 · 102 photos · 2.85 Wh above reserve',
  ])
  const exact = await preview(58.44473827063832)
  expect(exact.flightRows[0]).toContain('lane-1 to lane-12')
  expect(exact.flightRows[0]).toContain('No margin above reserve')
  expect(exact.flightRows[1]).toContain('lane-13 to lane-20')
  expect(exact.simulatorBlockers).toContain('mission-validation')
})

test('a single charged pack blocks the field visit until two are available', async () => {
  const files = await Promise.all(['field-camera.json', 'field-plot.geojson', 'survey-series.json'].map(async name =>
    new File([await Bun.file('examples/' + name).text()], name)))
  const input = await Bun.file('examples/limited-visit/survey-packs.json').json()
  const plan = (chargedPackLimit: number) => planFieldFiles([...files, new File([JSON.stringify({ ...input, chargedPackLimit })], 'survey-packs.json')])
  const limited = await plan(1)
  const comparison = await limited.compare()
  expect(comparison.best).toBeNull()
  expect(comparison.simulatorCandidate).toBeNull()
  expect(comparison.options.every(row => !row.eligible && row.totalCents === null)).toBe(true)
  expect(limited.preview(15)).toMatchObject({ chargedPackLimit: 1, minimumPacksInWindow: 2, visitTime: 'Short by 1 pack within the visit window' })
  expect((await (await plan(2)).compare()).best).toMatchObject({ headingDeg: 15, packs: 2, totalCents: 67759 })
}, 30000)

test('a complete raw campaign must fit the combined image budget even when every flight passes', async () => {
  const settings = await Bun.file('examples/field-simulation.json').json()
  const input = { ...settings, power: { ...settings.power, availableWh: 7 },
    boundary: [[-2, -7], [2, -7], [2, 7], [-2, 7]], holes: [] }
  const plan = createSurveyCampaign(input)
  expect(plan.estimatedPhotos).toBe(630)
  expect(plan.flights.every(flight => !flight.ownedSimulator.blockers.length)).toBe(true)
  expect(headingSummary(plan)).toMatchObject({ eligible: true, simulatorBlockers: ['combined-image-budget'] })
  expect(() => createSurveyCampaign({ ...input, simulatorSplit: true })).toThrow('combined image budget')
  const comparison = await compareHeadings(plan)
  expect(comparison.simulatorCandidate).toBeNull()
  expect(comparison.best).not.toBeNull()
}, 30000)
