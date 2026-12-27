import type { AxisMargins, ControlAxis } from './margins'
import { axisMargins } from './margins'
import { simulateMultirotor } from './simulation'
import { sha256HexWeb } from '../shared/digest-web'

/**
 * Recorded manual rate tuning. An operator proposes one per-axis rate gain scale at a time with a
 * reason. The proposal is checked before it is recorded: bounds, a bounded step from the current
 * value, the linear margin model at each declared sensor delay, and a simulated step response with the
 * whole candidate. An accepted step is appended to a SHA-256 chained record; a refused one leaves the
 * record as it was and returns the reasons. The record replays to the scales it ends on.
 *
 * Every check is a model or simulation result. An accepted record is not evidence that the gains fly
 * a physical airframe.
 */
export const manualTuningGuard = Object.freeze({
  /** Scales outside this range are refused, matching the identification recommendation bounds. */
  scaleRange: Object.freeze([0.5, 2.5] as const),
  /** Largest factor one step may change a scale by, either way. */
  maxStepRatio: 1.5,
  /**
   * Linear margin floors at each additional sensor delay. The recorded tuning clears them: its roll
   * phase margin is 30.6 degrees at 0 ms and 19.2 at 40 ms, its yaw phase margin 18.3 and 11.9.
   */
  margins: Object.freeze([
    Object.freeze({ sensorDelayMs: 0, minPhaseMarginDeg: 15, minDelayMarginMs: 40, minUpperGainMargin: 2.5 }),
    Object.freeze({ sensorDelayMs: 40, minPhaseMarginDeg: 10, minDelayMarginMs: 20, minUpperGainMargin: 1.5 }),
  ]),
  /** Simulated step acceptance. */
  step: Object.freeze({ seconds: 12, maxFinalErrorM: 0.1, maxTiltRad: 0.36 }),
})

export const tuningAxes = ['roll', 'pitch', 'yaw'] as const satisfies readonly ControlAxis[]
export type TuningAxis = typeof tuningAxes[number]
type Scales = [number, number, number]

export interface TuningCheck {
  accepted: boolean
  reasons: string[]
  margins: Pick<AxisMargins, 'sensorDelayMs' | 'stable' | 'phaseMarginDeg' | 'delayMarginMs' | 'upperGainMargin'>[]
  step: { finalPositionErrorM: number, maxTiltRad: number, firstInhibitMs: number | null, positionSettledAtMs: number | null } | null
}

export interface TuningEntry {
  sequence: number
  axis: TuningAxis
  from: number
  to: number
  reason: string
  operator: string
  check: TuningCheck
  previousHash: string
  hash: string
}

export interface TuningRecord {
  version: 1
  kind: 'manual-rate-tuning'
  evidence: 'model-and-simulation-gated'
  physicalFlightEnabled: false
  baseScales: Scales
  genesisHash: string
  entries: TuningEntry[]
}

async function sha256(value: string) {
  return sha256HexWeb(value)
}
const header = (record: Pick<TuningRecord, 'version' | 'kind' | 'evidence' | 'baseScales'>) => JSON.stringify({ version: record.version, kind: record.kind, evidence: record.evidence, baseScales: record.baseScales })
const body = (entry: Omit<TuningEntry, 'hash'>) => JSON.stringify({ sequence: entry.sequence, axis: entry.axis, from: entry.from, to: entry.to, reason: entry.reason, operator: entry.operator, check: entry.check, previousHash: entry.previousHash })

/** An empty record starting from the recorded tuning, scale 1 on every axis. */
export async function createTuningRecord(): Promise<TuningRecord> {
  const base = { version: 1 as const, kind: 'manual-rate-tuning' as const, evidence: 'model-and-simulation-gated' as const, baseScales: [1, 1, 1] as Scales }
  return { ...base, physicalFlightEnabled: false, genesisHash: await sha256(header(base)), entries: [] }
}

/** Replays the record and returns its scales; throws on any broken link, value or bound. */
export async function verifyTuningRecord(record: TuningRecord): Promise<Scales> {
  if (!record || record.version !== 1 || record.kind !== 'manual-rate-tuning' || record.evidence !== 'model-and-simulation-gated' || record.physicalFlightEnabled !== false || !Array.isArray(record.entries)) throw new TypeError('Invalid tuning record')
  if (!Array.isArray(record.baseScales) || record.baseScales.length !== 3 || record.baseScales.some(n => n !== 1)) throw new TypeError('Invalid tuning record base')
  if (record.genesisHash !== await sha256(header(record))) throw new TypeError('Tuning record genesis mismatch')
  const scales: Scales = [1, 1, 1]
  let previousHash = record.genesisHash
  for (const [index, entry] of record.entries.entries()) {
    const axis = tuningAxes.indexOf(entry.axis)
    if (entry.sequence !== index + 1 || axis < 0 || entry.previousHash !== previousHash || entry.from !== scales[axis] || !entry.check?.accepted) throw new TypeError(`Tuning record entry ${index + 1} does not follow`)
    if (stepRefusal(scales[axis]!, entry.to) !== null || !validText(entry.reason) || !validText(entry.operator)) throw new TypeError(`Tuning record entry ${index + 1} is out of bounds`)
    if (entry.hash !== await sha256(body(entry))) throw new TypeError(`Tuning record entry ${index + 1} hash mismatch`)
    scales[axis] = entry.to
    previousHash = entry.hash
  }
  return scales
}

