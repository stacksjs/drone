import { describe, expect, test } from 'bun:test'
import type { AntiPoachingAuthorization, WildlifeDisturbancePolicy } from '../../resources/functions/drone/environment/wildlife'
import { admitPersonObservation, createWildlifeGuard, validateWildlifePolicy } from '../../resources/functions/drone/environment/wildlife'

// Declared test values only; a site takes its distances from its permit and species guidance.
const policy: WildlifeDisturbancePolicy = {
  revision: 1,
  clockUncertaintyMs: 0,
  species: {
    'nesting-bird': { horizontalM: 50, aboveM: 60, approachBandM: 20, maxApproachMps: 1, descentOverAnimal: 'forbidden', movementMps: 0 },
    'grazing-herd': { horizontalM: 30, aboveM: 40, approachBandM: 10, maxApproachMps: 2, descentOverAnimal: 'allowed', movementMps: 0.5 },
  },
}
const nest = { id: 'nest-one', speciesId: 'nesting-bird', positionM: [0, 0, 0] as [number, number, number], capturedAtMs: 1000, uncertaintyM: 5, source: 'operator' as const, reporterId: 'ranger-one' }

describe('wildlife disturbance constraints', () => {
  test('policy and sighting inputs are validated, and a sighting constrains at once', () => {
    expect(() => validateWildlifePolicy({ ...policy, species: {} })).toThrow('Invalid wildlife policy species')
    expect(() => validateWildlifePolicy({ ...policy, species: { 'Bad Id': policy.species['nesting-bird']! } })).toThrow('Invalid wildlife policy')
    const guard = createWildlifeGuard(policy)
    expect(() => guard.observe({ ...nest, speciesId: 'unknown' })).toThrow('Invalid wildlife sighting')
    expect(guard.check(1000, [0, 100, -30], [0, 0, 0]).state).toBe('clear')
    guard.observe(nest)
    // 54 m out is inside 50 m plus 5 m uncertainty, below 60 m above the nest.
    const inside = guard.check(1000, [0, 54, -30], [0, 0, 0])
    expect(inside.state).toBe('withdraw')
    expect(inside.reasons).toEqual(['wildlife-exclusion:nest-one'])
    expect(inside.withdrawNorthEast).toEqual([0, 1])
    expect(inside.nearest).toEqual({ sightingId: 'nest-one', marginM: -1 })
    // Directly above but higher than the declared height is outside the exclusion and the band.
    expect(guard.check(1000, [0, 0, -81], [0, 0, 0]).state).toBe('clear')
    // A refresh must be newer and keep its species and source.
    expect(() => guard.observe({ ...nest, capturedAtMs: 900 })).toThrow('newer')
    expect(() => guard.observe({ ...nest, capturedAtMs: 2000, source: 'detector' })).toThrow('newer')
  })

  test('the approach band limits closing speed and descent, and exclusions grow with sighting age', () => {
    const guard = createWildlifeGuard(policy)
    guard.observe(nest)
    // 60 m out is in the 20 m band beyond the 55 m exclusion.
    expect(guard.check(1000, [0, 60, -30], [0, 0, 0])).toMatchObject({ state: 'restricted', reasons: [], maxApproachMps: 1 })
    expect(guard.check(1000, [0, 60, -30], [0, -2, 0]).reasons).toEqual(['wildlife-approach-speed:nest-one'])
    expect(guard.check(1000, [0, 60, -30], [0, 0, 0.5]).reasons).toEqual(['wildlife-descent:nest-one'])
    expect(guard.check(1000, [0, 60, -30], [0, 2, 0]).reasons).toEqual([])
    guard.observe({ id: 'herd-one', speciesId: 'grazing-herd', positionM: [200, 0, 0], capturedAtMs: 1000, uncertaintyM: 2, source: 'operator', reporterId: 'ranger-one' })
    // A herd unseen for 20 s could have moved 10 m: 30 + 2 + 10 = 42 m.
    expect(guard.check(1000, [240, 0, -20], [0, 0, 0]).state).not.toBe('withdraw')
    expect(guard.check(21000, [240, 0, -20], [0, 0, 0]).reasons).toContain('wildlife-exclusion:herd-one')
    // Descending in the herd's band is allowed by its policy.
    expect(guard.check(21000, [250, 0, -20], [0, 0, 0.5]).reasons).toEqual([])
    // A route across the nest's exclusion is refused before flight.
    expect(guard.checkRoute(21000, [[-100, 0, -30], [100, 0, -30]])).toEqual({ clear: false, firstConflict: { index: 0, sightingId: 'nest-one' } })
    expect(guard.checkRoute(21000, [[-100, 100, -30], [100, 100, -30]]).clear).toBe(true)
    // Time never runs backwards in checks.
    expect(guard.check(20000, [0, 500, -30], [0, 0, 0]).reasons).toEqual(['wildlife-check-invalid-input'])
  })

  test('only an identified human, not the reporter, removes a detector sighting', () => {
    const guard = createWildlifeGuard(policy)
    guard.observe({ ...nest, id: 'detected-nest', source: 'detector', reporterId: 'detector-one' })
    expect(guard.pendingReview()).toEqual(['detected-nest'])
    expect(guard.check(1000, [0, 40, -30], [0, 0, 0]).state).toBe('withdraw')
    expect(() => guard.review({ sightingId: 'detected-nest', reviewerId: 'detector-one', reviewedAtMs: 2000, decision: 'rejected', note: 'self review' })).toThrow('differ')
    expect(() => guard.review({ sightingId: 'detected-nest', reviewerId: 'ecologist-one', reviewedAtMs: 500, decision: 'rejected', note: 'too early' })).toThrow('Invalid wildlife review')
    expect(() => guard.review({ sightingId: 'detected-nest', reviewerId: 'ecologist-one', reviewedAtMs: 2000, decision: 'rejected', note: ' ' })).toThrow('Invalid wildlife review')
    guard.review({ sightingId: 'detected-nest', reviewerId: 'ecologist-one', reviewedAtMs: 2000, decision: 'rejected', note: 'Rock outcrop, no nest in the full image' })
    expect(guard.pendingReview()).toEqual([])
    expect(guard.check(2000, [0, 40, -30], [0, 0, 0]).state).toBe('clear')
    // A rejected sighting cannot come back under the same identity.
    expect(() => guard.observe({ ...nest, id: 'detected-nest', capturedAtMs: 3000, source: 'detector', reporterId: 'detector-one' })).toThrow('closed by a human')

    guard.observe({ ...nest, id: 'confirmed-nest', source: 'detector', reporterId: 'detector-one' })
    guard.review({ sightingId: 'confirmed-nest', reviewerId: 'ecologist-one', reviewedAtMs: 2000, decision: 'confirmed', note: 'Occupied nest' })
    expect(() => guard.review({ sightingId: 'confirmed-nest', reviewerId: 'ecologist-two', reviewedAtMs: 2500, decision: 'rejected', note: 'second opinion' })).toThrow('already reviewed')
    expect(guard.check(3000, [0, 40, -30], [0, 0, 0]).state).toBe('withdraw')
    guard.clear('confirmed-nest', 'ranger-one', 4000, 'Birds fledged and left, seen on site')
    expect(guard.check(4000, [0, 40, -30], [0, 0, 0]).state).toBe('clear')
    expect(guard.record()).toMatchObject({ policyRevision: 1, sightings: [], reviews: [{ sightingId: 'detected-nest', decision: 'rejected' }, { sightingId: 'confirmed-nest', decision: 'confirmed' }], cleared: [{ sightingId: 'confirmed-nest', operatorId: 'ranger-one' }] })
  })
})

