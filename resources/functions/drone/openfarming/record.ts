import type { CameraSource, CameraSourceCallbacks } from '../camera/imx500'
import type { GeodeticOrigin } from '../estimation/frames'
import type { Telemetry } from '../types'
import type { FlightRecorder } from './recorder'
import { Buffer } from 'node:buffer'
import { setTimeout as delay } from 'node:timers/promises'
import { assertRecordingAvailable, startFlightRecording } from './recorder'

const sampleEveryMs = 250
/** Heartbeat, position and battery arrive about once a second, and a sample is as old as the oldest of them. */
const freshWithinMs = 5000
/** A link that says nothing for this long has ended the flight as far as anyone can tell. */
const silentAfterMs = 60_000

/**
 * Watch one flight: wait until the vehicle is armed, record until it is
 * disarmed, and leave the recording on disk. It reads telemetry and camera and
 * sends neither of them anything. A camera that fails costs the pictures, not
 * the track.
 */
export async function recordFlight(options: {
  root: string
  missionId: number
  origin: GeodeticOrigin
  read: () => Telemetry | undefined
  camera?: (callbacks: CameraSourceCallbacks) => CameraSource
  signal: AbortSignal
  nowMs?: () => number
  wait?: (ms: number, signal: AbortSignal) => Promise<unknown>
}): Promise<{ directory: string, points: number, pictures: number, camera: 'none' | 'recorded' | 'failed' } | null> {
  const nowMs = options.nowMs ?? (() => performance.now())
  const wait = options.wait ?? ((ms, signal) => delay(ms, undefined, { signal }).catch(() => undefined))
  let recorder: FlightRecorder | undefined
  let source: CameraSource | undefined
  let camera: 'none' | 'recorded' | 'failed' = options.camera ? 'recorded' : 'none'
  let heardMs = nowMs()
  // Refuse at launch, while someone is still there to read it.
  assertRecordingAvailable(options.root, options.missionId)
  try {
    while (!options.signal.aborted) {
      const sample = options.read()
      if (sample && nowMs() - sample.receivedAtMs < freshWithinMs) {
        heardMs = nowMs()
        if (sample.armed && !recorder) {
          recorder = startFlightRecording({ root: options.root, missionId: options.missionId, origin: options.origin, nowMs })
          const active = recorder
          try {
            source = options.camera?.({
              onFrame(frame, image) {
                if (!image || camera === 'failed') return
                try {
                  active.picture(new Uint8Array(Buffer.from(image.slice(image.indexOf(',') + 1), 'base64')), frame.capturedAtMs)
                }
                catch {
                  camera = 'failed'
                  try { source?.close() } catch {}
                }
              },
              onError() { camera = 'failed' },
            })
          }
          catch { camera = 'failed' }
        }
        if (recorder && !sample.armed) break
        recorder?.telemetry(sample)
      }
      else if (recorder && nowMs() - heardMs > silentAfterMs) { break }
      await wait(sampleEveryMs, options.signal)
    }
  }
  finally {
    source?.close()
  }
  return recorder ? { directory: recorder.directory, ...recorder.finish(), camera } : null
}
