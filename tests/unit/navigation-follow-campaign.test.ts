import { describe, expect, test } from 'bun:test'
import { createSelectedTargetGuard, followCampaignModel, runFollowCampaign } from '../../resources/functions/drone/navigation/follow-campaign'
import { createNavigationSensorFeed } from '../../resources/functions/drone/navigation/sensors'
import { detectNavigationMap } from '../../resources/functions/drone/navigation/perception'
import { createRigidBody } from '../../resources/functions/drone/controls/physics'

describe('selected-person follow campaigns', () => {
  test('the target guard withholds a missing, jumping or ambiguous track and latches a jump or ambiguity until reselection', () => {
    const guard = createSelectedTargetGuard()
    expect(guard.admit([{ id: 'a', positionM: [0, 0, 0], capturedAtMs: 0 }]).reason).toBe('no-selection')
    guard.select('a')
    expect(guard.admit([{ id: 'a', positionM: [0, 0, 0], capturedAtMs: 0 }]).reason).toBe('admitted')
    expect(guard.admit([{ id: 'b', positionM: [0, 0, 0], capturedAtMs: 100 }]).reason).toBe('selected-track-missing')
    // 2 m in 100 ms is beyond the walking bound plus noise. A plausible report afterwards does not clear it.
    expect(guard.admit([{ id: 'a', positionM: [2, 0, 0], capturedAtMs: 100 }]).reason).toBe('selected-track-jump')
    expect(guard.admit([{ id: 'a', positionM: [0.1, 0, 0], capturedAtMs: 200 }]).reason).toBe('selected-track-jump')
    guard.select('a')
    expect(guard.admit([{ id: 'a', positionM: [0.1, 0, 0], capturedAtMs: 200 }]).reason).toBe('admitted')
    expect(guard.admit([{ id: 'a', positionM: [0.1, 0, 0], capturedAtMs: 300 }, { id: 'b', positionM: [0.6, 0.3, 0], capturedAtMs: 300 }]).reason).toBe('selected-track-ambiguous')
    // Separation alone never clears ambiguity.
    expect(guard.admit([{ id: 'a', positionM: [0.1, 0, 0], capturedAtMs: 400 }]).reason).toBe('selected-track-ambiguous')
    guard.select('a')
    expect(guard.admit([{ id: 'a', positionM: [0.1, 0, 0], capturedAtMs: 500 }]).track?.id).toBe('a')
    expect(() => runFollowCampaign({ seconds: 10 })).toThrow('Invalid follow campaign')
  })

  test('the range feed returns only points within its range at follow altitude', () => {
    const feed = createNavigationSensorFeed(0)
    const truth = { ...createRigidBody({ positionM: [0, 0, -3] }).snapshot() }
    const pose = { reference: 'r', atMs: 0, positionM: [0, 0, -3] as [number, number, number], quaternionWxyz: truth.quaternionWxyz, positionSigmaM: 0.02 }
    // 7.8 m away horizontally is about 8 m in range from 3 m up, so the far arc point is beyond the sensor.
    feed.capture(0, truth, pose, { obstacles: [{ id: 'near', northM: 4, eastM: 0, radiusM: 0.3 }, { id: 'far', northM: 8.1, eastM: 0, radiusM: 0.3 }], groundNorthSlope: 0, landingM: [40, 40, 0] })
    const packet = feed.advanceTo(0)!
    expect(packet.packet.clusters.map(c => c.id)).toEqual(['near'])
    expect(detectNavigationMap(packet.packet, packet.pose).obstacles.map(o => o.id)).toEqual(['near'])
  })

  test('long follow and orbit campaigns track a walking person without blocking', () => {
    const follow = runFollowCampaign({ scenario: 'follow-walk', seconds: 120 })
    expect(follow.physicalFlightEnabled).toBe(false)
    expect(follow.metrics.navigatingS).toBeGreaterThan(113)
    expect(Object.keys(follow.metrics.decisionSeconds)).toEqual(['navigating'])
    expect(follow.metrics.followErrorM!.p95!).toBeLessThan(0.7)
    expect(follow.metrics.minPersonClearanceM).toBeGreaterThan(1.5)
    const orbit = runFollowCampaign({ scenario: 'orbit-walk', seconds: 120 })
    expect(Object.keys(orbit.metrics.decisionSeconds)).toEqual(['navigating'])
    expect(orbit.metrics.followErrorM!.p95!).toBeLessThan(0.3)
    expect(orbit.metrics.minPersonClearanceM).toBeGreaterThan(1.5)
  })

  test('occlusion holds until explicit re-engagement and a crossing never follows the other person', () => {
    const occlusion = runFollowCampaign({ scenario: 'occlusion', seconds: 90 })
    const lost = occlusion.transitions.find(t => t.reason.endsWith('selected-track-missing'))!
    expect(lost.atMs).toBe(followCampaignModel.occlusion.fromMs + 100)
    const resumed = occlusion.transitions.find(t => t.atMs > lost.atMs && t.reason === 'navigating')!
    expect(resumed.atMs).toBe(followCampaignModel.occlusion.toMs + followCampaignModel.reengageAfterMs)
    expect(occlusion.tracker.reengagements).toBe(1)

    const guarded = runFollowCampaign({ scenario: 'crossing', seconds: 120 })
    expect(guarded.tracker.swapped).toBe(true)
    expect(guarded.metrics.wrongPersonS).toBe(0)
    expect(guarded.transitions.map(t => t.reason)).toContain('navigation-intent-or-selected-target:selected-track-ambiguous')
    // The operator reselects the track that is truly person A, now carrying the swapped label.
    expect(guarded.tracker.finalSelection).toBe('person-b')
    expect(guarded.transitions.at(-1)).toEqual({ atMs: followCampaignModel.reselectAtMs, reason: 'navigating' })
    expect(guarded.metrics.followErrorM!.p95!).toBeLessThan(0.7)

    const unguarded = runFollowCampaign({ scenario: 'crossing', seconds: 120, identityGuard: false })
    expect(unguarded.metrics.wrongPersonS).toBeGreaterThan(5)
    expect(unguarded.metrics.followErrorM!.max).toBeGreaterThan(3)
  })
})
