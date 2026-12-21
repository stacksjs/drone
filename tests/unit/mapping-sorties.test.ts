import { expect, test } from 'bun:test'
import { command } from '@stacksjs/testing'
import { compareFarmOptics, compareFarmSites } from '../../scripts/qualify-farm-optics'
import { createSurveyCampaign, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { syntheticFarmPlan } from '../../resources/functions/drone/drivers/synthetic-survey'

test('native farm campaign retains all 24 lanes and flags unsupported simulation before execution', async () => {
  const result = await command(['mapping:plan', '--sorties', '--config', 'examples/survey-farm.json']).withTimeout(60000)
  expect(result.exitCode).toBe(0)
  const report = JSON.parse(result.stdout)
  const { survey } = syntheticFarmPlan()
  expect(report.config).toEqual(survey.config)
  expect(report.evidence).toBe('planned-only')
  expect(report.physicalFlightEnabled).toBe(false)
  expect(report.estimatedPhotos).toBe(9 * 19 + 15 * 11)
  expect(report.lanes.map((l: { id: string }) => l.id)).toEqual(survey.lanes.map(l => l.id))
  expect(report.flights).toHaveLength(2)
  expect(report.flights[0]).toMatchObject({ firstLane: 'lane-1', lastLane: 'lane-16', estimatedPhotos: 248 })
  expect(report.flights[1]).toMatchObject({ firstLane: 'lane-17', lastLane: 'lane-24', estimatedPhotos: 88 })
  for (const flight of report.flights) {
    expect(flight.requiredWh + flight.marginAboveReserveWh).toBeCloseTo(105, 7)
    expect(flight.marginAboveReserveWh).toBeGreaterThan(0)
    expect(flight.ownedSimulator.blockers).toContain('mission-duration')
    expect(flight.ownedSimulator.blockers).toContain('physics-origin')
    expect(flight.ownedSimulator.blockers).toContain('altitude')
    expect(flight.ownedSimulator.blockers).toContain('radius')
  }
  expect(report.coverage).toMatchObject({ areaSamples: 4096, coveredSamples: 4096, overlappingSamples: 4096, missingCentresM: [] })
}, 65000)

test('minimum flights and energy match every possible ordered split for a five-lane field', () => {
  const c = exampleSurveyConfig()
  const { lanes } = createSurveyPlan(c)
  c.power.availableWh = 5
  expect(() => createSurveyPlan(c)).toThrow('reserve')
  const campaign = createSurveyCampaign(c)
  const candidates = []
  for (let mask = 0; mask < 16; mask++) {
    let start = 0, total = 0, count = 0, valid = true
    for (let i = 0; i < 5; i++) {
      if (i < 4 && !(mask & (1 << i))) continue
      const route = [[0, 0], ...lanes.slice(start, i + 1).flatMap(l => [l.fromM, l.toM]), [0, 0]]
      let distance = 3
      for (let j = 1; j < route.length; j++)
        distance += Math.hypot(route[j]![0]! - route[j - 1]![0]!, route[j]![1]! - route[j - 1]![1]!)
      const wh = (16 + (i + 1 - start) * 4 + distance / 0.4) / 15
      if (wh > 3.5) valid = false
      total += wh
      count++
      start = i + 1
    }
    if (valid) candidates.push({ count, total })
  }
  const best = candidates.sort((a, b) => a.count - b.count || a.total - b.total)[0]!
  expect(campaign.flights).toHaveLength(best.count)
  expect(campaign.requiredWh).toBeCloseTo(best.total, 8)
  expect(campaign.flights.every(f => f.requiredWh <= 3.5)).toBe(true)
  c.power.availableWh = 1
  expect(() => createSurveyCampaign(c)).toThrow('Whole lane exceeds')
})

test('coverage excludes holes, validates input and respects minimum camera interval', () => {
  const c = exampleSurveyConfig()
  c.holes = [[[-0.4, -0.4], [0.4, -0.4], [0.4, 0.4], [-0.4, 0.4]]]
  c.minTriggerIntervalMs = 800
  const campaign = createSurveyCampaign(c)
  expect(campaign.coverage.areaSamples).toBe(4096 - 1024)
  expect(campaign.coverage.edge.samples).toBe(8 * 32)
  expect(campaign.spacingM).toBeCloseTo(0.32, 8)
  expect(() => createSurveyCampaign({ ...c, unknown: true })).toThrow()
  expect(() => createSurveyCampaign({ ...c, minTriggerIntervalMs: 900 })).toThrow('trigger capacity')
  expect(createSurveyCampaign(exampleSurveyConfig()).flights[0]!.ownedSimulator.blockers).toEqual([])
})

import { budgetSurveyPacks } from '../../resources/functions/drone/mapping/packs'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

test('farm pack comparison keeps storage and energy limits separate and prices repeated visits', async () => {
  const standard = await Bun.file('examples/survey-farm.json').json()
  standard.power.availableWh = 74
  expect(createSurveyCampaign(standard).flights).toHaveLength(3)
  const input = await Bun.file('examples/survey-packs.json').json()
  const campaign = createSurveyCampaign(await Bun.file('examples/survey-74wh.json').json())
  expect(campaign.photoLimitPerFlight).toBe(Math.floor(64 * 1024 * 1024 / (640 * 480 * 4)))
  expect(campaign.flights.map(f => f.estimatedPhotos)).toEqual([38, 38, 38, 38, 52, 44, 44, 44])
  expect(campaign.usableWhPerFlight).toBeCloseTo(51.8)
  for (const f of campaign.flights) {
    expect(f.ownedSimulator.blockers).not.toContain('camera')
    expect(f.ownedSimulator.blockers).toContain('altitude')
    expect(f.ownedSimulator.blockers).toContain('radius')
  }
  const report = budgetSurveyPacks(campaign, input)
  expect(report.minimumPacksInWindow).toBe(6)
  expect(report.selected).toMatchObject({ packs: 8, elapsedSeconds: 3615, waitSeconds: 0, inventoryCents: 44000, totalCents: 74125 })
  expect(budgetSurveyPacks(campaign, { ...input, visits: 3 }).selected?.packs).toBe(7)
  const once = budgetSurveyPacks(campaign, { ...input, visits: 1 })
  expect(once.selected).toMatchObject({ packs: 6, elapsedSeconds: 8866, waitSeconds: 5251, inventoryCents: 33000, totalCents: 40389 })
  const timeline = once.selected!.timeline
  expect(timeline[0]!.recharge).toEqual({ startSeconds: 1176, readySeconds: 4776 })
  expect(timeline[1]!.recharge).toEqual({ startSeconds: 4776, readySeconds: 8376 })
  expect(timeline[6]).toMatchObject({ pack: 1, startSeconds: 4956, recharge: null })
  expect(timeline[7]).toMatchObject({ pack: 2, startSeconds: 8556, recharge: null })
  expect(budgetSurveyPacks(campaign, { ...input, windowSeconds: 3615, supervisedRecharge: null }).minimumPacksInWindow).toBe(8)
  expect(budgetSurveyPacks(campaign, { ...input, windowSeconds: 3614 }).selected).toBeNull()
  for (const bad of [{ packWh: 150 }, { windowSeconds: 0 }, { visits: 1.5 }, { crewCentsPerHour: -1 },
    { supervisedRecharge: {} }, { supervisedRecharge: { preparationSeconds: 1, chargerSeconds: 0 } }, { extra: true }])
    expect(() => budgetSurveyPacks(campaign, { ...input, ...bad })).toThrow()
})

test('pack CLI rejects mismatched capacity and returns a report with exit 2 when no option fits', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'pack-report-'))
  try {
    const file = join(dir, 'packs.json')
    const input = await Bun.file('examples/survey-packs.json').json()
    await writeFile(file, JSON.stringify({ ...input, windowSeconds: 3600 }))
    const args = ['mapping:plan', '--packs', file]
    expect((await command(args).withTimeout(60000)).exitCode).toBe(1)
    expect((await command([...args, '--sorties', '--config', 'examples/survey-farm.json']).withTimeout(60000)).exitCode).toBe(1)
    const result = await command([...args, '--sorties', '--config', 'examples/survey-74wh.json']).withTimeout(60000)
    expect(result.exitCode).toBe(2)
    const report = JSON.parse(result.stdout)
    expect(report.packBudget.minimumPacksInWindow).toBeNull()
    expect(report.packBudget.selected).toBeNull()
    expect(report.packBudget.alternatives).toHaveLength(8)
    expect(report.physicalFlightEnabled).toBe(false)
  }
  finally { await rm(dir, { recursive: true, force: true }) }
}, 190000)

