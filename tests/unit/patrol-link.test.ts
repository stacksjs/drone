import { expect, test } from 'bun:test'
import { simulatePatrol } from '../../resources/functions/drone/navigation/patrol'
import { createPatrolRecording, replayPatrolRecording } from '../../resources/functions/drone/navigation/recording'
import { createNavigationOccurrenceSession } from '../../resources/functions/drone/navigation/runtime'

const anchor = 1767225600000
const decisions = [
  { kind: 'flight', id: 'first', atMs: 2000, dueUtcMs: anchor, decision: 'approve' },
  { kind: 'flight', id: 'second', atMs: 60000, dueUtcMs: anchor + 60000, decision: 'approve' },
]
const patrol = (profile: string) => simulatePatrol({ profile, unsignedLocalReview: true, enableCharge: false, decisions })
function flying(link: 'link-loss' | 'link-gap', untilMs: number) {
  const session = createNavigationOccurrenceSession({ contact: 'nominal', link })
  session.advanceTo(2000)
  session.requestOccurrence({ id: 'first', issuedAtMs: 2000, decision: 'approve' })
  return { session, state: session.advanceTo(untilMs) }
}

test('a silent link ends the flight and the next approved launch is refused without a retry', () => {
  for (const profile of ['link-loss', 'link-gap']) {
    const result = patrol(profile)
    expect(result.status).toBe('failed')
    expect(result.flights[0]).toMatchObject({ state: 'blocked', reason: 'authority-revoked', contactVerifiedAtMs: null })
    expect(result.decisions[1]).toMatchObject({ requestOutcome: 'refused', reason: 'recovery-required', fulfilled: false })
    expect(result.counts).toMatchObject({ flightRequests: 2, armsAccepted: 1, engagesAccepted: 1 })
  }
}, 30_000)

test('the link is judged by its last heartbeat, and a restored link does not resume the flight', () => {
  // The last heartbeat is at 14.980 s and may be 150 ms old.
  const { session, state } = flying('link-gap', 15_120)
  expect(state.authority.state).toBe('autonomous')
  expect(state.board.motorsN.every(n => n > 0)).toBe(true)
  const lost = session.advanceTo(15_140)
  expect(lost.authority).toMatchObject({ state: 'failsafe', reason: 'link-loss' })
  expect(lost.board.motorsN).toEqual([0, 0, 0, 0])
  for (const at of [15_600, 20_000, 59_000]) {
    const later = session.advanceTo(at)
    expect(later.authority).toMatchObject({ state: 'failsafe', reason: 'link-loss' })
    expect(later.board.motorsN).toEqual([0, 0, 0, 0])
  }
  expect(session.requestOccurrence({ id: 'again', issuedAtMs: 59_000, decision: 'approve' })).toEqual({ state: 'refused', reason: 'recovery-required' })
  expect(session.snapshot().counts.armAccepted).toBe(1)
}, 30_000)

test('a link lost while parked keeps the first patrol and stops the second before it arms', () => {
  const result = patrol('link-loss-parked')
  expect(result.decisions[0]).toMatchObject({ fulfilled: true, fulfillmentReason: 'completed-contact-verified' })
  expect(result.flights[1]).toMatchObject({ state: 'refused', reason: 'link-loss', startedAtMs: null })
  expect(result.counts.armsAccepted).toBe(1)
}, 30_000)

test('link cases replay from a recording and an unknown case is refused', () => {
  const input = { profile: 'link-loss', unsignedLocalReview: true, enableCharge: false, decisions }
  expect(replayPatrolRecording(createPatrolRecording(input), { unsignedLocalReview: true, enableCharge: false }).summary.profile).toBe('link-loss')
  expect(() => createNavigationOccurrenceSession({ link: 'unknown' as 'link-loss' })).toThrow('Invalid link profile')
}, 30_000)
