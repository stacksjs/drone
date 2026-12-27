/**
 * Recordings, operator reviews and repeat-visit comparison for a power-line flight.
 *
 * A recording keeps the original pixels. Reading one back recomputes the plan, the mission and every
 * capture's quality from them. The path and clearances are the simulator's own diagnostics: they are
 * range checked, not recomputed. Hashes are unsigned, so they bind content and prove no authorship.
 */
import type { PowerLineCapture, PowerLineFlight, PowerLineScenario } from './power-line-flight'
import { isCanonicalBase64 } from '../agriculture/patrol-input'
import { parseStrictJson } from '../shared/browser-files'
import { sha256HexWeb } from '../shared/digest-web'
import { expectPlainRecord, validatePlainData } from '../shared/plain-data'
import { utf8ByteLengthWithin } from '../shared/utf8'
import { columnCrossing, compilePowerLineMission, failPowerLineFlight, lineCamera, lineDistance, powerLineCaptureQuality, powerLineRaster, powerLineScenarios, validatePowerLineFlightConfig } from './power-line-flight'
import { createPowerLineGeometry } from './power-line'

export const powerLineRecordingBytes = 8 * 1024 * 1024
const base64 = (bytes: Uint8Array) => {
  if (typeof (bytes as Uint8Array & { toBase64?: () => string }).toBase64 === 'function') {
    return (bytes as Uint8Array & { toBase64: () => string }).toBase64()
  }
  const chunks: string[] = []
  for (let i = 0; i < bytes.length; i += 8192) chunks.push(String.fromCharCode(...bytes.subarray(i, i + 8192)))
  return btoa(chunks.join(''))
}
const thermalBytes = (counts: Uint16Array) => { const bytes = new Uint8Array(counts.length * 2), view = new DataView(bytes.buffer); counts.forEach((n, i) => view.setUint16(i * 2, n, true)); return bytes }
function decoded(text: unknown, length: number) {
  if (typeof text !== 'string' || !isCanonicalBase64(text, length)) failPowerLineFlight('recorded image encoding')
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text)
  let raw: string
  try { raw = atob(text) }
  catch { failPowerLineFlight('recorded image encoding') }
  if (raw.length !== length) failPowerLineFlight('recorded image size')
  return Uint8Array.from(raw, c => c.charCodeAt(0))
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b)

export function powerLineRecordingJson(flight: PowerLineFlight) {
  return JSON.stringify({ ...flight, captures: flight.captures.map(({ rgba, thermalCentiKelvin, ...c }) => ({ ...c, rgbaBase64: base64(rgba), thermalUint16leBase64: base64(thermalBytes(thermalCentiKelvin)) })) })
}
const recordingKeyList = [
  'version', 'evidence', 'physicalFlightEnabled', 'physicalInspectionVerified',
  'visitId', 'scenario', 'config', 'plan', 'mission', 'status', 'reason',
  'captures', 'missingStations', 'minimumConductorM', 'minimumTowerM',
  'approachDistanceKept', 'boardNeutral', 'maximumRouteErrorM', 'positionBoundKept', 'path',
] as const
const pathKeyList = ['atMs', 'positionM', 'taskId', 'conductorM'] as const
const captureKeyList = [
  'id', 'stationId', 'capturedAtMs', 'acknowledgedAtMs', 'positionM',
  'yawRad', 'pitchRad', 'velocityMps', 'width', 'height',
  'rgbaBase64', 'thermalUint16leBase64', 'quality',
] as const
const inMemoryCaptureKeyList = [
  'id', 'stationId', 'capturedAtMs', 'acknowledgedAtMs', 'positionM',
  'yawRad', 'pitchRad', 'velocityMps', 'width', 'height',
  'rgba', 'thermalCentiKelvin', 'quality',
] as const
const reviewInputKeyList = [
  'id', 'captureId', 'conductorId', 'reviewerId', 'reviewedAt',
  'decision', 'modality', 'pixel', 'note',
] as const
const reviewStoredKeyList = [
  'version', 'id', 'captureId', 'conductorId', 'reviewerId', 'reviewedAt',
  'decision', 'modality', 'pixel', 'note', 'visitId', 'lineId',
  'captureSha256', 'alongM', 'missM', 'identityAuthenticated', 'physicalDefectVerified',
] as const