describe('authorized anti-poaching observation', () => {
  const authorization: AntiPoachingAuthorization = { id: 'patrol-permit-one', authorityId: 'park-authority', operatorId: 'ranger-one', purpose: 'anti-poaching-observation', area: { centerM: [0, 0], radiusM: 2000 }, validFromMs: 0, validUntilMs: 8 * 3600000, retentionDays: 30 }
  const observation = { atMs: 3600000, observerPositionM: [100, 100, -60] as [number, number, number], observedNorthEast: [150, 120] as [number, number], operatorId: 'ranger-one' }

  test('person observations are admitted only under a matching authorization and always await review', () => {
    expect(admitPersonObservation(null, observation)).toEqual({ admitted: false, reason: 'no-authorization' })
    expect(admitPersonObservation({ ...authorization, operatorId: 'park-authority' }, observation)).toEqual({ admitted: false, reason: 'invalid-authorization' })
    expect(admitPersonObservation({ ...authorization, validUntilMs: 48 * 3600000 }, observation)).toEqual({ admitted: false, reason: 'invalid-authorization' })
    expect(admitPersonObservation(authorization, { ...observation, operatorId: 'ranger-two' })).toEqual({ admitted: false, reason: 'operator-not-authorized' })
    expect(admitPersonObservation(authorization, { ...observation, atMs: 9 * 3600000 })).toEqual({ admitted: false, reason: 'outside-authorized-time' })
    expect(admitPersonObservation(authorization, { ...observation, observedNorthEast: [2500, 0] })).toEqual({ admitted: false, reason: 'outside-authorized-area' })
    expect(admitPersonObservation(authorization, observation)).toEqual({ admitted: true, record: { authorizationId: 'patrol-permit-one', atMs: 3600000, observedNorthEast: [150, 120], reviewState: 'pending-human-review', identityInferred: false, retentionDays: 30, automatedAction: 'none' } })
  })
})

