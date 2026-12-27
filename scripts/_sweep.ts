import { cargoCarrierFailureKinds as kinds, createCargoFleetSession, simulateCargoFleet, simulateCargoFleetFaults } from '../resources/functions/drone/cargo/fleet'
import { inspectCargoFleet, reconcileCargoCustody } from '../resources/functions/drone/cargo/reconcile'
const n = simulateCargoFleet(), rel = n.transfer.sourceRelease!.atMs, take = n.transfer.intake!.atMs, del = n.transfer.finalRelease!.atMs, q = (x: number) => Math.round(x / 4) * 4
const places: Record<string, string> = { 'source-body': 'source', 'station-actor': 'station', 'receiver-body': 'receiver', 'final-parcel-actor': 'recipient', 'loose-parcel': 'ground' }
type Run = ReturnType<typeof simulateCargoFleet>
function wrongs(run: Run, failed: string[]) {
  const wrong: string[] = [], own = run.ownership.owner
  if (!(run.ownership.maximumMassErrorKg < 1e-12)) wrong.push('mass')
  const reached = ['source-body', 'station-actor', 'receiver-body', 'final-parcel-actor'].indexOf(own)
  ;[run.source.delivery.outcome, run.receiver.intake.custody.outcome, run.receiver.delivery.outcome].forEach((o, k) => { if (o === 'received' && reached <= k) wrong.push(`claim${k}`) })
  const f = reconcileCargoCustody(run, inspectCargoFleet(run))
  if (f.outcome === 'located' ? f.place !== places[own] || f.agreesWithRecord === false : f.reason !== 'place-not-inspected' || !failed.includes(f.place!)) wrong.push(`inspect:${JSON.stringify(f)}`)
  for (const k of ['source', 'receiver'] as const) if (!failed.includes(k) && (run[k].runtime.finalTruthPositionM[2] <= -0.15 || run[k].runtime.board.actuators.some((x: number) => x !== 0))) wrong.push(`${k}-not-down`)
  const d = run.separation.nearestFlying.distanceM
  if (d !== null && d < 2.5) wrong.push(`near ${d.toFixed(2)}`)
  return wrong
}
const cases: { label: string, run: () => string[] }[] = []
const fault = (failures: any[]) => cases.push({ label: JSON.stringify(failures), run: () => {
  const run = simulateCargoFleetFaults({ failures, receipt: null }), wrong = wrongs(run, failures.map(f => f.carrier))
  for (const f of failures.filter(f => f.kind === 'rc-override')) {
    const ev = run[f.carrier as 'source'].runtime.authority.events, i = ev.findIndex(e => e.to === 'manual')
    if (i >= 0 && ev.slice(i).some(e => e.to === 'autonomous' || e.to === 'armed-idle')) wrong.push(`${f.carrier}-retaken`)
  }
  return wrong
} })
for (const carrier of ['source', 'receiver']) for (let t = 0; t <= 44000; t += 1000) fault([{ carrier, kind: 'rc-override', atMs: t }])
for (const [carrier, at] of [['source', rel], ['receiver', take], ['receiver', del]] as const) for (let d = -40; d <= 600; d += 20) fault([{ carrier, kind: 'rc-override', atMs: q(at + d) }])
for (const k of kinds) for (const s of [4000, rel + 100, take + 1000]) for (const r of [4000, take + 12, take + 6000]) { fault([{ carrier: 'source', kind: 'rc-override', atMs: q(s) }, { carrier: 'receiver', kind: k, atMs: q(r) }]); if (k !== 'rc-override') fault([{ carrier: 'source', kind: k, atMs: q(s) }, { carrier: 'receiver', kind: 'rc-override', atMs: q(r) }]) }
const said: Record<string, number> = {}
for (let t = q(rel - 1000); t <= del + 3000; t += t < take + 500 ? 200 : 2000) for (const wait of [null, 100, 1000, 5000, 20000, 50000]) cases.push({ label: `cancel ${t} resume ${wait}`, run: () => {
  const world = createCargoFleetSession(), log: string[] = []
  try {
    let sequence = 0
    const decide = (action: 'cancel' | 'resume') => {
      const state = world.snapshot()
      if (!state.stationSourceEventId || !state.receiver) { log.push(`${action}:no-parcel`); return }
      const r = world.decide({ version: 1, evidence: 'modeled-cargo-transport-decision-v1', contextId: state.operator.contextId, bootId: 102n, sessionId: 202n, reference: state.receiver.reference, sourceEventId: state.stationSourceEventId, sequence: ++sequence, issuedAtMs: state.atMs!, action })
      log.push(`${action}:${r.outcome}:${r.reason}`)
    }
    for (let nowMs = 0; ; nowMs += 4) {
      if (world.step(nowMs).terminal) break
      if (nowMs === t) decide('cancel')
      if (wait !== null && nowMs === t + wait) decide('resume')
    }
    const run = world.result(), wrong = wrongs(run, []), key = `${log.join(' ') || 'none'} => ${run.status} ${run.ownership.owner}`
    said[key] = (said[key] ?? 0) + 1
    const cancelled = log[0]?.startsWith('cancel:accepted'), resumed = log[1]?.startsWith('resume:accepted')
    if (!cancelled && run.status !== 'completed') wrong.push('refused cancel changed the outcome')
    if (cancelled && !resumed && run.ownership.owner !== 'station-actor') wrong.push('parcel moved after a cancel')
    return wrong.map(w => `${w} [${key}]`)
  }
  finally { world.close() }
} })
const [shard, of] = process.argv.slice(2).map(Number) as [number, number]
let ran = 0, bad = 0
for (const [i, c] of cases.entries()) {
  if (i % of !== shard) continue
  ran++
  let wrong: string[]
  try { wrong = c.run() }
  catch (e) { wrong = [`threw ${e}`] }
  if (wrong.length) { bad++; console.log('BAD', c.label, wrong.join('; ')) }
}
for (const [k, v] of Object.entries(said).sort()) console.log('SAID', v, k)
console.log(`SHARD ${shard}/${of}: ${ran} of ${cases.length} cases, ${bad} bad`)
if (bad) process.exitCode = 1