function isUnsharedBuffer(buffer: ArrayBufferLike): boolean {
  return !(typeof SharedArrayBuffer !== 'undefined' && buffer instanceof SharedArrayBuffer)
}

function validateFlightObject(parsed: unknown, mode: 'wire' | 'memory'): PowerLineFlight {
  const pixels = powerLineRaster.width * powerLineRaster.height
  if (mode === 'memory') {
    validatePlainData(parsed, {
      maxNodes: 20000,
      maxDepth: 12,
      maxRawBytes: 8 * (pixels * 4 + pixels * 2),
      maxMetadataBytes: powerLineRecordingBytes,
      allowTypedArrays: 'uint8-uint16',
      maxTypedArrayLength: v => v instanceof Uint16Array ? pixels : pixels * 4,
      onError: () => failPowerLineFlight('recording scope'),
    })
  }
  const r = expectPlainRecord(parsed, recordingKeyList, () => failPowerLineFlight('recording scope')) as any
  if (r.version !== 1 || r.evidence !== 'owned-power-line-physics-simulation' || r.physicalFlightEnabled !== false || r.physicalInspectionVerified !== false || typeof r.visitId !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(r.visitId) || !powerLineScenarios.includes(r.scenario)) failPowerLineFlight('recording scope')
  const { config, plan } = validatePowerLineFlightConfig(r.config), { mission } = compilePowerLineMission(config, plan)
  if (!same(r.plan, plan) || !same(r.mission, mission)) failPowerLineFlight('recorded plan does not match its configuration')
  const finite = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n), point = (p: unknown) => Array.isArray(p) && p.length === 3 && p.every(finite), epoch = (n: unknown) => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= 183000
  if (!['completed', 'diverted', 'blocked', 'incomplete'].includes(r.status) || typeof r.reason !== 'string' || r.reason.length > 200 || typeof r.boardNeutral !== 'boolean' || !finite(r.maximumRouteErrorM) || r.maximumRouteErrorM < 0 || ![r.minimumConductorM, r.minimumTowerM].every((n: unknown) => n === null || (finite(n) && n >= 0))) failPowerLineFlight('recorded result')
  if (!Array.isArray(r.path) || r.path.length > 1000) failPowerLineFlight('recorded path')
  let lastPathMs = -1
  let minPathConductorM = Infinity
  const path = r.path.map((rawPoint: unknown) => {
    const p = expectPlainRecord(rawPoint, pathKeyList, () => failPowerLineFlight('recorded path')) as any
    if (!epoch(p.atMs) || p.atMs <= lastPathMs || !point(p.positionM) || typeof p.taskId !== 'string' || p.taskId.length > 64 || !finite(p.conductorM) || p.conductorM < 0) failPowerLineFlight('recorded path')
    lastPathMs = p.atMs as number
    if ((p.conductorM as number) < minPathConductorM) minPathConductorM = p.conductorM as number
    return { atMs: p.atMs as number, positionM: [...p.positionM] as [number, number, number], taskId: p.taskId as string, conductorM: p.conductorM as number }
  })
  if (path.length > 0 && (r.minimumConductorM === null || r.minimumTowerM === null)) failPowerLineFlight('recorded result')
  if (path.length > 0 && r.minimumConductorM > minPathConductorM + 1e-9) failPowerLineFlight('recorded result')
  if (!Array.isArray(r.captures) || r.captures.length > plan.stations.length) failPowerLineFlight('recorded captures')
  const allowedCaptureKeys = mode === 'wire' ? captureKeyList : inMemoryCaptureKeyList
  const expectedPitchRad = Math.atan2(0 - config.line.heightOffsetM, config.line.standOffM)
  let previousAckMs = -1
  const captures = r.captures.map((rawCapture: unknown, i: number): PowerLineCapture => {
    // Photos are taken in station order, one each, so position in the list fixes both identities.
    const c = expectPlainRecord(rawCapture, allowedCaptureKeys, () => failPowerLineFlight('recorded capture')) as any
    if (c.id !== `capture-${i + 1}` || c.stationId !== plan.stations[i]!.id || !epoch(c.capturedAtMs) || c.acknowledgedAtMs !== c.capturedAtMs + 40 || (i > 0 && c.capturedAtMs <= previousAckMs) || !point(c.positionM) || ![c.yawRad, c.pitchRad, c.velocityMps].every(finite) || Math.abs(c.pitchRad - expectedPitchRad) > 1e-9 || c.velocityMps < 0 || c.width !== powerLineRaster.width || c.height !== powerLineRaster.height) failPowerLineFlight('recorded capture')
    previousAckMs = c.acknowledgedAtMs
    let rgba: Uint8Array, thermalCentiKelvin: Uint16Array
    if (mode === 'wire') {
      rgba = decoded(c.rgbaBase64, pixels * 4)
      const counts = decoded(c.thermalUint16leBase64, pixels * 2), view = new DataView(counts.buffer)
      thermalCentiKelvin = Uint16Array.from({ length: pixels }, (_, k) => view.getUint16(k * 2, true))
    }
    else {
      if (!(c.rgba instanceof Uint8Array) || !isUnsharedBuffer(c.rgba.buffer) || c.rgba.length !== pixels * 4 || !(c.thermalCentiKelvin instanceof Uint16Array) || !isUnsharedBuffer(c.thermalCentiKelvin.buffer) || c.thermalCentiKelvin.length !== pixels) failPowerLineFlight('recorded image size')
      rgba = new Uint8Array(c.rgba)
      thermalCentiKelvin = new Uint16Array(c.thermalCentiKelvin)
    }
    for (let o = 3; o < rgba.length; o += 4) if (rgba[o] !== 255) failPowerLineFlight('recorded image alpha')
    for (let k = 0; k < thermalCentiKelvin.length; k++) {
      const t = thermalCentiKelvin[k]!
      if (t !== 0 && (t < 15000 || t > 50000)) failPowerLineFlight('recorded thermal range')
    }
    const capture = { id: c.id, stationId: c.stationId, capturedAtMs: c.capturedAtMs, acknowledgedAtMs: c.acknowledgedAtMs, positionM: [...c.positionM] as [number, number, number], yawRad: c.yawRad, pitchRad: c.pitchRad, velocityMps: c.velocityMps, ...powerLineRaster, rgba, thermalCentiKelvin }
    const quality = powerLineCaptureQuality(config, plan, capture)
    if (!same(c.quality, quality)) failPowerLineFlight('recorded quality does not match its image')
    return { ...capture, quality }
  })
  const missingStations = plan.stations.slice(captures.length).map(s => s.id), approachDistanceKept = r.minimumConductorM !== null && r.minimumConductorM >= config.line.minimumApproachM, positionBoundKept = r.maximumRouteErrorM <= config.line.clearance.positionBoundM
  if (r.status === 'completed' && missingStations.length > 0) failPowerLineFlight('completed flight cannot omit stations')
  if (!same(r.missingStations, missingStations) || r.approachDistanceKept !== approachDistanceKept || r.positionBoundKept !== positionBoundKept) failPowerLineFlight('recorded summary does not match its data')
  return { version: 1, evidence: r.evidence, physicalFlightEnabled: false, physicalInspectionVerified: false, visitId: r.visitId, scenario: r.scenario as PowerLineScenario, config, plan, mission, status: r.status, reason: r.reason, captures, missingStations, minimumConductorM: r.minimumConductorM, minimumTowerM: r.minimumTowerM, approachDistanceKept, boardNeutral: r.boardNeutral, maximumRouteErrorM: r.maximumRouteErrorM, positionBoundKept, path }
}

