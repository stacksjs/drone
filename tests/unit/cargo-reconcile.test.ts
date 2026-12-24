import { expect, test } from 'bun:test'
import { simulateCargoFleet } from '../../resources/functions/drone/cargo/fleet'
import type { CargoInspection, CargoPlace } from '../../resources/functions/drone/cargo/reconcile'
import { inspectCargoFleet, reconcileCargoCustody } from '../../resources/functions/drone/cargo/reconcile'

const lost = simulateCargoFleet({ scenario: 'intake-receipt-loss' })
const change = (inspection: CargoInspection, place: CargoPlace, to: Partial<CargoInspection['readings'][number]>): CargoInspection => ({ ...inspection, readings: inspection.readings.map(r => r.place === place ? { ...r, ...to } : r) })

test('an inspection settles a lost receipt without rewriting what the vehicles recorded', () => {
  const before = JSON.stringify(lost.receiver.intake.custody)
  const settled = reconcileCargoCustody(lost, inspectCargoFleet(lost))
  expect(settled).toMatchObject({ outcome: 'located', place: 'receiver', agreesWithRecord: null, next: 'new-mission', recorded: { sourceDelivery: 'received', intake: 'uncertain', finalDelivery: 'not-released' } })
  expect(JSON.stringify(lost.receiver.intake.custody)).toBe(before)
})

test('each ending is found where the physical parcel is, and a wrong record is reported', () => {
  for (const [scenario, place, agreesWithRecord, next] of [
    ['nominal', 'recipient', true, 'none'], ['receiver-host-loss-before-intake', 'station', null, 'new-mission'],
    ['receiver-kill-after-intake', 'receiver', null, 'new-mission'], ['receiver-joint-shift-before-intake', 'ground', false, 'new-mission'],
  ] as const) {
    const run = simulateCargoFleet({ scenario })
    expect(reconcileCargoCustody(run, inspectCargoFleet(run))).toMatchObject({ outcome: 'located', place, agreesWithRecord, next })
  }
  const moving = simulateCargoFleet({ scenario: 'receiver-containment-breach-after-intake-receipt' })
  expect(reconcileCargoCustody(moving, inspectCargoFleet(moving))).toMatchObject({ outcome: 'unresolved', reason: 'place-not-inspected', place: 'receiver' })
})

test('incomplete or contradictory readings never name a place', () => {
  const inspection = inspectCargoFleet(lost), tag = 'parcel-a'
  for (const [readings, reason, place] of [
    [change(inspection, 'station', { weightKg: null }), 'place-not-inspected', 'station'],
    [change(inspection, 'receiver', { tag: null }), 'tag-weight-conflict', 'receiver'],
    [change(inspection, 'receiver', { weightKg: 1.5 }), 'tag-weight-conflict', 'receiver'],
    [change(inspection, 'receiver', { tag: 'parcel-b' }), 'tag-weight-conflict', 'receiver'],
    [change(inspection, 'ground', { weightKg: 0.02 }), 'tag-weight-conflict', 'ground'],
    [change(inspection, 'receiver', { weightKg: 1.5, tag: null }), 'not-found', null],
    [change(inspection, 'station', { weightKg: 0.1, tag }), 'found-twice', null],
  ] as const) expect(reconcileCargoCustody(lost, readings)).toMatchObject({ outcome: 'unresolved', reason, place })
})

test('an inspection from another transfer, from before the end or with odd fields is refused', () => {
  const inspection = inspectCargoFleet(lost)
  expect(() => reconcileCargoCustody(lost, { ...inspection, sourceEventId: 'other' })).toThrow('cargo-inspection-scope')
  expect(() => reconcileCargoCustody(lost, { ...inspection, inspectedAtMs: inspection.inspectedAtMs - 4 })).toThrow('cargo-inspection-scope')
  for (const input of [null, { ...inspection, extra: 1 }, { ...inspection, scaleErrorKg: 0.05 }, { ...inspection, readings: inspection.readings.slice(1) }, { ...inspection, readings: inspection.readings.toReversed() }, change(inspection, 'ground', { weightKg: Number.NaN })])
    expect(() => reconcileCargoCustody(lost, input)).toThrow('cargo-inspection-declaration')
})

test('a receiver on noisy, biased sensors waits out the handover and still delivers', () => {
  const run = simulateCargoFleet({ scenario: 'receiver-navigation-degraded' })
  expect([run.status, run.receiver.intake.custody.outcome, run.receiver.delivery.outcome]).toEqual(['completed', 'received', 'received'])
  const [north, east] = run.receiver.runtime.finalTruthPositionM
  expect(Math.hypot(north - 3, east - 2)).toBeLessThan(0.35)
  // The estimate it flew on was really disturbed.
  const errors = run.receiver.runtime.path.flatMap(p => p.positionM ? [Math.hypot(p.positionM[0] - p.truthPositionM[0], p.positionM[1] - p.truthPositionM[1])] : [])
  expect(Math.max(...errors)).toBeGreaterThan(0.03)
})
