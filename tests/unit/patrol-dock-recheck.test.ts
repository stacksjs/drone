import { expect, test } from 'bun:test'
import { simulatePatrol } from '../../resources/functions/drone/navigation/patrol'
import { createPatrolRecording, replayPatrolRecording } from '../../resources/functions/drone/navigation/recording'
import { createNavigationOccurrenceSession } from '../../resources/functions/drone/navigation/runtime'

const anchor = 1767225600000
const first = { kind: 'flight', id: 'first', atMs: 2000, dueUtcMs: anchor, decision: 'approve' }
const second = { kind: 'flight', id: 'second', atMs: 60000, dueUtcMs: anchor + 60000, decision: 'approve' }
const recheck = (atMs = 52000, decision = 'approve', id = 'recheck') => ({ kind: 'dock-recheck', id, atMs, occurrenceId: 'patrol-slot-zero', decision })
const input = (profile: string, decisions: object[]) => ({ profile, unsignedLocalReview: true, enableCharge: false, decisions })

test('a late contact stays failed until an operator rechecks it, and the next flight still needs its own approval', () => {
  const without = simulatePatrol(input('dock-settles', [first, second]))
  expect(without.decisions[1]).toMatchObject({ requestOutcome: 'refused', reason: 'contact-recovery-required' })
  expect('dockRechecks' in without).toBe(false)

  const only = simulatePatrol(input('dock-settles', [first, recheck()]))
  expect(only.counts).toMatchObject({ flightRequests: 1, armsAccepted: 1 })
  expect(only.status).toBe('completed')

  const both = simulatePatrol(input('dock-settles', [first, recheck(), second]))
  expect(both.status).toBe('completed')
  expect(both.decisions.map(decision => decision.fulfillmentReason)).toEqual(['completed-contact-rechecked', 'contact-verified', 'completed-contact-verified'])
  // The first result is kept beside the later one.
  expect(both.flights[0]!.contactVerifiedAtMs).toBeNull()
  expect(both.dockRechecks).toEqual([{ id: 'recheck', occurrenceId: 'patrol-slot-zero', requestedAtMs: 52000, state: 'verified', reason: 'contact-verified', verifiedAtMs: 52560 }])
}, 40_000)

test('a recheck of a dock that is still open fails once and cannot be repeated', () => {
  const result = simulatePatrol(input('dock-missing', [first, recheck(51000), recheck(58000, 'approve', 'again'), second]))
  expect(result.dockRechecks!.map(item => [item.state, item.reason])).toEqual([['recovery-required', 'contact-timeout'], ['refused', 'recheck-consumed']])
  expect(result.decisions[3]).toMatchObject({ requestOutcome: 'refused', reason: 'contact-recovery-required' })
  expect(result.counts.armsAccepted).toBe(1)
  expect(result.status).toBe('failed')
}, 30_000)

test('a wrong pad, a healthy dock, an early request and a denial never open a new window', () => {
  for (const [profile, atMs, decision, reason] of [
    ['dock-wrong-pad', 52000, 'approve', 'recheck-not-allowed'],
    ['nominal', 52000, 'approve', 'recheck-not-needed'],
    ['dock-settles', 20000, 'approve', 'recheck-not-needed'],
    ['dock-settles', 52000, 'deny', 'operator-denied'],
  ] as const) {
    const result = simulatePatrol(input(profile, [first, recheck(atMs, decision)]))
    expect(result.dockRechecks).toMatchObject([{ state: 'refused', reason, verifiedAtMs: null }])
    expect(result.counts.armsAccepted).toBe(1)
  }
}, 40_000)

test('a recheck needs a live host, a current request and a known dock model', () => {
  const session = createNavigationOccurrenceSession({ contact: 'settles' })
  session.advanceTo(2000)
  session.requestOccurrence({ id: 'one', issuedAtMs: 2000, decision: 'approve' })
  session.advanceTo(52_000)
  const request = { occurrenceId: 'one', decision: 'approve' as const }
  expect(session.requestContactRecheck({ ...request, id: 'old', issuedAtMs: 40_000 }).reason).toBe('approval-expired-or-future')
  expect(session.requestContactRecheck({ ...request, id: 'other', issuedAtMs: 52_000, occurrenceId: 'two' }).reason).toBe('recheck-not-needed')
  session.stopHost()
  expect(session.requestContactRecheck({ ...request, id: 'late', issuedAtMs: 52_000 }).reason).toBe('host-unavailable')
  expect(session.requestContactRecheck({ ...request, id: 'late', issuedAtMs: 52_000 }).reason).toBe('recheck-consumed')
  expect(() => session.requestContactRecheck({ ...request, id: 'Bad', issuedAtMs: 52_000 })).toThrow(TypeError)
  expect(() => createNavigationOccurrenceSession().requestContactRecheck({ ...request, id: 'none', issuedAtMs: 0 })).toThrow(TypeError)
}, 20_000)

test('a rechecked patrol replays from its recording', () => {
  const bundle = createPatrolRecording(input('dock-settles', [first, recheck(), second]))
  expect(replayPatrolRecording(bundle, { unsignedLocalReview: true, enableCharge: false }).verified).toBe(true)
  expect(() => simulatePatrol(input('dock-settles', [{ ...recheck(), occurrenceId: 'other' }]))).toThrow('Invalid patrol input')
}, 40_000)