/** Validate an in-memory power-line flight without base64-encoding and decoding all rasters. */
export function validatePowerLineFlight(input: unknown): PowerLineFlight {
  return validateFlightObject(input, 'memory')
}

export function parsePowerLineRecording(text: string): PowerLineFlight {
  if (typeof text !== 'string' || !utf8ByteLengthWithin(text, powerLineRecordingBytes)) failPowerLineFlight('recording exceeds 8 MiB')
  let parsed: unknown
  try { parsed = parseStrictJson(text) }
  catch { throw new TypeError('Invalid power-line recording JSON') }
  return validateFlightObject(parsed, 'wire')
}

export interface PowerLinePixel { conductorId: string, alongM: number, missM: number }
/**
 * Which conductors a recorded pixel can belong to, nearest match first. It uses the estimated camera
 * pose and the declared line in still air, so navigation error and wind swing show up as `missM`.
 */
export function locatePowerLinePixel(flight: PowerLineFlight, captureId: string, pixel: readonly [number, number]): PowerLinePixel[] {
  const capture = flight.captures.find(c => c.id === captureId), [x, y] = pixel
  if (!capture) failPowerLineFlight('unknown capture')
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || y < 0 || x >= capture.width || y >= capture.height || capture.thermalCentiKelvin[y * capture.width + x] === 0) failPowerLineFlight('pixel is background or outside the image')
  const geometry = createPowerLineGeometry(flight.config.line), focalPx = flight.config.line.camera.focalPx, camera = lineCamera(capture.positionM, capture.yawRad, capture.pitchRad, focalPx), aroundM = geometry.toSpan(capture.positionM).x
  return geometry.conductors.flatMap((k) => {
    const hit = columnCrossing(geometry, k, 0, camera, x + .5, aroundM, focalPx)
    return hit ? [{ conductorId: k.id, alongM: hit.alongM, missM: Math.abs(hit.y - y - .5) * hit.depth / focalPx, depth: hit.depth }] : []
  }).filter(c => c.missM <= flight.config.line.clearance.positionBoundM).sort((a, b) => a.missM - b.missM || a.depth - b.depth).map(({ depth: _, ...candidate }) => candidate)
}

