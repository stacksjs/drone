import type { TrackingSnapshot } from '../camera/types'
import { validBox } from '../camera/tracker'

function bounded(value: unknown, min: number, max: number) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max
}

export function validVisionIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 512 && value.trim() === value && !/[\u0000-\u001F\u007F]/.test(value)
}

const identifier = validVisionIdentifier

function exactKeys(value: unknown, expected: readonly string[]) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === expected.length && expected.every(key => Object.hasOwn(value, key))
}

export interface TrackingValidationOptions {
  nowMs: number
  maxAgeMs: number
  minConfirmations: number
  maxConfirmations?: number
  minConfidence?: number
  lockId?: string
  frameSequence?: number
  capturedAtMs?: number
}

/**
 * Shared validation contract for confirmed visual tracking snapshots across
 * `vision/geometry.ts` and `vision/fusion.ts`. Uses `camera/tracker.ts`'s `validBox`
 * (including its 1.000001 edge tolerance), bounds `confirmations`, validates every
 * candidate, and verifies observation-to-box consistency.
 */
export function validateConfirmedTrackingSnapshot(
  tracking: TrackingSnapshot | null | undefined,
  options: TrackingValidationOptions,
): string | null {
  const maxConfirmations = options.maxConfirmations ?? 20
  const minConfidence = options.minConfidence ?? 0
  if (!tracking || tracking.state !== 'tracking' || tracking.confirmed !== true
    || !tracking.selected || !tracking.association || !tracking.observation) {
    return 'current confirmed visual association required'
  }
  const { selected, association, observation } = tracking
  if (!identifier(selected.id)) return 'lock id'
  if (options.lockId !== undefined && selected.id !== options.lockId) return 'lock id'
  if (typeof tracking.sequence !== 'number' || !Number.isSafeInteger(tracking.sequence) || tracking.sequence < 0) return 'tracking sequence'
  if (!exactKeys(association, ['frameSequence', 'candidateId', 'capturedAtMs'])) return 'tracking association'
  if (association.frameSequence !== tracking.sequence || !identifier(association.candidateId)) return 'tracking association'
  if (options.frameSequence !== undefined && (tracking.sequence !== options.frameSequence || association.frameSequence !== options.frameSequence)) {
    return 'current confirmed visual association required'
  }
  if (!bounded(association.capturedAtMs, Math.max(0, options.nowMs - options.maxAgeMs), options.nowMs)) {
    return 'tracking age'
  }
  if (options.capturedAtMs !== undefined && association.capturedAtMs !== options.capturedAtMs) {
    return 'current confirmed visual association required'
  }
  if (selected.lastSeenAtMs !== association.capturedAtMs) return 'current confirmed visual association required'
  if (!Number.isSafeInteger(selected.confirmations) || selected.confirmations < options.minConfirmations || selected.confirmations > maxConfirmations) {
    return 'confirmations'
  }
  if (!exactKeys(selected.box, ['x', 'y', 'width', 'height']) || !validBox(selected.box)) return 'normalized selected box'
  if (!bounded(selected.confidence, minConfidence, 1)) return 'selected confidence'
  if (!bounded(observation.horizontalError, -1, 1) || !bounded(observation.verticalError, -1, 1)) return 'image observation'
  if (!Array.isArray(tracking.candidates) || tracking.candidates.length < 1 || tracking.candidates.length > 32) return 'candidates'
  for (const candidate of tracking.candidates) {
    if (!candidate || !identifier(candidate.id) || candidate.label !== 'person'
      || !exactKeys(candidate.box, ['x', 'y', 'width', 'height']) || !validBox(candidate.box)
      || !bounded(candidate.confidence, 0, 1)) {
      return 'candidates'
    }
  }
  const matches = tracking.candidates.filter(candidate => candidate.id === association.candidateId)
  if (matches.length !== 1) return 'ambiguous associated candidate'
  const candidate = matches[0]!
  if (!bounded(candidate.confidence, minConfidence, 1) || candidate.confidence !== selected.confidence) {
    return 'confirmed detection confidence'
  }
  if (candidate.box.x !== selected.box.x || candidate.box.y !== selected.box.y
    || candidate.box.width !== selected.box.width || candidate.box.height !== selected.box.height) {
    return 'selected detection does not match association'
  }
  if (Math.abs(observation.horizontalError - 2 * (candidate.box.x + candidate.box.width / 2 - 0.5)) >= 1e-9
    || Math.abs(observation.verticalError - 2 * (candidate.box.y + candidate.box.height / 2 - 0.5)) >= 1e-9) {
    return 'observation does not match selected detection'
  }
  return null
}
