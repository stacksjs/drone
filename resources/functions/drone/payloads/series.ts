import { mkdir, statfs } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { writeCompletedArtifact } from '../../artifacts/completed-directory'
import type { piSeriesMonitor, piSeriesMonitorAsync } from '../agriculture/pi-health'
import { pestHash } from '../agriculture/pests'
import { payloadJson } from './bench'
import type { createPayloadCaptureSession } from './capture'
import type { prepareStillCorrection } from './rectify'
import { seriesCapacity } from './series-budget'

type Session = ReturnType<typeof createPayloadCaptureSession>
type Correction = ReturnType<typeof prepareStillCorrection>

async function space(path: string, required: number) {
  const fs = await statfs(path)
  const available = fs.bavail * (fs.frsize || fs.bsize)
  if (!Number.isFinite(available) || available < required) throw new RangeError('Insufficient space for series')
}

/** Bench throughput measurement. One acknowledged exposure is synced before the next trigger. */
export async function captureStillSeries(session: Session, correction: Correction, directory: string, input: unknown, count: number, monitor?: ReturnType<typeof piSeriesMonitor> | ReturnType<typeof piSeriesMonitorAsync>, now: () => number = () => performance.now()) {
  try {
    const storage = seriesCapacity(input), root = resolve(directory)
    if (!Number.isSafeInteger(count) || count < 2 || count > storage.photoLimit) throw new RangeError('Invalid series count or capacity')
    const camera = session.describe()
    if (camera.width !== 640 || camera.height !== 480) throw new RangeError('Series requires the 640 by 480 preview')
    correction.check(camera)
    const budgetBytes = storage.indexBytes + count * storage.frameBytes
    await space(dirname(root), budgetBytes)
    await mkdir(root, { mode: 0o700 })
    const frames: { name: string, sequence: number, bytes: number, manifestSha256: string, capturedAtMs: number, uncertaintyMs: number, cycleMs: number, gapMs: number }[] = []
    let frameTotal = 0, maxCycleMs = 0, maxExposureGapMs = 0
    await monitor?.sample(0)
    for (let sequence = 1; sequence <= count; sequence++) {
      await space(root, storage.indexBytes + (count - sequence + 1) * storage.frameBytes)
      const previous = frames.at(-1)
      if (previous && now() - previous.capturedAtMs >= storage.maxCycleMs)
        throw new RangeError('Series stalled before next exposure')
      const capture = await session.capture()
      if (capture.command.sequence !== sequence) throw new TypeError('Series requires a new capture session')
      const { manifest, png } = await correction.render(capture)
      const captureJson = payloadJson(capture) + '\n', manifestJson = JSON.stringify(manifest) + '\n'
      const bytes = capture.byteLength + png.length + Buffer.byteLength(captureJson) + Buffer.byteLength(correction.text) + Buffer.byteLength(manifestJson)
      if (bytes > storage.frameBytes) throw new RangeError('Series frame exceeds byte budget')
      const name = 'frame-' + String(sequence).padStart(3, '0')
      await writeCompletedArtifact(join(root, name), [
        { path: 'capture.jpg', contents: capture.jpeg }, { path: 'capture.json', contents: captureJson },
        { path: 'calibration.json', contents: correction.text }, { path: 'image.png', contents: png },
      ], manifestJson, { owned: true })
      await monitor?.sample(sequence)
      const cycleMs = now() - capture.command.issuedAtMs
      const gapMs = previous ? capture.capturedAtMs - previous.capturedAtMs + previous.uncertaintyMs + capture.clockUncertaintyMs : 0
      if (!(cycleMs >= 0 && cycleMs <= storage.maxCycleMs && gapMs <= storage.maxCycleMs)
        || previous && capture.capturedAtMs <= previous.capturedAtMs) throw new RangeError('Series timing exceeded or regressed')
      maxCycleMs = Math.max(maxCycleMs, cycleMs)
      maxExposureGapMs = Math.max(maxExposureGapMs, gapMs)
      frameTotal += bytes
      frames.push({ name, sequence, bytes, manifestSha256: pestHash(manifestJson), capturedAtMs: capture.capturedAtMs,
        uncertaintyMs: capture.clockUncertaintyMs, cycleMs, gapMs })
    }
    session.close()
    const summary = { storage, count, budgetBytes, frameTotal, maxCycleMs, maxExposureGapMs,
      piHealth: monitor?.finish(count), physicalFlightEnabled: false, georeferenced: false, physicalAccuracyVerified: false }
    const index = JSON.stringify({ ...summary, frames }) + '\n'
    const indexBytes = Buffer.byteLength(index)
    if (indexBytes > storage.indexBytes) throw new RangeError('Series index exceeds budget')
    const files = await writeCompletedArtifact(join(root, 'index'), [], index)
    return { ...summary, bytes: frameTotal + indexBytes, manifest: files.manifest, manifestSha256: pestHash(index) }
  }
  finally { session.close() }
}
