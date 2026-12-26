import type { V3 } from './plan'

/**
 * Wildlife disturbance constraints, reviewed sightings and authorized anti-poaching observation.
 *
 * Distances, speeds and descent rules are site inputs. They must come from the permit, the species
 * guidance that applies at the site, and the responsible ecologist; this module enforces them but
 * does not know what is safe for any animal. Positions are fixed-origin LOCAL_NED, down positive.
 *
 * A sighting constrains flight as soon as it arrives, from either an operator or a detector. Its
 * exclusion grows with age at the species' declared movement speed, because an animal that has not
 * been re-observed could have moved. Nothing expires on its own: a sighting is removed only by an
 * identified human review that rejects it, or an identified operator clearing it. Detections never
 * relax a constraint without that human step.
 */
export interface WildlifeSpeciesPolicy {
  /** Horizontal exclusion radius around the animal. */
  horizontalM: number
  /** Height above the animal below which the horizontal exclusion applies. */
  aboveM: number
  /** Width of the band outside the exclusion where approach speed is limited. */
  approachBandM: number
  /** Largest closing speed toward the animal inside the band. */
  maxApproachMps: number
  /** Whether descending is allowed while horizontally inside exclusion plus band. */
  descentOverAnimal: 'forbidden' | 'allowed'
  /** Declared largest movement speed, used to grow the exclusion of an unrefreshed sighting. */
  movementMps: number
}

export interface WildlifeDisturbancePolicy {
  revision: number
  species: Readonly<Record<string, WildlifeSpeciesPolicy>>
  /** Clock uncertainty added to every sighting's age. */
  clockUncertaintyMs: number
}

export interface WildlifeSighting {
  id: string
  speciesId: string
  positionM: V3
  capturedAtMs: number
  uncertaintyM: number
  source: 'operator' | 'detector'
  reporterId: string
}

export interface WildlifeReview {
  sightingId: string
  reviewerId: string
  reviewedAtMs: number
  decision: 'confirmed' | 'rejected'
  note: string
}

export interface WildlifeDecision {
  state: 'clear' | 'restricted' | 'withdraw'
  reasons: string[]
  /** Sighting with the least margin, and its horizontal margin outside the exclusion. */
  nearest: { sightingId: string, marginM: number } | null
  /** Unit horizontal direction away from the nearest violated exclusion. */
  withdrawNorthEast: [number, number] | null
  /** Largest allowed closing speed toward any sighting, when restricted. */
  maxApproachMps: number | null
}

const identifier = /^[a-z][a-z0-9-]{0,63}$/
const finite = (n: unknown, min: number, max: number): n is number => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
const vector = (v: unknown): v is V3 => Array.isArray(v) && v.length === 3 && v.every(n => finite(n, -1e6, 1e6))

export function validateWildlifePolicy(policy: WildlifeDisturbancePolicy): WildlifeDisturbancePolicy {
  if (!policy || !Number.isSafeInteger(policy.revision) || policy.revision < 1 || !finite(policy.clockUncertaintyMs, 0, 5000) || !policy.species || typeof policy.species !== 'object') throw new TypeError('Invalid wildlife policy')
  const entries = Object.entries(policy.species)
  if (!entries.length || entries.length > 64) throw new TypeError('Invalid wildlife policy species')
  for (const [id, s] of entries) {
    if (!identifier.test(id) || !s || !finite(s.horizontalM, 1, 10000) || !finite(s.aboveM, 0, 10000) || !finite(s.approachBandM, 0, 10000) || !finite(s.maxApproachMps, 0, 30) || !['forbidden', 'allowed'].includes(s.descentOverAnimal) || !finite(s.movementMps, 0, 40)) throw new TypeError(`Invalid wildlife policy for ${id}`)
  }
  return structuredClone(policy)
}

