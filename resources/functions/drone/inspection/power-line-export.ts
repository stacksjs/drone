import type { PowerLineFlight } from './power-line-flight'
import type { PowerLineReview } from './power-line-evidence'
import { join } from 'node:path'
import { createImageData, encode } from 'ts-images'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { sha256Hex } from '../shared/digest'
import { powerLineRecordingBytes, powerLineRecordingJson, validatePowerLineFlight, validatePowerLineReview } from './power-line-evidence'

const sha256 = sha256Hex
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

/** New private dataset: the recording, its reviews, viewable PNGs, and a manifest published last. */
export async function writePowerLineDataset(directory: string, input: PowerLineFlight, declarations: readonly PowerLineReview[] = []) {
  if (typeof directory !== 'string' || directory.length < 1 || directory.length > 4096 || directory.includes('\0')) throw new TypeError('Invalid power-line export directory')
  if (!Array.isArray(declarations)) throw new TypeError('Power-line reviews must be an array')
  if (declarations.length > 64) throw new RangeError('A power-line dataset holds at most 64 reviews')
  const flight = validatePowerLineFlight(input)
  const recording = powerLineRecordingJson(flight)
  if (Buffer.byteLength(recording, 'utf8') > powerLineRecordingBytes) throw new RangeError('Power-line recording exceeds 8 MiB')
  const reviews: PowerLineReview[] = []
  for (const rawReview of declarations) {
    const validated = await validatePowerLineReview(flight, rawReview)
    if (reviews.some(r => r.id === validated.id)) throw new TypeError('Duplicate power-line review identity')
    reviews.push(validated)
  }
  const entries: { path: string, contents: string | Uint8Array }[] = [{ path: 'recording.json', contents: recording }, { path: 'reviews.json', contents: json(reviews) }]
  for (const capture of flight.captures) {
    const image = createImageData(capture.width, capture.height, { hasAlpha: true, bitDepth: 8 })
    image.data.set(capture.rgba)
    entries.push({ path: `images/${capture.stationId}.png`, contents: await encode(image, 'png') })
  }
  const manifest = json({
    version: 1, kind: 'power-line-inspection-dataset', evidence: flight.evidence, visitId: flight.visitId, lineId: flight.config.line.id, status: flight.status, captures: flight.captures.length, missingStations: flight.missingStations, reviews: reviews.length,
    physicalFlightEnabled: false, physicalInspectionVerified: false, physicalRadiometryVerified: false, contentAuthentication: 'unsigned-content-hashes',
    localFrame: 'LOCAL_NED', thermalEncoding: 'recording.json thermalUint16leBase64: row-major uint16 little-endian centikelvin, zero is background',
    files: entries.map(e => ({ path: e.path, bytes: typeof e.contents === 'string' ? Buffer.byteLength(e.contents) : e.contents.length, sha256: sha256(e.contents) })),
  })
  const output = await writeCompletedArtifact(directory, entries, manifest, { directories: ['images'], owned: true })
  return { ...output, recording: join(output.directory, 'recording.json'), images: flight.captures.length, manifestSha256: sha256(manifest) }
}
