import type { simulateCargoFleet } from './fleet'

type FleetRun = ReturnType<typeof simulateCargoFleet>
export const cargoPlaces = ['source', 'station', 'receiver', 'recipient', 'ground'] as const
export type CargoPlace = typeof cargoPlaces[number]
/** One place as a person found it. Carriers are weighed whole. `null` means it could not be weighed or read. */
export interface CargoPlaceReading { place: CargoPlace, weightKg: number | null, tag: string | null }
export interface CargoInspection {
  version: 1
  evidence: 'modeled-cargo-inspection-v1'
  sourceEventId: string
  inspectedAtMs: number
  scaleErrorKg: number
  readings: CargoPlaceReading[]
}
export type CargoReconciliation = {
  evidence: 'modeled-cargo-reconciliation'
  identityAuthenticated: false
  inspectedAtMs: number
  /** What the vehicles reported. An inspection never rewrites it. */
  recorded: { sourceDelivery: string, intake: string, finalDelivery: string }
} & (
  | { outcome: 'located', place: CargoPlace, agreesWithRecord: boolean | null, next: 'none' | 'new-mission' }
  | { outcome: 'unresolved', reason: 'place-not-inspected' | 'tag-weight-conflict' | 'not-found' | 'found-twice', place: CargoPlace | null }
)
// The missions accept a landing at this speed. The modeled ground has no friction to stop what is left.
const landedSpeedMps = 0.15
const scaleStepKg = 0.005
const parcelMassOf = (run: FleetRun) => run.source.initialLoad.properties.pointMassKg
const emptyKg = (run: FleetRun, place: CargoPlace) => place === 'source'
  ? run.source.initialLoad.properties.totalMassKg - parcelMassOf(run)
  : place === 'receiver' ? run.receiver.initialLoad.properties.totalMassKg : 0
const finishedAtMs = (run: FleetRun) => {
  const sourceEnd = run.source.runtime.path.at(-1)?.atMs
  const receiverEnd = run.receiver.runtime.path.at(-1)?.atMs
  if (sourceEnd === undefined || receiverEnd === undefined) throw new RangeError('cargo-reconciliation-empty-path')
  return Math.max(sourceEnd, receiverEnd)
}

/** A modeled walk around the finished world with a 5 g scale and a tag reader. A moving carrier is not weighed. */
export function inspectCargoFleet(run: FleetRun): CargoInspection {
  if (!run.transfer.sourceRelease) throw new TypeError('cargo-inspection-source')
  const carrier = (place: 'source' | 'receiver') => {
    const load = run[place].finalLoad
    if (Math.hypot(...load.centerVelocityMps) > landedSpeedMps) return { place, weightKg: null, tag: null }
    return { place, weightKg: load.properties.totalMassKg, tag: load.properties.phase === 'attached' ? load.properties.id : null }
  }
  const surface = (place: CargoPlace, actor: FleetRun['station']) => ({ place, weightKg: actor?.ownedMassKg ?? 0, tag: actor?.parcel && actor.ownedMassKg > 0 ? actor.parcel.id : null })
  const readings = [carrier('source'), surface('station', run.station), carrier('receiver'), surface('recipient', run.recipient), surface('ground', run.loose)]
  return { version: 1, evidence: 'modeled-cargo-inspection-v1', sourceEventId: run.transfer.sourceRelease.eventId, inspectedAtMs: finishedAtMs(run), scaleErrorKg: scaleStepKg,
    readings: readings.map(r => ({ ...r, weightKg: r.weightKg === null ? null : Math.round(r.weightKg / scaleStepKg) * scaleStepKg })) }
}
function own(input: unknown, fields: readonly string[]) {
  if (!input || typeof input !== 'object' || Object.getPrototypeOf(input) !== Object.prototype || Reflect.ownKeys(input).length !== fields.length) throw new TypeError()
  return Object.fromEntries(fields.map((field) => {
    const d = Object.getOwnPropertyDescriptor(input, field)
    if (!d?.enumerable || !Object.hasOwn(d, 'value')) throw new TypeError()
    return [field, d.value as unknown]
  }))
}
function capture(input: unknown, parcelMassKg: number): CargoInspection {
  try {
    const v = own(input, ['version', 'evidence', 'sourceEventId', 'inspectedAtMs', 'scaleErrorKg', 'readings'])
    if (v.version !== 1 || v.evidence !== 'modeled-cargo-inspection-v1' || typeof v.sourceEventId !== 'string' || !Number.isSafeInteger(v.inspectedAtMs)
      || typeof v.scaleErrorKg !== 'number' || !(v.scaleErrorKg >= 0 && v.scaleErrorKg < parcelMassKg / 2) || !Array.isArray(v.readings) || v.readings.length !== cargoPlaces.length) throw new TypeError()
    const readings = Array.from(v.readings as unknown[], (raw, i) => {
      const r = own(raw, ['place', 'weightKg', 'tag'])
      if (r.place !== cargoPlaces[i] || (r.weightKg !== null && !(typeof r.weightKg === 'number' && r.weightKg >= 0 && r.weightKg <= 10)) || (r.tag !== null && !(typeof r.tag === 'string' && r.tag.length > 0 && r.tag.length <= 40))) throw new TypeError()
      return r as unknown as CargoPlaceReading
    })
    return { ...v, readings } as CargoInspection
  }
  catch { throw new TypeError('cargo-inspection-declaration') }
}