export function createWildlifeGuard(input: WildlifeDisturbancePolicy) {
  const policy = validateWildlifePolicy(input)
  const sightings = new Map<string, WildlifeSighting>()
  const reviews = new Map<string, WildlifeReview>()
  const cleared: { sightingId: string, operatorId: string, atMs: number, reason: string }[] = []
  let lastNowMs = -Infinity

  /** Exclusion radius of a sighting at `nowMs`, grown by age and position uncertainty. */
  function radiusAt(s: WildlifeSighting, nowMs: number) {
    const species = policy.species[s.speciesId]!
    const ageS = Math.max(0, nowMs - s.capturedAtMs + policy.clockUncertaintyMs) / 1000
    return species.horizontalM + s.uncertaintyM + species.movementMps * ageS
  }

  return {
    get policyRevision() { return policy.revision },
    /** Adds or refreshes a sighting. A refresh must be newer and keep species and source. */
    observe(s: WildlifeSighting) {
      if (!s || !identifier.test(s.id) || !Object.hasOwn(policy.species, s.speciesId) || !vector(s.positionM) || !Number.isSafeInteger(s.capturedAtMs) || s.capturedAtMs < 0 || !finite(s.uncertaintyM, 0, 1000) || !['operator', 'detector'].includes(s.source) || !identifier.test(s.reporterId)) throw new TypeError('Invalid wildlife sighting')
      const previous = sightings.get(s.id)
      if (reviews.get(s.id)?.decision === 'rejected' || cleared.some(c => c.sightingId === s.id)) throw new TypeError('Wildlife sighting already closed by a human')
      if (previous && (s.capturedAtMs <= previous.capturedAtMs || previous.speciesId !== s.speciesId || previous.source !== s.source)) throw new TypeError('Wildlife sighting refresh must be newer and keep species and source')
      if (!previous && sightings.size >= 1024) throw new RangeError('Too many active wildlife sightings')
      sightings.set(s.id, structuredClone(s))
    },
    /** Records one immutable human review. A rejection removes the sighting's constraint. */
    review(r: WildlifeReview) {
      const s = r && sightings.get(r.sightingId)
      if (!s || !identifier.test(r.reviewerId) || !Number.isSafeInteger(r.reviewedAtMs) || r.reviewedAtMs < s.capturedAtMs || !['confirmed', 'rejected'].includes(r.decision) || typeof r.note !== 'string' || !r.note.trim() || r.note.length > 2000) throw new TypeError('Invalid wildlife review')
      if (reviews.has(r.sightingId)) throw new TypeError('Wildlife sighting already reviewed')
      if (reviews.size >= 4096) throw new RangeError('Too many wildlife reviews')
      // A reviewer cannot review a sighting they reported.
      if (r.reviewerId === s.reporterId) throw new TypeError('Wildlife reviewer must differ from the reporter')
      reviews.set(r.sightingId, structuredClone(r))
      if (r.decision === 'rejected') sightings.delete(r.sightingId)
    },
    /** An identified operator removes a sighting, for example after seeing the animal leave. */
    clear(sightingId: string, operatorId: string, atMs: number, reason: string) {
      const existing = sightings.get(sightingId)
      if (!existing || !identifier.test(operatorId) || !Number.isSafeInteger(atMs) || atMs < existing.capturedAtMs || typeof reason !== 'string' || !reason.trim() || reason.length > 2000) throw new TypeError('Invalid wildlife clearance')
      if (cleared.length >= 4096) throw new RangeError('Too many cleared wildlife sightings')
      sightings.delete(sightingId)
      cleared.push({ sightingId, operatorId, atMs, reason })
    },
    /** `positionUncertaintyM` inflates every exclusion by the vehicle's own position bound. */
    check(nowMs: number, positionM: V3, velocityMps: V3, positionUncertaintyM = 0): WildlifeDecision {
      if (!Number.isSafeInteger(nowMs) || nowMs < lastNowMs || !vector(positionM) || !vector(velocityMps) || !finite(positionUncertaintyM, 0, 1000)) return { state: 'withdraw', reasons: ['wildlife-check-invalid-input'], nearest: null, withdrawNorthEast: null, maxApproachMps: 0 }
      lastNowMs = nowMs
      const reasons = new Set<string>()
      let nearest: WildlifeDecision['nearest'] = null, withdraw: [number, number] | null = null, worst = Infinity, maxApproach: number | null = null
      for (const s of sightings.values()) {
        if (s.capturedAtMs > nowMs) { reasons.add('wildlife-sighting-from-future'); continue }
        const species = policy.species[s.speciesId]!
        const north = positionM[0] - s.positionM[0], east = positionM[1] - s.positionM[1]
        const horizontal = Math.hypot(north, east), above = s.positionM[2] - positionM[2]
        const radius = radiusAt(s, nowMs) + positionUncertaintyM, margin = horizontal - radius
        const aboveExclusion = species.aboveM + positionUncertaintyM
        if (above < aboveExclusion && margin < worst) { worst = margin; nearest = { sightingId: s.id, marginM: margin } }
        if (above >= aboveExclusion + species.approachBandM) continue
        if (horizontal < radius && above < aboveExclusion) {
          reasons.add(`wildlife-exclusion:${s.id}`)
          if (margin <= worst) withdraw = horizontal > 1e-6 ? [north / horizontal, east / horizontal] : [1, 0]
          continue
        }
        if (horizontal < radius + species.approachBandM) {
          const slant = Math.hypot(north, east, positionM[2] - s.positionM[2])
          const closing = slant > 1e-6 ? -(north * velocityMps[0] + east * velocityMps[1] + (positionM[2] - s.positionM[2]) * velocityMps[2]) / slant : 0
          maxApproach = Math.min(maxApproach ?? Infinity, species.maxApproachMps)
          if (closing > species.maxApproachMps) reasons.add(`wildlife-approach-speed:${s.id}`)
          if (species.descentOverAnimal === 'forbidden' && velocityMps[2] > 0.1) reasons.add(`wildlife-descent:${s.id}`)
        }
      }
      const list = [...reasons].sort()
      const state = list.some(r => r.startsWith('wildlife-exclusion') || r === 'wildlife-sighting-from-future') ? 'withdraw' : list.length || maxApproach !== null ? 'restricted' : 'clear'
      return { state, reasons: list, nearest, withdrawNorthEast: withdraw, maxApproachMps: maxApproach }
    },
    /** Checks a planned path analytically against current vertical exclusion cylinders. */
    checkRoute(nowMs: number, points: readonly V3[], sampleM = 1, positionUncertaintyM = 0): { clear: boolean, firstConflict: { index: number, sightingId: string } | null } {
      if (!Number.isSafeInteger(nowMs) || nowMs < 0 || !Array.isArray(points) || points.length < 2 || points.length > 2048 || !points.every(vector) || !finite(sampleM, 0.1, 100) || !finite(positionUncertaintyM, 0, 1000)) throw new TypeError('Invalid wildlife route check')
      const active: { id: string, north: number, east: number, down: number, radius: number, aboveExclusion: number }[] = []
      for (const s of sightings.values()) {
        if (s.capturedAtMs > nowMs) return { clear: false, firstConflict: { index: 0, sightingId: s.id } }
        const species = policy.species[s.speciesId]!
        active.push({
          id: s.id,
          north: s.positionM[0],
          east: s.positionM[1],
          down: s.positionM[2],
          radius: radiusAt(s, nowMs) + positionUncertaintyM,
          aboveExclusion: species.aboveM + positionUncertaintyM,
        })
      }
      for (let i = 0; i + 1 < points.length; i++) {
        const a = points[i]!, b = points[i + 1]!
        const dn = b[0] - a[0], de = b[1] - a[1], dd = b[2] - a[2]
        const qa = dn * dn + de * de
        let earliestT = Infinity
        let earliestId: string | null = null
        for (const s of active) {
          const zMin = s.down - s.aboveExclusion
          // Vertical inequality: a[2] + t * dd > zMin (strict open half-line).
          let vLo = -Infinity, vHi = Infinity
          if (dd === 0) {
            if (!(a[2] > zMin)) continue
          }
          else {
            const tv = (zMin - a[2]) / dd
            if (dd > 0) vLo = tv
            else vHi = tv
          }
          // Horizontal inequality: (ox + t * dn)^2 + (oy + t * de)^2 < radius^2.
          const ox = a[0] - s.north, oy = a[1] - s.east
          const qc = ox * ox + oy * oy - s.radius * s.radius
          let hLo = -Infinity, hHi = Infinity
          if (qa === 0) {
            if (!(qc < 0)) continue
          }
          else {
            const qb = 2 * (ox * dn + oy * de)
            const disc = qb * qb - 4 * qa * qc
            if (!(disc > 0)) continue
            const root = Math.sqrt(disc)
            hLo = (-qb - root) / (2 * qa)
            hHi = (-qb + root) / (2 * qa)
          }
          const lo = Math.max(0, hLo, vLo)
          const hi = Math.min(1, hHi, vHi)
          if (lo < hi) {
            if (lo < earliestT) {
              earliestT = lo
              earliestId = s.id
            }
          }
        }
        if (earliestId !== null) return { clear: false, firstConflict: { index: i, sightingId: earliestId } }
      }
      return { clear: true, firstConflict: null }
    },
    /** Unreviewed detector sightings still constrain flight; this lists what awaits a human. */
    pendingReview() { return [...sightings.values()].filter(s => s.source === 'detector' && !reviews.has(s.id)).map(s => s.id).sort() },
    record() {
      return {
        policyRevision: policy.revision,
        sightings: [...sightings.values()].map(s => structuredClone(s)),
        reviews: [...reviews.values()].map(r => structuredClone(r)),
        cleared: cleared.map(c => ({ ...c })),
      }
    },
  }
}