test('disk series retains whole lanes, checks throughput and cannot remove simulator blockers', async () => {
  const config = await Bun.file('examples/survey-74wh.json').json()
  const storage = await Bun.file('examples/survey-series.json').json()
  const campaign = createSurveyCampaign(config, storage)
  expect(campaign.photoLimitPerFlight).toBe(191)
  expect(campaign.series?.totalBudgetBytes).toBe((4 * 336 + 3) * 1024 * 1024)
  expect(campaign.flights.map(f => f.estimatedPhotos)).toEqual([114, 145, 77])
  expect(campaign.physicalFlightEnabled).toBe(false)
  expect(campaign.flights.every(f => f.ownedSimulator.blockers.includes('camera'))).toBe(true)
  expect(createSurveyCampaign(config, { ...storage, perSeriesMiB: 2048 }).photoLimitPerFlight).toBe(256)
  expect(createSurveyCampaign(config).photoLimitPerFlight).toBe(54)
  expect(() => createSurveyCampaign(config, { ...storage, maxCycleMs: 3658 })).toThrow('cycle')
  expect(() => createSurveyCampaign(config, { ...storage, perSeriesMiB: 76 })).toThrow('Whole lane')
  expect(() => createSurveyCampaign(exampleSurveyConfig(), storage)).toThrow('dimensions')
  expect(() => createSurveyCampaign(config, { ...storage, extra: true })).toThrow()
})

