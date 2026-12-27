import { lstat, opendir } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { parseJsonSafe } from '../shared/browser-files'
import { isPlainRecord } from '../shared/plain-data'
import { collectGarbageIfAvailable } from '../shared/gc'
import { int } from '../agriculture/patrol-input'
import { piBoard, piMeasurements, piSeriesMonitor } from '../agriculture/pi-health'
import { memoryReading } from '../agriculture/pi-memory'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import type { PayloadCaptureResult } from '../payloads/capture'
import { validateCameraDescriptor, validateCaptureAck, validateCaptureCommand } from '../payloads/capture'
import { matchesCorrection, prepareStillCorrection } from '../payloads/rectify'
import { seriesCapacity } from '../payloads/series-budget'
import { payloadLimits } from '../payloads/types'
import { checkPng, readBytes } from './photo'
import type { createSurveyCampaign } from './planner'

function requireMatch(ok: boolean): asserts ok {
  if (!ok) throw new TypeError('Invalid bench series')
}

function invalidBenchSeries(): never { throw new TypeError('Invalid bench series') }

async function expectEntries(dir: string, allowed: ReadonlyMap<string, 'file' | 'dir'>) {
  const seen = new Set<string>()
  const handle = await opendir(dir)
  for await (const entry of handle) {
    if (entry.isSymbolicLink()) invalidBenchSeries()
    const expected = allowed.get(entry.name)
    if (!expected || seen.has(entry.name)) invalidBenchSeries()
    if (expected === 'file' ? !entry.isFile() : !entry.isDirectory()) invalidBenchSeries()
    seen.add(entry.name)
  }
  if (seen.size !== allowed.size) invalidBenchSeries()
}

const read = (path: string, maxBytes: number) => readMissionFile(path, { preserveBom: true, maxBytes })

export interface CheckedFrame {
  name: string
  requestId: string
  manifestSha256: string
  imageSha256: string
  capturedAtMs: number
  uncertaintyMs: number
}