/**
 * Explicit authorization to observe people for anti-poaching. Without a valid authorization for the
 * current operator, time and position, observations of people are not recorded. Records made under
 * one always require human review, never infer identity, and never trigger any action by themselves.
 */
export interface AntiPoachingAuthorization {
  id: string
  authorityId: string
  operatorId: string
  purpose: 'anti-poaching-observation'
  area: { centerM: [number, number], radiusM: number }
  validFromMs: number
  validUntilMs: number
  retentionDays: number
}

export function validateAntiPoachingAuthorization(a: AntiPoachingAuthorization): AntiPoachingAuthorization {
  if (!a || !identifier.test(a.id) || !identifier.test(a.authorityId) || !identifier.test(a.operatorId) || a.authorityId === a.operatorId || a.purpose !== 'anti-poaching-observation' || !Array.isArray(a.area?.centerM) || a.area.centerM.length !== 2 || !a.area.centerM.every(n => finite(n, -1e6, 1e6)) || !finite(a.area.radiusM, 1, 100000) || !Number.isSafeInteger(a.validFromMs) || a.validFromMs < 0 || !Number.isSafeInteger(a.validUntilMs) || a.validUntilMs <= a.validFromMs || a.validUntilMs - a.validFromMs > 24 * 3600000 || !Number.isSafeInteger(a.retentionDays) || a.retentionDays < 1 || a.retentionDays > 365) throw new TypeError('Invalid anti-poaching authorization')
  return structuredClone(a)
}