test('visit window includes the return and processing and charges inventory only once', async () => {
  const campaign = createSurveyCampaign(await Bun.file('examples/survey-74wh.json').json())
  const input = await Bun.file('examples/visit/survey-packs.json').json()
  const exact = { ...input, windowSeconds: 7815 }
  const report = budgetSurveyPacks(campaign, exact)
  expect(report.selected).toMatchObject({
    packs: 8, inventoryCents: 44000, elapsedSeconds: 3615, crewCents: 65125, totalCents: 121125,
    visit: { onSiteSeconds: 4515, totalSeconds: 7815, travelCents: 12000, supervisionSeconds: 0, supervisionCents: 0 },
  })
  expect(budgetSurveyPacks(campaign, { ...exact, windowSeconds: 7814 }).selected).toBeNull()
  for (const visit of [{ ...input.visit, setupSeconds: -1 }, { ...input.visit, returnSeconds: undefined }, { ...input.visit, extra: 1 }])
    expect(() => budgetSurveyPacks(campaign, { ...exact, visit })).toThrow()
  expect(() => budgetSurveyPacks(campaign, { ...exact, profile: 'survey-packs-v1' })).toThrow()
})

test('one supervisor covers overlapping preparation and charging without charging twice', async () => {
  const campaign = createSurveyCampaign(await Bun.file('examples/survey-74wh.json').json())
  const input = await Bun.file('examples/visit/survey-packs.json').json()
  const report = budgetSurveyPacks(campaign, { ...input, windowSeconds: 14000, visits: 1 })
  // Land at 276 s. Two queued charges finish at 4776 and 8376 s.
  expect(report.alternatives[5]).toMatchObject({ packs: 6, visit: { supervisionSeconds: 8100, supervisionCents: 5400 } })
  expect(report.selected).toMatchObject({ packs: 6, totalCents: 50489 })
  const higher = { ...input.visit, supervisorCentsPerHour: 6000 }
  expect(budgetSurveyPacks(campaign, { ...input, windowSeconds: 14000, visits: 1, visit: higher }).selected?.packs).toBe(8)
})

test('a rejected lane identifies each binding limit including launch, recovery and reserve', async () => {
  const base = await Bun.file('examples/survey-74wh.json').json()
  const disk = await Bun.file('examples/survey-series.json').json()
  const strip = (x: number) => ({ ...base, crosshatch: false, boundary: [[-x, -1], [x, -1], [x, 1], [-x, 1]] })
  // 180 m of imaging and the return to centre fit the pack but exceed the raw image budget.
  expect(() => createSurveyCampaign(strip(90))).toThrow(/lane-1.*raw images .* > 54$/)
  expect(createSurveyCampaign(strip(90), disk).flights).toHaveLength(1)
  // 240 m of imaging alone fits, but reaching both ends and returning exceeds usable energy.
  expect(() => createSurveyCampaign(strip(120), disk)).toThrow(/lane-1.*energy .* > 51.80 Wh$/)
  expect(() => createSurveyCampaign(strip(120))).toThrow(/lane-1.*energy .* > 51.80 Wh, raw images .* > 54$/)
  expect(() => createSurveyCampaign(strip(5), { ...disk, perSeriesMiB: 9 })).toThrow(/lane-1.*series images 5 > 2$/)
  expect(createSurveyCampaign(strip(5), { ...disk, perSeriesMiB: 21 }).estimatedPhotos).toBe(5)
})

