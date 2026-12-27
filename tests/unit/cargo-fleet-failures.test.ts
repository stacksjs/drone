import { expect, test } from 'bun:test'
import type { CargoCarrierFailure } from '../../resources/functions/drone/cargo/fleet'
import { cargoCarrierFailureKinds, openCargoFleetWorld, simulateCargoFleet, simulateCargoFleetFailure } from '../../resources/functions/drone/cargo/fleet'
import { inspectCargoFleet, reconcileCargoCustody } from '../../resources/functions/drone/cargo/reconcile'

const nominal = simulateCargoFleet()
const releasedAtMs = nominal.transfer.sourceRelease!.atMs, takenAtMs = nominal.transfer.intake!.atMs, deliveredAtMs = nominal.transfer.finalRelease!.atMs
const places = { 'source-body': 'source', 'station-actor': 'station', 'receiver-body': 'receiver', 'final-parcel-actor': 'recipient', 'loose-parcel': 'ground' } as const

/** What must hold however and whenever one carrier fails. */
function check(failure: CargoCarrierFailure) {
  const run = simulateCargoFleetFailure(failure), label = JSON.stringify(failure)
  const { source, receiver, ownership } = run, records = [source.delivery.outcome, receiver.intake.custody.outcome, receiver.delivery.outcome]
  expect([label, ownership.maximumMassErrorKg < 1e-12]).toEqual([label, true])
  // A failed carrier never counts as a finished handover, and nobody claims a parcel that did not arrive.
  expect([label, run.status, run[failure.carrier].runtime.status === 'completed']).toEqual([label, 'unqualified', false])
  const reached = ['source-body', 'station-actor', 'receiver-body', 'final-parcel-actor'].indexOf(ownership.owner)
  records.forEach((outcome, i) => expect([label, i, outcome === 'received' && reached <= i]).toEqual([label, i, false]))
  // Weighing every place either finds the parcel where it is or says which carrier was still moving.
  const found = reconcileCargoCustody(run, inspectCargoFleet(run))
  if (found.outcome === 'located') expect([label, found.place, found.agreesWithRecord !== false]).toEqual([label, places[ownership.owner], true])
  else expect([label, found.reason, found.place]).toEqual([label, 'place-not-inspected', failure.carrier])
  // The other carrier is down somewhere it chose, not left in the air.
  const other = run[failure.carrier === 'source' ? 'receiver' : 'source'].runtime
  expect([label, other.finalTruthPositionM[2] > -0.15, other.board.actuators.every(n => n === 0)]).toEqual([label, true, true])
  return run
}

test('a source that fails at any stage leaves the parcel in one known place', () => {
  for (const kind of cargoCarrierFailureKinds) {
    for (const atMs of [500, 6000, releasedAtMs - 200, releasedAtMs + 100, 15000]) check({ carrier: 'source', kind, atMs })
  }
}, 180000)

test('a receiver that fails at any stage leaves the parcel in one known place', () => {
  for (const kind of cargoCarrierFailureKinds) {
    for (const atMs of [500, 6000, takenAtMs + 12, takenAtMs + 2000, deliveredAtMs - 1500, deliveredAtMs + 100, deliveredAtMs + 6000]) check({ carrier: 'receiver', kind, atMs })
  }
}, 180000)

test('a receiver whose parcel never comes stops waiting and lands clear of its pad', () => {
  const run = check({ carrier: 'source', kind: 'kill', atMs: 4000 })
  expect(run.transfer.sourceRelease).toBeNull()
  expect(run.receiver.runtime.mission).toMatchObject({ taskId: 'alternate-land', payloadFailure: { reason: 'timeout' } })
  expect(run.receiver.intake.custody).toMatchObject({ outcome: 'rejected', acknowledgedAtMs: null })
  const [north, east] = run.receiver.runtime.finalTruthPositionM
  expect(Math.hypot(north - 5, east - 3)).toBeLessThan(0.35)
  expect(reconcileCargoCustody(run, inspectCargoFleet(run))).toMatchObject({ outcome: 'located', place: 'source', agreesWithRecord: true, next: 'new-mission' })
}, 30000)

test('a transfer cut off before its receipt stays uncertain until someone looks', () => {
  const atStation = check({ carrier: 'source', kind: 'kill', atMs: releasedAtMs + 100 })
  expect(atStation.source.delivery.outcome).toBe('uncertain')
  expect(atStation.ownership.owner).toBe('station-actor')
  const onReceiver = check({ carrier: 'receiver', kind: 'kill', atMs: takenAtMs + 12 })
  expect(onReceiver.receiver.intake.custody.outcome).toBe('uncertain')
  expect(onReceiver.ownership.owner).toBe('receiver-body')
  const atSite = check({ carrier: 'receiver', kind: 'kill', atMs: deliveredAtMs + 100 })
  expect(atSite.receiver.delivery.outcome).toBe('uncertain')
  expect(atSite.ownership.owner).toBe('final-parcel-actor')
}, 30000)

test('a carrier that a pilot takes over is never flown by the software again', () => {
  for (const [carrier, atMs] of [['source', 6000], ['receiver', takenAtMs + 6000]] as const) {
    const { authority, board } = check({ carrier, kind: 'rc-override', atMs })[carrier].runtime
    const taken = authority.events.findIndex(event => event.to === 'manual')
    // Authority is checked every 20 ms, so the software lets go at the first check after the pilot takes over.
    expect([carrier, authority.events[taken]?.atMs]).toEqual([carrier, Math.ceil(atMs / 20) * 20])
    expect([carrier, authority.events.slice(taken).some(event => event.to === 'autonomous' || event.to === 'armed-idle')]).toEqual([carrier, false])
    expect([carrier, board.actuators]).toEqual([carrier, [0, 0, 0, 0]])
  }
}, 30000)

test('a failure must name one carrier, one kind and one simulation step, and its world cannot be saved', () => {
  const failure = { carrier: 'source', kind: 'kill', atMs: 4000 }
  for (const input of [null, {}, { ...failure, carrier: 'other' }, { ...failure, kind: 'rain' }, { ...failure, atMs: 4001 }, { ...failure, atMs: -4 }, { ...failure, atMs: Number.NaN }, { ...failure, extra: 1 }, { carrier: 'source', kind: 'kill', get atMs() { return 4000 } }])
    expect(() => simulateCargoFleetFailure(input)).toThrow('cargo-fleet-failure')
  const world = openCargoFleetWorld('nominal', 'context', { failures: [{ carrier: 'source', kind: 'kill', atMs: 4000 }], receipt: null })
  try { world.step(0); expect(() => world.record()).toThrow('cannot be saved') }
  finally { world.close() }
})
