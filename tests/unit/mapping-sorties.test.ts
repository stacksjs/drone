import { expect, test } from 'bun:test'
import { command } from '@stacksjs/testing'
import { createSurveyCampaign, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { syntheticFarmPlan } from '../../resources/functions/drone/drivers/arducopter-survey'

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
  expect(campaign.spacingM).toBeCloseTo(0.32, 8)
  expect(() => createSurveyCampaign({ ...c, unknown: true })).toThrow()
  expect(() => createSurveyCampaign({ ...c, minTriggerIntervalMs: 900 })).toThrow('trigger capacity')
  expect(createSurveyCampaign(exampleSurveyConfig()).flights[0]!.ownedSimulator.blockers).toEqual([])
})