test('moving home preserves every return and battery swap across the full ten hectares', () => {
  const { grids, limits, physicalFlightEnabled } = compareFarmSites()
  expect(physicalFlightEnabled).toBe(false)
  expect(limits.reachCeilingM).toBeLessThan(limits.fieldRadiusM)
  expect(limits.twoPacksM2).toBeCloseTo(99887.72, 2)
  expect(grids).toHaveLength(16)
  for (const row of grids) {
    expect(row.blockNorthM * row.blockEastM * row.sites).toBe(100000)
    expect(row.withinTwoHours).toBe(0)
    if (row.sites <= 4) expect(row.fastest).toBeNull()
    if (row.fastest) {
      expect(row.fastest.simulatorBlockers).toContain('camera')
      expect(row.fastest.swapsSeconds).toBe((row.fastest.packs - 1) * 180)
    }
  }
  const times = grids.flatMap(row => row.fastest ? [row.fastest.surveySeconds] : [])
  expect(Math.min(...times)).toBe(29164)
  expect(grids.find(row => row.sites === 16 && row.altitudeAglM === 60)?.fastest)
    .toMatchObject({ headingDeg: -90, photos: 480, packs: 32, airborneSeconds: 23584, swapsSeconds: 5580 })
}, 120000)

test('nominal optics cannot authorize the 10 ha forecast or erase simulator blockers on the small plot', () => {
  const report = compareFarmOptics()
  expect(report.physicalFlightEnabled).toBe(false)
  const fields = report.scenarios.filter(row => row.north === 400)
  expect(fields).toHaveLength(15)
  for (const field of fields) {
    expect(new Set(field.results.map(row => row.headingDeg)).size).toBe(24)
    expect(field.counts.planned).toBe(0)
  }
  const plot = report.scenarios.filter(row => row.north === 50)
  expect(plot.map(row => row.counts.images)).toEqual([24, 24, 0, 0, 24])
  const north = plot.map(row => row.results.find(option => option.headingDeg === 0))
  expect(north[2]).toMatchObject({ eligible: true, photos: 114, flights: 3 })
  expect(north[3]).toMatchObject({ eligible: true, photos: 114, flights: 1, simulatorBlockersByFlight: [expect.arrayContaining(['camera'])] })
}, 30000)

test('inventory limits exclude cheaper schedules but keep the time and pack requirements distinct', async () => {
  const campaign = createSurveyCampaign(await Bun.file('examples/survey-74wh.json').json())
  const base = await Bun.file('examples/limited-visit/survey-packs.json').json()
  const input = { ...base, windowSeconds: 14000, visits: 1, visit: { ...base.visit, supervisorCentsPerHour: 6000 } }
  const report = (chargedPackLimit: number) => budgetSurveyPacks(campaign, { ...input, chargedPackLimit })
  expect(report(8).selected?.packs).toBe(8)
  const limited = report(6)
  expect(limited.selected).toMatchObject({ packs: 6, recharges: 2, withinInventory: true, meetsWindow: true })
  expect(limited.alternatives[7]).toMatchObject({ packs: 8, withinInventory: false, meetsWindow: true })
  expect(limited.selected!.totalCents).toBeGreaterThan(limited.alternatives[7]!.totalCents)
  expect(report(5)).toMatchObject({ selected: null, minimumPacksInWindow: 6 })
  expect(report(0).selected).toBeNull()
  expect(budgetSurveyPacks(campaign, { ...input, supervisedRecharge: null })).toMatchObject({ selected: null, minimumPacksInWindow: 8 })
  expect(budgetSurveyPacks(campaign, { ...input, windowSeconds: 1 })).toMatchObject({ selected: null, minimumPacksInWindow: null })
  for (const chargedPackLimit of [undefined, null, -1, 1.5, '1', Number.MAX_SAFE_INTEGER + 1])
    expect(() => budgetSurveyPacks(campaign, { ...input, chargedPackLimit })).toThrow()
  expect(() => budgetSurveyPacks(campaign, { ...input, profile: 'survey-packs-v2' })).toThrow()
})