const validText = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200

function stepRefusal(from: number, to: number) {
  const [low, high] = manualTuningGuard.scaleRange
  if (!Number.isFinite(to) || to < low || to > high) return 'tuning-scale-out-of-range'
  if (to === from) return 'tuning-no-change'
  if (Math.max(to / from, from / to) > manualTuningGuard.maxStepRatio + 1e-12) return 'tuning-step-too-large'
  return null
}

/** Margin and simulated step checks for a candidate set of scales, where `axis` is the one that changes. */
export function checkTuningCandidate(scales: Scales, axis: TuningAxis): TuningCheck {
  const g = manualTuningGuard, reasons: string[] = []
  const index = tuningAxes.indexOf(axis)
  if (index < 0) throw new RangeError('Invalid tuning axis')
  const [low, high] = g.scaleRange
  if (!Array.isArray(scales) || scales.length !== 3 || scales.some(s => !Number.isFinite(s) || s < low || s > high)) {
    throw new RangeError('Invalid tuning scale vector')
  }
  const margins = g.margins.map((floor) => {
    const sensorDelayMs = floor.sensorDelayMs, m = axisMargins(axis, { sensorDelayMs, rateGainScale: scales[index]! })
    if (!m.stable) reasons.push(`tuning-unstable-at-${sensorDelayMs}ms`)
    else {
      if (m.phaseMarginDeg === null || m.phaseMarginDeg < floor.minPhaseMarginDeg) reasons.push(`tuning-phase-margin-at-${sensorDelayMs}ms`)
      if (m.delayMarginMs === null || m.delayMarginMs < floor.minDelayMarginMs) reasons.push(`tuning-delay-margin-at-${sensorDelayMs}ms`)
      if (m.upperGainMargin !== null && m.upperGainMargin < floor.minUpperGainMargin) reasons.push(`tuning-gain-margin-at-${sensorDelayMs}ms`)
    }
    return { sensorDelayMs, stable: m.stable, phaseMarginDeg: m.phaseMarginDeg, delayMarginMs: m.delayMarginMs, upperGainMargin: m.upperGainMargin }
  })
  let step: TuningCheck['step'] = null
  if (reasons.length === 0) {
    const run = simulateMultirotor({ scenario: 'step', seconds: g.step.seconds, rateGainScale: scales })
    step = { finalPositionErrorM: run.metrics.finalPositionErrorM, maxTiltRad: run.metrics.maxTiltRad, firstInhibitMs: run.metrics.firstInhibitMs, positionSettledAtMs: run.response?.positionSettledAtMs ?? null }
    if (step.firstInhibitMs !== null) reasons.push('tuning-step-inhibited')
    if (!(step.finalPositionErrorM <= g.step.maxFinalErrorM)) reasons.push('tuning-step-final-error')
    if (!(step.maxTiltRad <= g.step.maxTiltRad)) reasons.push('tuning-step-tilt')
    if (step.positionSettledAtMs === null) reasons.push('tuning-step-unsettled')
  }
  return { accepted: reasons.length === 0, reasons, margins, step }
}

/**
 * Proposes one axis change. Refused proposals return the unchanged record with the reasons; accepted
 * ones return a new record with the entry appended. The input record is never modified.
 */
export async function proposeTuningStep(record: TuningRecord, proposal: { axis: TuningAxis, to: number, reason: string, operator: string }): Promise<{ accepted: boolean, record: TuningRecord, check: TuningCheck }> {
  const scales = await verifyTuningRecord(record)
  const index = tuningAxes.indexOf(proposal.axis)
  if (index < 0) throw new RangeError('Unknown tuning axis')
  if (!validText(proposal.reason) || !validText(proposal.operator)) throw new RangeError('A tuning step needs a reason and an operator, up to 200 characters each')
  const from = scales[index]!, refusal = stepRefusal(from, proposal.to)
  if (refusal !== null) return { accepted: false, record, check: { accepted: false, reasons: [refusal], margins: [], step: null } }
  const candidate = [...scales] as Scales
  candidate[index] = proposal.to
  const check = checkTuningCandidate(candidate, proposal.axis)
  if (!check.accepted) return { accepted: false, record, check }
  const previousHash = record.entries.at(-1)?.hash ?? record.genesisHash
  const entry: Omit<TuningEntry, 'hash'> = { sequence: record.entries.length + 1, axis: proposal.axis, from, to: proposal.to, reason: proposal.reason, operator: proposal.operator, check, previousHash }
  return { accepted: true, record: { ...structuredClone(record), entries: [...structuredClone(record.entries), { ...entry, hash: await sha256(body(entry)) }] }, check }
}