describe('wildlife sighting in the sampling mission', () => {
  test('a declared nest ahead of the low dwell aborts collection at the report and validates', async () => {
    const { simulateEnvironment, validateEnvironmentRun } = await import('../../resources/functions/drone/environment/runtime')
    const run = simulateEnvironment({ profile: 'wildlife-sighting' })
    expect(run.summary).toMatchObject({ status: 'aborted', reason: 'wildlife-exclusion', qualified: true, faultDemonstrated: true, boardCommandNeutral: true, nativeMissionReason: 'operator-abort', reviewStatus: 'required' })
    expect(run.fault).toMatchObject({ kind: 'wildlife-sighting', scheduledDecisionAtMs: 8000, observedAtMs: 8000, priorMissionTaskId: 'low-point' })
    expect(run.observations.every(o => o.receivedAtMs < 8000)).toBe(true)
    expect(run.observations.length).toBeGreaterThan(0)
    // The declared sighting travels with the run; other profiles carry no wildlife key.
    expect((run.policy as unknown as { wildlife: { sightings: { id: string }[] } }).wildlife.sightings.map(s => s.id)).toEqual(['fixture-nest-one'])
    const nominal = simulateEnvironment({ profile: 'nominal' })
    expect('wildlife' in nominal.policy).toBe(false)
    const strip = structuredClone(run) as unknown as { policy: Record<string, unknown> }
    delete strip.policy.wildlife
    expect(() => validateEnvironmentRun(strip)).toThrow('environment-unavailable')
    const moved = structuredClone(run) as unknown as { policy: { wildlife: { sightings: { positionM: number[] }[] } } }
    moved.policy.wildlife.sightings[0]!.positionM = [9, 9, 0]
    expect(() => validateEnvironmentRun(moved)).toThrow('environment-unavailable')
    const added = structuredClone(nominal) as unknown as { policy: Record<string, unknown> }
    added.policy.wildlife = (run.policy as unknown as Record<string, unknown>).wildlife
    expect(() => validateEnvironmentRun(added)).toThrow('environment-unavailable')
  })

  test('the aborted wildlife run exports a complete private dataset', async () => {
    const { writeEnvironmentDataset } = await import('../../resources/functions/drone/environment/export')
    const { mkdtemp, readdir, rm } = await import('node:fs/promises')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const root = await mkdtemp(join(tmpdir(), 'environment-wildlife-'))
    try {
      const receipt = await writeEnvironmentDataset(join(root, 'run'), { profile: 'wildlife-sighting' })
      expect(receipt.summary).toMatchObject({ profile: 'wildlife-sighting', qualified: true, reason: 'wildlife-exclusion', dataset: { files: 5 } })
      expect((await readdir(join(root, 'run'))).sort()).toEqual(['diagnostics.ndjson', 'manifest.json', 'mission.json', 'observations.ndjson', 'packets.ndjson'])
    }
    finally { await rm(root, { recursive: true, force: true }) }
  })
})
