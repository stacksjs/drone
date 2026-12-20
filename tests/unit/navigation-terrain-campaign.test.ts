import { describe, expect, test } from 'bun:test'
import { runTerrainCampaign, terrainCampaignModel } from '../../resources/functions/drone/navigation/terrain-campaign'

describe('terrain-following route campaigns', () => {
  test('a closed-loop route over a ridge and back and a loop over rolling hills keep the clearance', () => {
    expect(() => runTerrainCampaign({ seconds: 10 })).toThrow('Invalid terrain campaign')
    const ridge = runTerrainCampaign({ scenario: 'ridge', seconds: 80 })
    expect(ridge.physicalFlightEnabled).toBe(false)
    expect(ridge.completed).toBe(true)
    expect(ridge.legs.map(l => l.waypoint)).toEqual([[5, 0], [10, 0], [5, 0], [0, 0]])
    expect(ridge.transitions).toEqual([{ atMs: terrainCampaignModel.takeoffMs, reason: 'navigating' }])
    // Truth stays above the planned clearance within tracking error, and climbs before the ridge.
    expect(ridge.metrics.minClearanceM).toBeGreaterThan(terrainCampaignModel.clearanceM - 0.05)
    expect(ridge.metrics.maxClearanceM).toBeGreaterThan(3)
    const rolling = runTerrainCampaign({ scenario: 'rolling', seconds: 70 })
    expect(rolling.completed).toBe(true)
    expect(rolling.metrics.minClearanceM).toBeGreaterThan(terrainCampaignModel.clearanceM - 0.05)
    expect(rolling.metrics.meanClearanceM!).toBeLessThan(2)
  })

  test('unmapped terrain and a ceiling conflict block the next leg and hold clear of the terrain', () => {
    const unmapped = runTerrainCampaign({ scenario: 'unmapped', seconds: 30 })
    expect(unmapped.completed).toBe(false)
    expect(unmapped.legs).toHaveLength(1)
    expect(unmapped.final).toEqual({ state: 'blocked', reason: 'navigation-terrain-unmapped' })
    expect(unmapped.transitions.at(-1)!.atMs - unmapped.legs[0]!.arrivedAtMs).toBeLessThanOrEqual(20)
    expect(Math.hypot(unmapped.finalTruthPositionM[0]! - 5, unmapped.finalTruthPositionM[1]!)).toBeLessThan(0.3)
    expect(unmapped.metrics.minClearanceM).toBeGreaterThan(terrainCampaignModel.clearanceM - 0.05)

    const ceiling = runTerrainCampaign({ scenario: 'ceiling', seconds: 30 })
    expect(ceiling.final).toEqual({ state: 'blocked', reason: 'navigation-terrain-ceiling' })
    expect(ceiling.legs).toHaveLength(1)
    // It never climbs toward the hill it cannot clear inside the fence.
    expect(ceiling.finalTruthPositionM[2]!).toBeGreaterThan(terrainCampaignModel.minDownM)
    expect(ceiling.finalTruthPositionM[0]!).toBeLessThan(5.3)
    expect(ceiling.metrics.minClearanceM).toBeGreaterThan(terrainCampaignModel.clearanceM - 0.05)
  })
})
