import type { SensorVector } from '../../sensors/types'
export interface SurfacePing {
  id: string, reference: string, capturedAtMs: number, receivedAtMs: number, clockSigmaMs: number
  twoWayTravelS: number, soundSpeedMps: number, draftM: number, waterLevelAboveDatumM: number, datum: string
  timeSigmaS: number, soundSpeedSigmaMps: number, draftSigmaM: number, waterLevelSigmaM: number, motionSigmaM: number
}
export interface SurfaceSurveyPose { reference: string, atMs: number, positionM: SensorVector, rollRad: number, pitchRad: number, yawRad: number, attitudeSigmaRad: number, positionSigmaM: number, timeSigmaMs: number, speedMps: number, /** Declared heave (down positive) removed from depth, and its one sigma. Omitted means uncompensated. */ heave?: { downM: number, sigmaM: number, source: 'estimated-position' }, provenance?: Pick<VehicleMeasurementPose, 'capturedAtMs' | 'reference' | 'positionCapturedAtMs' | 'positionPredictedToMs' | 'attitudeCapturedAtMs' | 'attitudePredictedToMs' | 'gyroCapturedAtMs' | 'attitudePrediction'> }
export interface SurfaceSounding { id: string, reference: string, capturedAtMs: number, receivedAtMs: number, positionM: SensorVector, depthBelowDatumM: number, verticalSigmaM: number, horizontalSigmaM: number, raw: SurfacePing, pose: SurfaceSurveyPose }
/** Roll or pitch beyond which the single beam correction refuses a ping. */
export const surfaceBeamTiltEnvelopeRad = 0.05
/** Flat, homogeneous water column; vertical single beam. No refraction or multibeam model. */
export function correctSurfaceSounding(pingInput: SurfacePing, poseInput: SurfaceSurveyPose): SurfaceSounding {
  const ping = structuredClone(pingInput), pose = structuredClone(poseInput)
  const numeric = [ping.clockSigmaMs, ping.capturedAtMs, ping.receivedAtMs, ping.twoWayTravelS, ping.soundSpeedMps, ping.draftM, ping.waterLevelAboveDatumM, ping.timeSigmaS, ping.soundSpeedSigmaMps, ping.draftSigmaM, ping.waterLevelSigmaM, ping.motionSigmaM, pose.atMs, pose.rollRad, pose.pitchRad, pose.yawRad, pose.attitudeSigmaRad, pose.positionSigmaM, pose.timeSigmaMs, pose.speedMps, ...pose.positionM]
  if (!Array.isArray(pose.positionM) || pose.positionM.length !== 3 || !numeric.every(Number.isFinite) || ping.clockSigmaMs < 1 || ping.clockSigmaMs > 5 || pose.timeSigmaMs < ping.clockSigmaMs || typeof ping.id !== 'string' || typeof ping.datum !== 'string' || typeof ping.reference !== 'string' || !ping.id || !ping.datum || !ping.reference || ping.reference !== pose.reference || ping.capturedAtMs !== pose.atMs || ping.receivedAtMs < ping.capturedAtMs || ping.receivedAtMs - ping.capturedAtMs > 120 || ping.twoWayTravelS <= 0 || ping.twoWayTravelS > 0.2 || ping.soundSpeedMps < 1300 || ping.soundSpeedMps > 1700 || ping.draftM < 0 || ping.draftM > 3 || Math.abs(pose.rollRad) > surfaceBeamTiltEnvelopeRad || Math.abs(pose.pitchRad) > surfaceBeamTiltEnvelopeRad || [pose.attitudeSigmaRad, ping.timeSigmaS, ping.soundSpeedSigmaMps, ping.draftSigmaM, ping.waterLevelSigmaM, ping.motionSigmaM, pose.positionSigmaM, pose.timeSigmaMs, pose.speedMps].some(n => n < 0)) throw new RangeError('Unqualified surface sounding or capture-time pose')
  const provenance = pose.provenance
  if (provenance && (provenance.reference !== pose.reference || provenance.capturedAtMs !== pose.atMs || provenance.positionPredictedToMs !== pose.atMs || provenance.attitudePredictedToMs !== pose.atMs || provenance.attitudePrediction !== 'qualified-gyro-hold' || provenance.gyroCapturedAtMs !== provenance.attitudeCapturedAtMs || ![provenance.positionCapturedAtMs, provenance.attitudeCapturedAtMs].every(at => Number.isSafeInteger(at) && at >= 0 && at <= pose.atMs) || pose.atMs - provenance.positionCapturedAtMs > 200 || pose.atMs - provenance.attitudeCapturedAtMs > 60)) throw new RangeError('Invalid sounding capture pose provenance')
  const heave = pose.heave
  if (heave !== undefined && (heave.source !== 'estimated-position' || !Number.isFinite(heave.downM) || Math.abs(heave.downM) > 1 || !Number.isFinite(heave.sigmaM) || heave.sigmaM < 0 || heave.sigmaM > 1)) throw new RangeError('Invalid declared sounding heave')
  const range = ping.twoWayTravelS * ping.soundSpeedMps / 2
  const vertical = Math.cos(pose.rollRad) * Math.cos(pose.pitchRad)
  // A transducer raised by a crest (negative down) reads deeper; adding heave down removes that.
  const depth = range * vertical + ping.draftM - ping.waterLevelAboveDatumM + (heave?.downM ?? 0)
  if (depth <= 0) throw new RangeError('Non-positive datum depth')
  const verticalSigmaM = Math.hypot(vertical * ping.soundSpeedMps * ping.timeSigmaS / 2, vertical * ping.twoWayTravelS * ping.soundSpeedSigmaMps / 2, range * Math.sin(pose.rollRad) * Math.cos(pose.pitchRad) * pose.attitudeSigmaRad, range * Math.cos(pose.rollRad) * Math.sin(pose.pitchRad) * pose.attitudeSigmaRad, ping.draftSigmaM, ping.waterLevelSigmaM, ping.motionSigmaM, heave?.sigmaM ?? 0)
  return { id: ping.id, reference: ping.reference, capturedAtMs: ping.capturedAtMs, receivedAtMs: ping.receivedAtMs, positionM: [pose.positionM[0] + range * (Math.cos(pose.yawRad) * Math.sin(pose.pitchRad) * Math.cos(pose.rollRad) + Math.sin(pose.yawRad) * Math.sin(pose.rollRad)), pose.positionM[1] + range * (Math.sin(pose.yawRad) * Math.sin(pose.pitchRad) * Math.cos(pose.rollRad) - Math.cos(pose.yawRad) * Math.sin(pose.rollRad)), pose.positionM[2] + ping.draftM + range * vertical], depthBelowDatumM: depth, verticalSigmaM, horizontalSigmaM: Math.hypot(pose.positionSigmaM, pose.speedMps * pose.timeSigmaMs / 1000, Math.sqrt(3) * range * pose.attitudeSigmaRad), raw: ping, pose }
}
export function exportSurfaceSurvey(input: SurfaceSounding[]) {
  if (!input.length || input.length > 20000) throw new RangeError('Survey must contain 1..20000 soundings')
  const soundings = structuredClone(input), first = soundings[0]!
  const ids = new Set<string>()
  for (const row of soundings) {
    if (ids.has(row.id) || row.id !== row.raw.id || row.capturedAtMs !== row.raw.capturedAtMs || row.receivedAtMs !== row.raw.receivedAtMs || row.reference !== row.raw.reference || row.reference !== first.reference || row.raw.datum !== first.raw.datum) throw new RangeError('Duplicate ping or mixed survey context')
    ids.add(row.id)
    const checked = correctSurfaceSounding(row.raw, row.pose)
    if (JSON.stringify(checked.positionM) !== JSON.stringify(row.positionM) || checked.horizontalSigmaM !== row.horizontalSigmaM) throw new RangeError('Changed survey position or uncertainty')
    if (checked.depthBelowDatumM !== row.depthBelowDatumM || checked.verticalSigmaM !== row.verticalSigmaM || !Number.isFinite(row.horizontalSigmaM) || row.horizontalSigmaM < 0) throw new RangeError('Invalid reduced sounding')
  }
  return { metadata: { version: 1, evidence: 'modeled-single-beam' as const, physicalValidation: false as const, frame: 'LOCAL_NED' as const, horizontalOrigin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, verticalDatum: first.raw.datum, depthConvention: 'positive below declared datum', uncertainty: 'one standard deviation, independent terms, no charting certification', coverage: 'single-beam track only; no full-bottom coverage', correctionModel: 'homogeneous sound speed, fixed draft, observed water level, identity-mounted beam with measured attitude', reference: first.reference }, soundings }
}