/**
 * Settles where the parcel is after both carriers finished, from weights and tags at every place. It never
 * changes the recorded custody, restarts a carrier or retries a transfer. Anything short of one certain
 * place stays unresolved.
 */
export function reconcileCargoCustody(run: FleetRun, input: unknown): CargoReconciliation {
  const parcelMassKg = parcelMassOf(run)
  if (!Number.isFinite(parcelMassKg) || parcelMassKg <= 0) throw new TypeError('cargo-inspection-mass')
  const inspection = capture(input, parcelMassKg)
  if (inspection.sourceEventId !== run.transfer.sourceRelease?.eventId || inspection.inspectedAtMs < finishedAtMs(run)) throw new TypeError('cargo-inspection-scope')
  const parcelId = run.source.initialLoad.properties.id
  const recorded = { sourceDelivery: run.source.delivery.outcome, intake: run.receiver.intake.custody.outcome, finalDelivery: run.receiver.delivery.outcome }
  const base = { evidence: 'modeled-cargo-reconciliation' as const, identityAuthenticated: false as const, inspectedAtMs: inspection.inspectedAtMs, recorded }
  const unresolved = (reason: Extract<CargoReconciliation, { outcome: 'unresolved' }>['reason'], place: CargoPlace | null) => ({ ...base, outcome: 'unresolved' as const, reason, place })
  const found: CargoPlace[] = []
  for (const { place, weightKg, tag } of inspection.readings) {
    if (weightKg === null) return unresolved('place-not-inspected', place)
    const extraKg = weightKg - emptyKg(run, place), near = (kg: number) => Math.abs(extraKg - kg) <= inspection.scaleErrorKg + 1e-9
    if (tag === parcelId && near(parcelMassKg)) found.push(place)
    else if (tag !== null || !near(0)) return unresolved('tag-weight-conflict', place)
  }
  if (found.length !== 1) return unresolved(found.length ? 'found-twice' : 'not-found', null)
  const place = found[0]!
  // An uncertain or still-in-transit record names no settled place, so an inspection can settle it but not agree with it.
  const uncertain = Object.values(recorded).some(value => value === 'uncertain' || value === 'in-transit')
  const expected: CargoPlace = recorded.finalDelivery === 'received' ? 'recipient' : recorded.intake === 'received' ? 'receiver' : recorded.sourceDelivery === 'received' ? 'station' : 'source'
  return { ...base, outcome: 'located', place, agreesWithRecord: uncertain ? null : place === expected, next: place === 'recipient' ? 'none' : 'new-mission' }
}
