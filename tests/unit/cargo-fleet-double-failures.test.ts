import { expect, test } from 'bun:test'
import type { CargoFleetFaults } from '../../resources/functions/drone/cargo/fleet'
import { cargoCarrierFailureKinds, simulateCargoFleet, simulateCargoFleetFaults } from '../../resources/functions/drone/cargo/fleet'
import { inspectCargoFleet, reconcileCargoCustody } from '../../resources/functions/drone/cargo/reconcile'

const nominal = simulateCargoFleet()
const releasedAtMs = nominal.transfer.sourceRelease!.atMs, takenAtMs = nominal.transfer.intake!.atMs, deliveredAtMs = nominal.transfer.finalRelease!.atMs
const places = { 'source-body': 'source', 'station-actor': 'station', 'receiver-body': 'receiver', 'final-parcel-actor': 'recipient', 'loose-parcel': 'ground' } as const

/** What must hold whichever two things go wrong together. */
function check(faults: CargoFleetFaults) {
  const run = simulateCargoFleetFaults(faults), label = JSON.stringify(faults), failed = new Set(faults.failures.map(failure => failure.carrier))
  const { source, receiver, ownership } = run, records = [source.delivery.outcome, receiver.intake.custody.outcome, receiver.delivery.outcome]
  expect([label, run.status, ownership.maximumMassErrorKg < 1e-12]).toEqual([label, 'unqualified', true])
  const reached = ['source-body', 'station-actor', 'receiver-body', 'final-parcel-actor'].indexOf(ownership.owner)
  records.forEach((outcome, i) => expect([label, i, outcome === 'received' && reached <= i]).toEqual([label, i, false]))
  const found = reconcileCargoCustody(run, inspectCargoFleet(run))
  if (found.outcome === 'located') expect([label, found.place, found.agreesWithRecord !== false]).toEqual([label, places[ownership.owner], true])
  else expect([label, found.reason, failed.has(found.place as 'source' | 'receiver')]).toEqual([label, 'place-not-inspected', true])
  for (const carrier of ['source', 'receiver'] as const) {
    if (failed.has(carrier)) continue
    const { finalTruthPositionM, board } = run[carrier].runtime
    expect([label, carrier, finalTruthPositionM[2] > -0.15, board.actuators.every(n => n === 0)]).toEqual([label, carrier, true, true])
  }
  return run
}

test('two carriers that fail in the same handover never leave a false record', () => {
  for (const sourceKind of cargoCarrierFailureKinds) {
    for (const receiverKind of cargoCarrierFailureKinds) {
      for (const [sourceAtMs, receiverAtMs] of [[4000, 4000], [releasedAtMs + 100, takenAtMs + 12], [takenAtMs + 2000, takenAtMs + 2000]] as const)
        check({ failures: [{ carrier: 'source', kind: sourceKind, atMs: sourceAtMs }, { carrier: 'receiver', kind: receiverKind, atMs: receiverAtMs }], receipt: null })
    }
  }
}, 300000)

test('a carrier that fails after a spoiled receipt keeps that transfer uncertain', () => {
  for (const kind of cargoCarrierFailureKinds) {
    const station = check({ failures: [{ carrier: 'source', kind, atMs: releasedAtMs + 2000 }], receipt: { transfer: 'station', kind: 'foreign', delayMs: 0 } })
    expect([kind, station.source.delivery.outcome, station.ownership.owner]).toEqual([kind, 'uncertain', 'station-actor'])
    const delivery = check({ failures: [{ carrier: 'receiver', kind, atMs: deliveredAtMs + 3000 }], receipt: { transfer: 'delivery', kind: 'replayed', delayMs: 0 } })
    expect([kind, delivery.receiver.delivery.outcome, delivery.ownership.owner]).toEqual([kind, 'uncertain', 'final-parcel-actor'])
  }
}, 180000)

test('a source that fails after it has finished does not undo the handover', () => {
  const run = simulateCargoFleetFaults({ failures: [{ carrier: 'source', kind: 'kill', atMs: 26000 }], receipt: { transfer: 'delivery', kind: 'late', delayMs: 100 } })
  expect([run.status, run.source.runtime.status, run.ownership.owner]).toEqual(['completed', 'completed', 'final-parcel-actor'])
  expect(run.source.runtime.trace.rows.at(-1)!.observation.nowMs).toBeLessThan(26000)
}, 30000)

test('a combination needs something to go wrong, and each thing only once', () => {
  const kill = { carrier: 'source', kind: 'kill', atMs: 4000 }, receipt = { transfer: 'intake', kind: 'foreign', delayMs: 0 }
  for (const input of [null, {}, { failures: [], receipt: null }, { failures: [kill] }, { failures: kill, receipt: null }, { failures: [kill, { ...kill, atMs: 8000 }], receipt: null }, { failures: [kill], receipt: null, extra: 1 }, { failures: [kill], get receipt() { return null } }, { failures: Array.from({ length: 3 }, () => kill), receipt: null }])
    expect(() => simulateCargoFleetFaults(input)).toThrow('cargo-fleet-faults')
  expect(() => simulateCargoFleetFaults({ failures: [{ ...kill, atMs: 1 }], receipt })).toThrow('cargo-fleet-failure')
  expect(() => simulateCargoFleetFaults({ failures: [kill], receipt: { ...receipt, kind: 'lost' } })).toThrow('cargo-fleet-receipt')
})