export interface PersonObservation { atMs: number, observerPositionM: V3, observedNorthEast: [number, number], operatorId: string }

export interface PersonObservationRecord { authorizationId: string, atMs: number, observedNorthEast: [number, number], reviewState: 'pending-human-review', identityInferred: false, retentionDays: number, automatedAction: 'none' }
export type PersonObservationAdmission = { admitted: true, record: PersonObservationRecord } | { admitted: false, reason: string }

/** Admits a person observation only under a matching authorization, and records it for review. */
export function admitPersonObservation(authorization: AntiPoachingAuthorization | null, o: PersonObservation): PersonObservationAdmission {
  if (!o || !Number.isSafeInteger(o.atMs) || o.atMs < 0 || !vector(o.observerPositionM) || !Array.isArray(o.observedNorthEast) || o.observedNorthEast.length !== 2 || !o.observedNorthEast.every(n => finite(n, -1e6, 1e6)) || !identifier.test(o.operatorId)) return { admitted: false, reason: 'invalid-observation' }
  if (!authorization) return { admitted: false, reason: 'no-authorization' }
  let a: AntiPoachingAuthorization
  try { a = validateAntiPoachingAuthorization(authorization) }
  catch { return { admitted: false, reason: 'invalid-authorization' } }
  if (o.operatorId !== a.operatorId) return { admitted: false, reason: 'operator-not-authorized' }
  if (o.atMs < a.validFromMs || o.atMs > a.validUntilMs) return { admitted: false, reason: 'outside-authorized-time' }
  // Both the observer and the observed position must lie inside the authorized area.
  const inside = (p: readonly number[]) => Math.hypot(p[0]! - a.area.centerM[0], p[1]! - a.area.centerM[1]) <= a.area.radiusM
  if (!inside(o.observerPositionM) || !inside(o.observedNorthEast)) return { admitted: false, reason: 'outside-authorized-area' }
  return { admitted: true, record: { authorizationId: a.id, atMs: o.atMs, observedNorthEast: [...o.observedNorthEast] as [number, number], reviewState: 'pending-human-review', identityInferred: false, retentionDays: a.retentionDays, automatedAction: 'none' } }
}
