import { dirname } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import { id, int, record } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import { fullStill } from '../payloads/types'
import { parseJsonSafe } from '../shared/browser-files'
import { collectGarbageIfAvailable } from '../shared/gc'
import { createMarkerScanner } from './coded-survey'
import { markerAnnotations, scoreMarkers, summarizeMarkers } from './marker-annotations'
import { fullStillLens, verifyFullStill } from './full-still'

function invalidVisit(): never { throw new TypeError('Invalid full still visit') }
function check(value: unknown): asserts value {
  if (!value) invalidVisit()
}

function digest(value: unknown) {
  check(typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))
  return value
}

function parseVisitPlan(text: string, sha256: string, archive: boolean) {
  check(pestHash(text) === digest(sha256))
  const plan = record(parseJsonSafe(text, invalidVisit), 'profile frames')
  const capturesOnly = archive && plan.profile === 'imx500-visit-v1'
  check((capturesOnly || plan.profile === 'field-6-visit-v1') && Array.isArray(plan.frames) && plan.frames.length > 0 && plan.frames.length <= 640)
  const names = new Set<string>(), manifests = new Set<string>()
  return plan.frames.map((item) => {
    const row = record(item, capturesOnly ? 'directory manifestSha256' : 'directory manifestSha256 expected')
    const directory = id(row.directory), manifestSha256 = digest(row.manifestSha256)
    check(!names.has(directory) && !manifests.has(manifestSha256))
    names.add(directory)
    manifests.add(manifestSha256)
    if (capturesOnly) return { directory, manifestSha256, expected: [] }
    check(Array.isArray(row.expected) && row.expected.length <= 132)
    const expected = row.expected.map(code => int(code, 0, 607))
    check(new Set(expected).size === expected.length)
    return { directory, manifestSha256, expected }
  })
}

export function markerVisitPlan(text: string, sha256: string) {
  return parseVisitPlan(text, sha256, false)
}

export function archiveVisitPlan(text: string, sha256: string) {
  return parseVisitPlan(text, sha256, true).map(({ directory, manifestSha256 }) => ({ directory, manifestSha256 }))
}

const textFile = (path: string, maxBytes = 65536) => readMissionFile(path, { maxBytes, preserveBom: true })

async function reviewFrame(root: string, frame: ReturnType<typeof markerVisitPlan>[number], scanner: ReturnType<typeof createMarkerScanner>, lens: ReturnType<typeof fullStillLens>) {
  const { data, metadata } = await verifyFullStill(root, frame, lens)
  const scan = scanner.scan({ width: fullStill.width, height: fullStill.height, data })
  const missing = scan.status === 'overloaded' ? null : frame.expected.filter(code => !scan.readings.some(reading => reading.code === code))
  const unexpected = [...new Set(scan.readings.map(r => r.code).filter(code => !frame.expected.includes(code)))]
  const discrepancy = !missing || scan.duplicates.length > 0 || missing.length > 0 || unexpected.length > 0
  return { ...frame, ...metadata, ...scan, missing, unexpected, discrepancy }
}

// Separate still sessions have independent clocks. Never infer a route,
// exposure order, survey correspondence or cadence from the review order.
export async function reviewMarkerVisit(path: string, sha256: string, output: string, annotationsPath?: string) {
  const text = await textFile(path, 1024 * 1024)
  const plan = markerVisitPlan(text, sha256)
  const annotations = annotationsPath === undefined ? undefined : await textFile(annotationsPath, 8 * 1024 * 1024)
  const reference = annotations === undefined ? undefined : markerAnnotations(annotations, plan)
  const scores: ReturnType<typeof scoreMarkers>[] = []
  const scanner = createMarkerScanner(fullStill.width, fullStill.height, 'field-6-v1')
  const requests = new Set<string>(), lens = fullStillLens()
  const frames = []
  let sourceBytes = 0, readings = 0, discrepancies = 0
  for (const frame of plan) {
    const row = await reviewFrame(dirname(path), frame, scanner, lens)
    check(!requests.has(row.requestId) && (!frames.length || frames[0]!.calibrationSha256 === row.calibrationSha256))
    requests.add(row.requestId)
    sourceBytes += row.sourceBytes
    readings += row.readings.length
    // Reserve room for all metadata and diagnostics in the completion manifest.
    check(readings <= 65536)
    if (reference) {
      const score = scoreMarkers(reference.frames[frames.length]!, row)
      scores.push(score)
      if (!score.scored || score.missed.length || score.unmatchedReadings) row.discrepancy = true
    }
    if (row.discrepancy) discrepancies++
    frames.push(reference ? { ...row, score: scores.at(-1) } : row)
    // Drop the large decoded rasters before allocating for the next capture.
    collectGarbageIfAvailable()
  }
  const report = { kind: 'field-6-visit-review-v1', planSha256: sha256, count: frames.length, sourceBytes, readings,
    ...(reference ? { comparison: summarizeMarkers(reference.sourceSha256, scores) } : {}),
    discrepancies, scannerScratchBytes: scanner.scratchBytes, registrationAllowed: false, physicalAccuracyVerified: false,
    georeferenced: false, physicalFlightEnabled: false }
  const manifest = JSON.stringify({ ...report, frames }) + '\n'
  const entries = [{ path: 'plan.json', contents: text }]
  if (annotations !== undefined) entries.push({ path: 'annotations.json', contents: annotations })
  const files = await writeCompletedArtifact(output, entries, manifest)
  return { ...report, ...files, manifestSha256: pestHash(manifest) }
}
