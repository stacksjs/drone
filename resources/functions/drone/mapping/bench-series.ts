import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { int } from '../agriculture/patrol-input'
import { piBoard, piMeasurements, piSeriesMonitor } from '../agriculture/pi-health'
import { memoryReading } from '../agriculture/pi-memory'
import { pestHash } from '../agriculture/pests'
import { readMissionFile } from '../missions/files'
import type { PayloadCaptureResult } from '../payloads/capture'
import { validateCameraDescriptor, validateCaptureAck, validateCaptureCommand } from '../payloads/capture'
import { prepareStillCorrection } from '../payloads/rectify'
import { seriesCapacity } from '../payloads/series-budget'
import { payloadLimits } from '../payloads/types'
import { checkPng, readBytes } from './photo'
import type { createSurveyCampaign } from './planner'

function requireMatch(ok: boolean): asserts ok {
  if (!ok) throw new TypeError('Invalid bench series')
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
  requireMatch((await lstat(directory)).isDirectory() && (await lstat(join(directory, 'index'))).isDirectory())
  const frames: CheckedFrame[] = []
  let correction: ReturnType<typeof prepareStillCorrection> | undefined
  const source = await read(join(directory, 'index/manifest.json'), 1024 * 1024)
  requireMatch(pestHash(source) === digest)
  const index = JSON.parse(source)
  const storage = seriesCapacity({ profile: index.storage.profile, perSeriesMiB: index.storage.perSeriesMiB, maxCycleMs: index.storage.maxCycleMs })
  const count = int(index.count, 2, storage.photoLimit)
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
    requireMatch(row.name === name && row.sequence === sequence)
    const root = join(directory, name)
    requireMatch((await lstat(root)).isDirectory())
    const metadata = await read(join(root, 'manifest.json'), 65536)
    requireMatch(row.manifestSha256 === pestHash(metadata))
    const manifest = JSON.parse(metadata)
    const raw = await read(join(root, 'capture.json'), 65536)
    const calibration = await read(join(root, 'calibration.json'), 512 * 1024)
    const jpeg = await readBytes(join(root, 'capture.jpg'), payloadLimits.maxImageBytes, 16)
    const png = await readBytes(join(root, 'image.png'), storage.frameBytes, 33)
    const bytes = jpeg.length + png.length + Buffer.byteLength(raw) + Buffer.byteLength(metadata) + Buffer.byteLength(calibration)
    requireMatch(row.bytes === bytes && bytes <= storage.frameBytes && manifest.profile === 'brown5-nearest-v1'
      && manifest.width === 640 && manifest.height === 480 && manifest.georeferenced === false && manifest.physicalAccuracyVerified === false
      && manifest.captureSha256 === pestHash(raw) && manifest.jpegSha256 === pestHash(jpeg)
      && manifest.imageSha256 === pestHash(png) && manifest.calibrationSha256 === pestHash(calibration))
    requireMatch(png.readUInt32BE(16) === 640 && png.readUInt32BE(20) === 480)
    checkPng(png)
    frameTotal += bytes
    const capture: PayloadCaptureResult = JSON.parse(raw)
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
      && Number.isFinite(row.cycleMs) && row.cycleMs >= receivedAtMs - command.issuedAtMs && row.cycleMs <= storage.maxCycleMs)
    if (reproduceImages) {
      requireMatch(!!correction)
      const replay = await correction.render({ ...capture, jpeg })
      // Linux and macOS can differ in the last bit of a residual norm.
      // Both runs must pass calibration. Keep all pixels, hashes, counts
      // and other report fields exact, including zero residuals.
      const report = { ...manifest.report }
      for (const key of ['maxErrorM', 'rmsErrorM'] as const) {
        const expected = replay.manifest.report[key], saved = report[key]
        requireMatch(Number.isFinite(saved) && saved >= 0 && Math.abs(saved - expected) <= 2 * Number.EPSILON * expected)
        report[key] = expected
      }
      requireMatch(isDeepStrictEqual(replay.manifest, { ...manifest, report }) && png.equals(replay.png))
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
    maxCycleMs = Math.max(maxCycleMs, row.cycleMs)
    lastCycleMs = row.cycleMs
    last = capture
  }
  requireMatch(index.frameTotal === frameTotal && index.maxCycleMs === maxCycleMs && index.maxExposureGapMs === maxExposureGapMs)
  const health = index.piHealth
  if (health !== undefined) {
    const withMemory = health.kind === 'pi5-series-snapshots-v2'
    requireMatch((withMemory || health.kind === 'pi5-series-snapshots-v1') && Array.isArray(health.samples) && health.samples.length === count + 1)
    requireMatch(typeof health.kernel === 'string' && !!health.kernel)
    let elapsed = 0, cursor = 0
    const monitor = piSeriesMonitor(piBoard(health.model), () => {
      const sample = health.samples[cursor++]
      requireMatch(Number.isFinite(sample.elapsedMs))
      elapsed = sample.elapsedMs
      const firmware = piMeasurements(sample.mask, sample.socCelsius, sample.externalVolts)
      return withMemory ? { ...firmware, memory: memoryReading(sample.memory) } : firmware
    }, () => elapsed)
    for (let i = 0; i <= count; i++) monitor.sample(i)
    requireMatch(isDeepStrictEqual(health, { ...monitor.finish(count), kernel: health.kernel }))
  }
  return { frames, count, calibrationSha256, health, lastEarliestMs, firstLatestMs, maxCycleMs,
    maxRequestIntervalMs, maxExposureGapMs, maxExposureUs, maxFirstRowDelayMs }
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
  return { manifestSha256: digest, duration, memorySummary: health?.memorySummary ?? null, calibrationSha256, count, requiredFrames, maxCycleMs, maxRequestIntervalMs, maxExposureGapMs,
    shortestIntervalMs, intervalMarginMs: shortestIntervalMs - observedMs, maxExposureUs, maxFirstRowDelayMs,
    firstRowTravelAtPlannedSpeedM: maxFirstRowDelayMs * campaign.config.speedMps / 1000, concerns,
    hardwareIdentityVerified: false, physicalTimingVerified: false, surveyCalibrationVerified: false }
}
