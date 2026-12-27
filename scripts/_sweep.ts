import { cargoCarrierFailureKinds as kinds, simulateCargoFleet, simulateCargoFleetFaults } from '../resources/functions/drone/cargo/fleet'
import { inspectCargoFleet, reconcileCargoCustody } from '../resources/functions/drone/cargo/reconcile'
const n = simulateCargoFleet(), rel = n.transfer.sourceRelease!.atMs, take = n.transfer.intake!.atMs, del = n.transfer.finalRelease!.atMs
const places: Record<string, string> = { 'source-body': 'source', 'station-actor': 'station', 'receiver-body': 'receiver', 'final-parcel-actor': 'recipient', 'loose-parcel': 'ground' }
console.log(JSON.stringify({ rel, take, del, end: n.endedAtMs, near: n.separation.nearestFlying }))
const S = [1000, 6000, rel - 200, rel + 40, rel + 1500, take + 1000, take + 5000], R = [1000, 6000, take - 100, take + 12, take + 1500, del - 1500, del + 100, del + 5000], q = (x: number) => Math.round(x / 4) * 4
const cases: any[] = []
for (const a of kinds) for (const b of kinds) for (const s of S) for (const r of R) cases.push({ failures: [{ carrier: 'source', kind: a, atMs: q(s) }, { carrier: 'receiver', kind: b, atMs: q(r) }], receipt: null })
for (const transfer of ['station', 'intake', 'delivery']) for (const [kind, delayMs] of [['foreign', 0], ['replayed', 0], ['late', 100], ['late', 3000]]) for (const k of kinds) for (const [carrier, times] of [['source', S], ['receiver', R]] as const) for (const t of times) cases.push({ failures: [{ carrier, kind: k, atMs: q(t) }], receipt: { transfer, kind, delayMs } })
const [shard, of] = process.argv.slice(2).map(Number) as [number, number], began = Date.now(), owners: Record<string, number> = {}
let ran = 0, bad = 0, nearest = Infinity
for (const [i, c] of cases.entries()) {
  if (i % of !== shard) continue
  ran++
  const wrong: string[] = []
  try {
    const run = simulateCargoFleetFaults(c), failed = c.failures.map((f: any) => f.carrier), own = run.ownership.owner
    owners[own] = (owners[own] ?? 0) + 1
    if (!(run.ownership.maximumMassErrorKg < 1e-12)) wrong.push('mass')
    if (run.status === 'completed') wrong.push('completed')
    const reached = ['source-body', 'station-actor', 'receiver-body', 'final-parcel-actor'].indexOf(own)
    ;[run.source.delivery.outcome, run.receiver.intake.custody.outcome, run.receiver.delivery.outcome].forEach((o, k) => { if (o === 'received' && reached <= k) wrong.push(`claim${k}`) })
    const f = reconcileCargoCustody(run, inspectCargoFleet(run))
    if (f.outcome === 'located' ? f.place !== places[own] || f.agreesWithRecord === false : f.reason !== 'place-not-inspected' || !failed.includes(f.place)) wrong.push(`inspect:${JSON.stringify(f)}`)
    for (const k of ['source', 'receiver'] as const) if (!failed.includes(k) && (run[k].runtime.finalTruthPositionM[2] <= -0.15 || run[k].runtime.board.actuators.some((x: number) => x !== 0))) wrong.push(`${k}-not-down`)
    const d = run.separation.nearestFlying.distanceM
    if (d !== null) { nearest = Math.min(nearest, d); if (d < 2.5) wrong.push(`near ${d.toFixed(2)}`) }
  }
  catch (e) { wrong.push(`threw ${e}`) }
  if (wrong.length) { bad++; console.log('BAD', JSON.stringify(c), wrong.join('; ')) }
}
console.log(`SHARD ${shard}/${of}: ${ran} of ${cases.length} cases, ${bad} bad, nearest ${nearest}, ${JSON.stringify(owners)}, ${Date.now() - began} ms`)
if (bad) process.exitCode = 1