import type { VehicleMeasurement, VehicleMeasurementPose } from '../types'
import { quaternionEuler } from '../../estimation/frames'
import { surfacePingFromMeasurement } from './sensors'
/** Reduce only distinct capture-aligned packets. Caller supplies justified horizontal/clock sigmas. */
/**
 * `tiltedPings: 'skip'` drops pings captured beyond the beam tilt envelope and counts them, for runs in
 * waves; the default refuses the whole reduction, as a calm-water survey should never see one.
 */
export function reduceSurfaceSurvey(rows: { atMs: number, measurement: VehicleMeasurement | null, measurementPose: VehicleMeasurementPose | null }[], uncertainty: { positionSigmaM: number, timeSigmaMs: number, attitudeSigmaRad: number }, options: { tiltedPings?: 'reject' | 'skip', heave?: { source: 'estimated-position', sigmaM: number } } = {}): ReturnType<typeof exportSurfaceSurvey> & { skippedPings?: { beyondTiltEnvelope: number, envelopeRad: number } } {
  const tiltedPings = options.tiltedPings ?? 'reject'
  if (tiltedPings !== 'reject' && tiltedPings !== 'skip') throw new RangeError('Invalid tilted ping policy')
  let skippedTilted = 0
  const heave = options.heave
  if (heave !== undefined && (heave.source !== 'estimated-position' || !Number.isFinite(heave.sigmaM) || heave.sigmaM < 0 || heave.sigmaM > 1)) throw new RangeError('Invalid heave compensation')
  if (!Number.isFinite(uncertainty.timeSigmaMs) || uncertainty.timeSigmaMs < 1 || !Number.isFinite(uncertainty.positionSigmaM) || uncertainty.positionSigmaM < 0 || !Number.isFinite(uncertainty.attitudeSigmaRad) || uncertainty.attitudeSigmaRad < 0) throw new RangeError('Survey requires finite non-negative uncertainties and clock uncertainty >= 1 ms')
  const seen = new Set<number>(), soundings: SurfaceSounding[] = []
  for (const row of rows) {
    const m = row.measurement, pose = row.measurementPose
    if (!m || !pose || seen.has(m.sequence)) continue
    if (pose.positionPredictedToMs !== pose.capturedAtMs || pose.attitudePredictedToMs !== pose.capturedAtMs || pose.attitudePrediction !== 'qualified-gyro-hold' || pose.gyroCapturedAtMs !== pose.attitudeCapturedAtMs || ![pose.positionCapturedAtMs, pose.attitudeCapturedAtMs, pose.gyroCapturedAtMs].every(at => Number.isSafeInteger(at) && at >= 0 && at <= pose.capturedAtMs) || pose.capturedAtMs - pose.positionCapturedAtMs > 200 || pose.capturedAtMs - pose.attitudeCapturedAtMs > 60) throw new RangeError('Unqualified capture pose provenance')
    if (!Array.isArray(pose.quaternionWxyz) || pose.quaternionWxyz.length !== 4 || !pose.quaternionWxyz.every(Number.isFinite) || Math.abs(Math.hypot(...pose.quaternionWxyz) - 1) > 1e-6) throw new RangeError('Unqualified capture pose quaternion')
    const euler = quaternionEuler(pose.quaternionWxyz)
    if (pose.reference !== m.reference || pose.capturedAtMs !== m.capturedAtMs) throw new RangeError('Capture pose does not match measurement')
    const raw = surfacePingFromMeasurement(m, row.atMs)
    if (tiltedPings === 'skip' && (Math.abs(euler[0]) > surfaceBeamTiltEnvelopeRad || Math.abs(euler[1]) > surfaceBeamTiltEnvelopeRad)) { skippedTilted++; seen.add(m.sequence); continue }
    if (uncertainty.timeSigmaMs < Number(m.values.clockSigmaMs)) throw new RangeError('Survey clock uncertainty understates the modeled sensor declaration')
    const sounding = correctSurfaceSounding(raw, { reference: pose.reference, atMs: pose.capturedAtMs, positionM: pose.positionM, rollRad: euler[0], pitchRad: euler[1], yawRad: euler[2], attitudeSigmaRad: uncertainty.attitudeSigmaRad, positionSigmaM: uncertainty.positionSigmaM, timeSigmaMs: uncertainty.timeSigmaMs, speedMps: Number(m.values.speedMps), ...(heave ? { heave: { downM: pose.positionM[2], sigmaM: heave.sigmaM, source: heave.source } } : {}), provenance: { capturedAtMs: pose.capturedAtMs, reference: pose.reference, positionCapturedAtMs: pose.positionCapturedAtMs, positionPredictedToMs: pose.positionPredictedToMs, attitudeCapturedAtMs: pose.attitudeCapturedAtMs, attitudePredictedToMs: pose.attitudePredictedToMs, gyroCapturedAtMs: pose.gyroCapturedAtMs, attitudePrediction: pose.attitudePrediction } })
    soundings.push(sounding); seen.add(m.sequence)
  }
  const exported = exportSurfaceSurvey(soundings)
  return tiltedPings === 'skip' ? { ...exported, skippedPings: { beyondTiltEnvelope: skippedTilted, envelopeRad: surfaceBeamTiltEnvelopeRad } } : exported
}
