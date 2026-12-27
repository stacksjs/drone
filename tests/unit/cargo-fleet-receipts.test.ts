import { expect, test } from 'bun:test'
import type { CargoReceiptFault } from '../../resources/functions/drone/cargo/fleet'
import { cargoTransfers, simulateCargoFleetReceipt } from '../../resources/functions/drone/cargo/fleet'
import { inspectCargoFleet, reconcileCargoCustody } from '../../resources/functions/drone/cargo/reconcile'

/** Where the parcel is when that transfer's receipt is not accepted. It has already moved by then. */
const endsAt = { station: 'station', intake: 'receiver', delivery: 'recipient' } as const
function outcomes(fault: CargoReceiptFault) {
  const run = simulateCargoFleetReceipt(fault)
  expect(run.ownership.maximumMassErrorKg).toBeLessThan(1e-12)
  return { run, records: { station: run.source.delivery.outcome, intake: run.receiver.intake.custody.outcome, delivery: run.receiver.delivery.outcome }, found: reconcileCargoCustody(run, inspectCargoFleet(run)) }
}

test('a receipt that is late, foreign or replayed never confirms a transfer', () => {
  for (const transfer of cargoTransfers) {
    for (const [kind, delayMs] of [['foreign', 0], ['replayed', 0], ['late', 3000]] as const) {
      const { run, records, found } = outcomes({ transfer, kind, delayMs }), label = `${transfer} ${kind}`
      expect([label, run.status, records[transfer]]).toEqual([label, 'unqualified', 'uncertain'])
      // Nothing after an unconfirmed transfer happens, and everything before it stays confirmed.
      const at = cargoTransfers.indexOf(transfer)
      cargoTransfers.forEach((name, i) => { if (i !== at) expect([label, name, records[name] === 'received']).toEqual([label, name, i < at]) })
      expect(found).toMatchObject({ outcome: 'located', place: endsAt[transfer], agreesWithRecord: null })
      // The carrier that asked lands at its alternate instead of trying again.
      const asked = (transfer === 'station' ? run.source : run.receiver).runtime
      expect([label, asked.status, asked.mission.taskId]).toEqual([label, 'completed', 'alternate-land'])
    }
  }
}, 120000)

test('a receipt that is a little late still completes the handover', () => {
  for (const transfer of cargoTransfers) {
    const { run, found } = outcomes({ transfer, kind: 'late', delayMs: 100 })
    expect([transfer, run.status]).toEqual([transfer, 'completed'])
    expect(found).toMatchObject({ outcome: 'located', place: 'recipient', agreesWithRecord: true })
  }
}, 30000)

test('a receipt fault must name one transfer and one kind, with a delay only when late', () => {
  const fault = { transfer: 'intake', kind: 'late', delayMs: 100 }
  for (const input of [null, {}, { ...fault, transfer: 'other' }, { ...fault, kind: 'lost' }, { ...fault, delayMs: 0 }, { ...fault, delayMs: 60001 }, { ...fault, kind: 'foreign' }, { ...fault, extra: 1 }, { transfer: 'intake', kind: 'late', get delayMs() { return 100 } }])
    expect(() => simulateCargoFleetReceipt(input)).toThrow('cargo-fleet-receipt')
})