/** Local, unsigned bench data. Require the externally retained index digest. */
export async function verifyBenchSeries(directory: string, digest: string, reproduceImages = false) {
  requireMatch(!!directory && /^[a-f0-9]{64}$/.test(digest))
  const indexDir = join(directory, 'index')
  const dirBefore = await lstat(directory), indexBefore = await lstat(indexDir)
  requireMatch(!dirBefore.isSymbolicLink() && dirBefore.isDirectory() && !indexBefore.isSymbolicLink() && indexBefore.isDirectory())
  await expectEntries(indexDir, new Map([['manifest.json', 'file']]))
  const frames: CheckedFrame[] = []
  let correction: ReturnType<typeof prepareStillCorrection> | undefined
  const source = await read(join(directory, 'index/manifest.json'), 1024 * 1024)
  requireMatch(pestHash(source) === digest)
  const index = parseJsonSafe(source, invalidBenchSeries)
  requireMatch(isPlainRecord(index) && isPlainRecord(index.storage))
  const storage = seriesCapacity({ profile: index.storage.profile as string, perSeriesMiB: index.storage.perSeriesMiB as number, maxCycleMs: index.storage.maxCycleMs as number })
  const count = int(index.count, 2, storage.photoLimit)
  const rootAllowed = new Map<string, 'file' | 'dir'>([['index', 'dir']])
  for (let s = 1; s <= count; s++) rootAllowed.set('frame-' + String(s).padStart(3, '0'), 'dir')
  await expectEntries(directory, rootAllowed)
  const frameAllowed = new Map<string, 'file' | 'dir'>([
    ['manifest.json', 'file'],
    ['capture.json', 'file'],
    ['calibration.json', 'file'],
    ['capture.jpg', 'file'],
    ['image.png', 'file'],
  ])
  requireMatch(isDeepStrictEqual(index.storage, storage) && index.budgetBytes === storage.indexBytes + count * storage.frameBytes
    && index.physicalFlightEnabled === false && index.georeferenced === false && index.physicalAccuracyVerified === false
    && Array.isArray(index.frames) && index.frames.length === count)

  let firstLatestMs = 0, lastEarliestMs = 0
  let last: PayloadCaptureResult | undefined
  let calibrationSha256 = '', frameTotal = 0, maxCycleMs = 0, maxExposureGapMs = 0, maxRequestIntervalMs = 0
  let maxExposureUs = 0, maxFirstRowDelayMs = 0, lastCycleMs = 0
  for (let sequence = 1; sequence <= count; sequence++) {
    const row = index.frames[sequence - 1]
    const name = 'frame-' + String(sequence).padStart(3, '0')
    requireMatch(isPlainRecord(row) && row.name === name && row.sequence === sequence)
    const root = join(directory, name)
    const frameBefore = await lstat(root)
    requireMatch(!frameBefore.isSymbolicLink() && frameBefore.isDirectory())
    await expectEntries(root, frameAllowed)
    const metadata = await read(join(root, 'manifest.json'), 65536)
    requireMatch(row.manifestSha256 === pestHash(metadata))
    const manifest = parseJsonSafe(metadata, invalidBenchSeries)
    requireMatch(isPlainRecord(manifest))
    const raw = await read(join(root, 'capture.json'), 65536)
    const calibration = await read(join(root, 'calibration.json'), 512 * 1024)
    const jpeg = await readBytes(join(root, 'capture.jpg'), payloadLimits.maxImageBytes, 16)
    const png = await readBytes(join(root, 'image.png'), storage.frameBytes, 33)
    const frameAfter = await lstat(root)
    requireMatch(!frameAfter.isSymbolicLink() && frameAfter.isDirectory() && frameAfter.dev === frameBefore.dev && frameAfter.ino === frameBefore.ino)
    const bytes = jpeg.length + png.length + Buffer.byteLength(raw) + Buffer.byteLength(metadata) + Buffer.byteLength(calibration)
    requireMatch(row.bytes === bytes && bytes <= storage.frameBytes && manifest.profile === 'brown5-nearest-v1'
      && manifest.width === 640 && manifest.height === 480 && manifest.georeferenced === false && manifest.physicalAccuracyVerified === false
      && manifest.captureSha256 === pestHash(raw) && manifest.jpegSha256 === pestHash(jpeg)
      && manifest.imageSha256 === pestHash(png) && manifest.calibrationSha256 === pestHash(calibration))
    requireMatch(png.readUInt32BE(16) === 640 && png.readUInt32BE(20) === 480)
    if (!reproduceImages) checkPng(png)
    frameTotal += bytes
    const parsedCapture = parseJsonSafe(raw, invalidBenchSeries)
    requireMatch(isPlainRecord(parsedCapture) && isPlainRecord(parsedCapture.command) && isPlainRecord(parsedCapture.camera))
    const capture = parsedCapture as unknown as PayloadCaptureResult
    const { command, camera, capturedAtMs, clockUncertaintyMs, receivedAtMs, acknowledgedAtMs, exposureTimeUs } = capture
    validateCameraDescriptor(camera)
    if (!last) {
      correction = prepareStillCorrection(calibration)
      correction.check(camera)
      calibrationSha256 = manifest.calibrationSha256
    }
    else requireMatch(manifest.calibrationSha256 === calibrationSha256 && isDeepStrictEqual(camera, last.camera))
    validateCaptureCommand(command, camera, command.issuedAtMs)
    validateCaptureAck({ ...command, deviceId: camera.deviceId, evidence: camera.evidence, capturedAtMs, acknowledgedAtMs,
      clockUncertaintyMs, timestampReference: capture.timestampReference, sensorTimingCalibrated: capture.sensorTimingCalibrated,
      exposureTimeUs, width: camera.width, height: camera.height, jpeg }, command, camera, receivedAtMs)
    requireMatch(capture.version === 1 && capture.physicalFlightEnabled === false && capture.sha256 === manifest.jpegSha256
      && capture.byteLength === jpeg.length && capture.requestId === camera.sessionId + ':' + sequence && capture.requestId === manifest.requestId
      && command.sequence === sequence && row.capturedAtMs === capturedAtMs && row.uncertaintyMs === clockUncertaintyMs
      && typeof row.cycleMs === 'number' && Number.isFinite(row.cycleMs) && row.cycleMs >= receivedAtMs - command.issuedAtMs && row.cycleMs <= storage.maxCycleMs)
    const rowCycleMs = row.cycleMs as number
    if (reproduceImages) {
      requireMatch(!!correction)
      const replay = await correction.render({ ...capture, jpeg })
      requireMatch(matchesCorrection(replay, manifest, png))
    }
    frames.push({ name, requestId: capture.requestId, manifestSha256: row.manifestSha256,
      imageSha256: manifest.imageSha256, capturedAtMs, uncertaintyMs: clockUncertaintyMs })
    if (!last) firstLatestMs = capturedAtMs + clockUncertaintyMs
    lastEarliestMs = capturedAtMs - clockUncertaintyMs
    const gap = last ? capturedAtMs - last.capturedAtMs + last.clockUncertaintyMs + clockUncertaintyMs : 0
    requireMatch(row.gapMs === gap && gap <= storage.maxCycleMs)
    if (last) {
      const interval = command.issuedAtMs - last.command.issuedAtMs
      requireMatch(interval >= lastCycleMs && capturedAtMs > last.capturedAtMs)
      maxRequestIntervalMs = Math.max(maxRequestIntervalMs, interval)
    }
    maxFirstRowDelayMs = Math.max(maxFirstRowDelayMs, capturedAtMs - command.issuedAtMs + clockUncertaintyMs)
    maxExposureUs = Math.max(maxExposureUs, exposureTimeUs)
    maxExposureGapMs = Math.max(maxExposureGapMs, gap)
    maxCycleMs = Math.max(maxCycleMs, rowCycleMs)
    lastCycleMs = rowCycleMs
    last = capture
    if (reproduceImages || sequence % 16 === 0) collectGarbageIfAvailable()
  }
  const dirAfter = await lstat(directory), indexAfter = await lstat(indexDir)
  requireMatch(!dirAfter.isSymbolicLink() && dirAfter.isDirectory() && dirAfter.dev === dirBefore.dev && dirAfter.ino === dirBefore.ino
    && !indexAfter.isSymbolicLink() && indexAfter.isDirectory() && indexAfter.dev === indexBefore.dev && indexAfter.ino === indexBefore.ino)
  requireMatch(index.frameTotal === frameTotal && index.maxCycleMs === maxCycleMs && index.maxExposureGapMs === maxExposureGapMs)
  const health = index.piHealth as ReturnType<ReturnType<typeof piSeriesMonitor>['finish']> | undefined
  verifySeriesHealth(health, count)
  return { frames, count, calibrationSha256, health, lastEarliestMs, firstLatestMs, maxCycleMs,
    maxRequestIntervalMs, maxExposureGapMs, maxExposureUs, maxFirstRowDelayMs }
}