export interface PowerLineReviewInput {
  id: string
  captureId: string
  conductorId: string
  reviewerId: string
  reviewedAt: string
  decision: 'suspected-defect' | 'no-defect-observed' | 'needs-follow-up'
  modality: 'visible' | 'thermal'
  pixel: [number, number]
  note: string
}
export interface PowerLineReview extends PowerLineReviewInput {
  version: 1
  visitId: string
  lineId: string
  captureSha256: string
  alongM: number
  missM: number
  identityAuthenticated: false
  physicalDefectVerified: false
}
async function captureDigest(flight: PowerLineFlight, capture: PowerLineCapture, cache?: Map<string, Promise<string>>) {
  const existing = cache?.get(capture.id)
  if (existing) return existing
  const promise = (async () => {
    const { rgba, thermalCentiKelvin, ...metadata } = capture
    const header = new TextEncoder().encode(`${JSON.stringify({ version: 1, encoding: 'power-line-metadata-then-rgba-then-uint16le', visitId: flight.visitId, config: flight.config, metadata })}\n`)
    const bytes = new Uint8Array(header.length + rgba.length + thermalCentiKelvin.length * 2)
    bytes.set(header); bytes.set(rgba, header.length); bytes.set(thermalBytes(thermalCentiKelvin), header.length + rgba.length)
    return sha256HexWeb(bytes)
  })()
  cache?.set(capture.id, promise)
  return promise
}
async function buildPowerLineReview(verifiedFlight: PowerLineFlight, captured: Record<string, unknown>, digestCache?: Map<string, Promise<string>>): Promise<PowerLineReview> {
  const named = (v: unknown): v is string => typeof v === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(v)
  const { id, captureId, conductorId, reviewerId, reviewedAt, decision, modality, pixel, note } = captured
  if (!named(id) || !named(reviewerId) || typeof captureId !== 'string' || captureId.length > 64 || typeof conductorId !== 'string' || conductorId.length > 64) failPowerLineFlight('review')
  if (decision !== 'suspected-defect' && decision !== 'no-defect-observed' && decision !== 'needs-follow-up') failPowerLineFlight('review')
  if (modality !== 'visible' && modality !== 'thermal') failPowerLineFlight('review')
  if (typeof note !== 'string' || note.trim().length < 1 || note.length > 1000 || /[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/.test(note)) failPowerLineFlight('review')
  if (!Array.isArray(pixel) || Object.getPrototypeOf(pixel) !== Array.prototype || pixel.length !== 2) failPowerLineFlight('review')
  const d0 = Object.getOwnPropertyDescriptor(pixel, 0), d1 = Object.getOwnPropertyDescriptor(pixel, 1)
  if (!d0 || !d1 || !Object.hasOwn(d0, 'value') || !Object.hasOwn(d1, 'value') || !Number.isInteger(d0.value) || !Number.isInteger(d1.value)) failPowerLineFlight('review')
  if (typeof reviewedAt !== 'string' || reviewedAt.length > 64 || !Number.isFinite(Date.parse(reviewedAt)) || new Date(reviewedAt).toISOString() !== reviewedAt) failPowerLineFlight('review time')
  const pixelCopy: [number, number] = [d0.value as number, d1.value as number]
  const match = locatePowerLinePixel(verifiedFlight, captureId, pixelCopy).find(c => c.conductorId === conductorId)
  if (!match) failPowerLineFlight('the named conductor is not at that pixel')
  const capture = verifiedFlight.captures.find(c => c.id === captureId)!
  return { version: 1, id, captureId, conductorId, reviewerId, reviewedAt, decision, modality, pixel: pixelCopy, note, visitId: verifiedFlight.visitId, lineId: verifiedFlight.config.line.id, captureSha256: await captureDigest(verifiedFlight, capture, digestCache), alongM: match.alongM, missM: match.missM, identityAuthenticated: false, physicalDefectVerified: false }
}

/** A person's own judgement about one pixel, tied to the exact image bytes. The person names the conductor. */
export async function createPowerLineReview(flight: PowerLineFlight, input: PowerLineReviewInput): Promise<PowerLineReview> {
  const verifiedFlight = validatePowerLineFlight(flight)
  const captured = expectPlainRecord(input, reviewInputKeyList, () => failPowerLineFlight('review'))
  return buildPowerLineReview(verifiedFlight, captured)
}

/** Snapshot a stored review synchronously so later awaits cannot observe caller mutations. */
export function snapshotStoredPowerLineReview(input: unknown): Record<string, unknown> {
  const captured = expectPlainRecord(input, reviewStoredKeyList, () => failPowerLineFlight('review'))
  const pixel = captured.pixel
  if (!Array.isArray(pixel) || Object.getPrototypeOf(pixel) !== Array.prototype || pixel.length !== 2) failPowerLineFlight('review')
  const d0 = Object.getOwnPropertyDescriptor(pixel, 0), d1 = Object.getOwnPropertyDescriptor(pixel, 1)
  if (!d0 || !d1 || !Object.hasOwn(d0, 'value') || !Object.hasOwn(d1, 'value') || !Number.isInteger(d0.value) || !Number.isInteger(d1.value)) failPowerLineFlight('review')
  return { ...captured, pixel: [d0.value as number, d1.value as number] }
}

/** Validate a batch of synchronously captured reviews against an already-verified flight, caching capture digests. */
export async function validatePowerLineReviewsForVerifiedFlight(verifiedFlight: PowerLineFlight, snapshots: readonly Record<string, unknown>[]): Promise<PowerLineReview[]> {
  const digestCache = new Map<string, Promise<string>>()
  const reviews: PowerLineReview[] = []
  for (const captured of snapshots) {
    const review = await buildPowerLineReview(verifiedFlight, captured, digestCache)
    if (Object.entries(review).some(([key, value]) => !same(value, captured[key]))) failPowerLineFlight('review does not belong to this recording')
    if (reviews.some(r => r.id === review.id)) throw new TypeError('Duplicate power-line review identity')
    reviews.push(review)
  }
  return reviews
}

/** Accept a retained review only if this recording still produces it exactly. */
export async function validatePowerLineReview(flight: PowerLineFlight, input: unknown): Promise<PowerLineReview> {
  const verifiedFlight = validatePowerLineFlight(flight)
  const captured = snapshotStoredPowerLineReview(input)
  const review = await buildPowerLineReview(verifiedFlight, captured)
  if (Object.entries(review).some(([key, value]) => !same(value, captured[key]))) failPowerLineFlight('review does not belong to this recording')
  return review
}

/** Whether two visits photographed each station closely enough to compare by eye. It never judges change. */
export function comparePowerLineVisits(beforeInput: PowerLineFlight, afterInput: PowerLineFlight) {
  const before = validatePowerLineFlight(beforeInput), after = validatePowerLineFlight(afterInput)
  // Wind may differ between visits. The line, stations and camera may not.
  const fixed = (f: PowerLineFlight) => { const { wind: _, ...line } = f.config.line; return JSON.stringify([line, f.config.exposureTimeUs]) }
  if (before.visitId === after.visitId || fixed(before) !== fixed(after)) failPowerLineFlight('visits are the same or use a different line, route or camera')
  const pairs = before.plan.stations.map((s) => {
    const a = before.captures.find(c => c.stationId === s.id), b = after.captures.find(c => c.stationId === s.id)
    if (!a || !b) return { stationId: s.id, comparable: false, reasons: ['missing-capture'], cameraOffsetM: null, viewAngleRad: null, gsdRatio: null }
    const cameraOffsetM = lineDistance(a.positionM, b.positionM)
    const fa: [number, number, number] = [Math.cos(a.pitchRad) * Math.cos(a.yawRad), Math.cos(a.pitchRad) * Math.sin(a.yawRad), -Math.sin(a.pitchRad)]
    const fb: [number, number, number] = [Math.cos(b.pitchRad) * Math.cos(b.yawRad), Math.cos(b.pitchRad) * Math.sin(b.yawRad), -Math.sin(b.pitchRad)]
    const viewAngleRad = Math.acos(Math.max(-1, Math.min(1, fa[0] * fb[0] + fa[1] * fb[1] + fa[2] * fb[2])))
    const minGsdM = Math.min(a.quality.gsdM, b.quality.gsdM)
    const gsdRatio = minGsdM > 0 ? Math.max(a.quality.gsdM, b.quality.gsdM) / minGsdM : Infinity
    const reasons: string[] = []
    if (!a.quality.qualified || !b.quality.qualified) reasons.push('unqualified-capture')
    if (cameraOffsetM > .7) reasons.push('camera-offset')
    if (viewAngleRad > .1) reasons.push('view-angle')
    if (!Number.isFinite(gsdRatio) || gsdRatio > 1.15) reasons.push('gsd-ratio')
    return { stationId: s.id, comparable: reasons.length === 0, reasons, cameraOffsetM, viewAngleRad, gsdRatio }
  })
  return { version: 1 as const, lineId: before.config.line.id, beforeVisitId: before.visitId, afterVisitId: after.visitId, comparable: pairs.every(p => p.comparable), pairs, defectChangeDetermined: false as const }
}