export function verifySeriesHealth(health: ReturnType<ReturnType<typeof piSeriesMonitor>['finish']> | undefined, count: number) {
  if (health !== undefined) {
    requireMatch(isPlainRecord(health))
    const withMemory = health.kind === 'pi5-series-snapshots-v2'
    requireMatch((withMemory || health.kind === 'pi5-series-snapshots-v1') && Array.isArray(health.samples) && health.samples.length === count + 1)
    requireMatch(typeof health.kernel === 'string' && !!health.kernel)
    let elapsed = 0, cursor = 0
    const monitor = piSeriesMonitor(piBoard(health.model), () => {
      const sample = health.samples[cursor++]
      requireMatch(isPlainRecord(sample) && Number.isFinite(sample.elapsedMs))
      elapsed = sample.elapsedMs as number
      const firmware = piMeasurements(sample.mask as number, sample.socCelsius as number, sample.externalVolts as number)
      return withMemory ? { ...firmware, memory: memoryReading(sample.memory as Parameters<typeof memoryReading>[0]) } : firmware
    }, () => elapsed)
    for (let i = 0; i <= count; i++) monitor.sample(i)
    requireMatch(isDeepStrictEqual(health, { ...monitor.finish(count), kernel: health.kernel }))
  }
}

export async function compareBenchSeries(campaign: ReturnType<typeof createSurveyCampaign>, directory: string, digest: string) {
  const budget = campaign.series
  requireMatch(!!budget)
  const { count, calibrationSha256, health, lastEarliestMs, firstLatestMs, maxCycleMs, maxRequestIntervalMs,
    maxExposureGapMs, maxExposureUs, maxFirstRowDelayMs } = await verifyBenchSeries(directory, digest)
  const requiredFrames = Math.max(...campaign.flights.map(f => f.estimatedPhotos))
  // An unpaced throughput run can meet the frame count long before a sortie would end.
  const exposureSpanLowerBoundMs = Math.max(0, lastEarliestMs - firstLatestMs)
  const longestFlightMs = Math.max(...campaign.flights.map(f => f.estimatedSeconds)) * 1000
  const duration = { exposureSpanLowerBoundMs, longestFlightMs,
    shortfallMs: Math.max(0, longestFlightMs - exposureSpanLowerBoundMs), enduranceVerified: false }
  const shortestIntervalMs = Math.min(campaign.spacingM * 1000 / campaign.config.speedMps, campaign.replay?.minIntervalMs ?? Infinity)
  const observedMs = Math.max(maxRequestIntervalMs, maxCycleMs, maxExposureGapMs)
  const concerns = []
  if (count < requiredFrames) concerns.push('short-series')
  if (observedMs > budget.maxCycleMs) concerns.push('over-cycle-budget')
  if (maxExposureUs > campaign.config.exposureTimeUs) concerns.push('long-exposure')
  if (!health) concerns.push('missing-pi-health')
  else if (health.reviewRequired) concerns.push('firmware-warning')
  const memorySummary = health && 'memorySummary' in health ? health.memorySummary : null
  return { manifestSha256: digest, duration, memorySummary, calibrationSha256, count, requiredFrames, maxCycleMs, maxRequestIntervalMs, maxExposureGapMs,
    shortestIntervalMs, intervalMarginMs: shortestIntervalMs - observedMs, maxExposureUs, maxFirstRowDelayMs,
    firstRowTravelAtPlannedSpeedM: maxFirstRowDelayMs * campaign.config.speedMps / 1000, concerns,
    hardwareIdentityVerified: false, physicalTimingVerified: false, surveyCalibrationVerified: false }
}
