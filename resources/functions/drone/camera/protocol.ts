import type { CameraFrame } from './types'
import { validBox } from './tracker'

/** Decimal text preserves libcamera nanoseconds beyond 2^53. */
export function parseCameraPacket(value: unknown, receivedAtMs: number, bootNs: bigint) {
  if (!value || typeof value !== 'object') throw new TypeError('Invalid camera packet')
  const packet = value as Record<string, unknown>
  const raw = packet.sensorBootNs, counter = packet.inferenceCounter, sequence = packet.sequence
  if (packet.version !== 2 || typeof sequence !== 'number' || !Number.isSafeInteger(sequence) || sequence < 1
    || typeof raw !== 'string' || !/^(0|[1-9][0-9]{0,18})$/.test(raw)
    || typeof counter !== 'number' || !Number.isInteger(counter) || counter < 0 || counter > 255
    || !Number.isFinite(receivedAtMs) || typeof bootNs !== 'bigint'
    || !Array.isArray(packet.detections) || packet.detections.length > 32)
    throw new TypeError('Malformed camera packet')
  const timestamp = BigInt(raw), ageNs = bootNs - timestamp
  if (ageNs < 0n || ageNs > 500000000n) throw new TypeError('Stale or future camera packet')
  const decoded = decodeCameraFrame(packet.detections, packet.jpeg, sequence, receivedAtMs, Number(ageNs) / 1e6)
  return { ...decoded, counter, timestamp }
}

/** A worker restart creates a fresh reader. Terminal errors close the source in imx500.ts. */
export function createCameraPacketReader() {
  let sequence = 0, lastCounter: number | undefined, lastTimestamp = -1n
  return (value: unknown, receivedAtMs: number, bootNs: bigint) => {
    const { frame, image, counter, timestamp } = parseCameraPacket(value, receivedAtMs, bootNs)
    const advance = lastCounter === undefined ? 1 : (counter - lastCounter) & 255
    const shortGap = lastTimestamp >= 0n && timestamp - lastTimestamp < 2_000_000_000n
    if (frame.sequence !== sequence + 1 || timestamp <= lastTimestamp || (shortGap && (advance === 0 || advance >= 128)))
      throw new TypeError('Repeated or reordered inference')
    sequence++
    lastCounter = counter
    lastTimestamp = timestamp
    return { frame, image }
  }
}

function decodeCameraFrame(items: unknown[], jpeg: unknown, sequence: number, receivedAtMs: number, ageMs: number): { frame: CameraFrame, image: string | null } {
  const detections = items.map((input: unknown) => {
    if (!input || typeof input !== 'object') throw new TypeError('Invalid detection')
    const item = input as Record<string, unknown>
    if (item.label !== 'person' || typeof item.confidence !== 'number' || !Number.isFinite(item.confidence)
      || item.confidence < 0 || item.confidence > 1 || !validBox(item.box as never)) throw new TypeError('Invalid detection')
    const rawBox = item.box as CameraFrame['detections'][number]['box']
    return { label: 'person' as const, confidence: item.confidence, box: { x: rawBox.x, y: rawBox.y, width: rawBox.width, height: rawBox.height } }
  })
  let image: string | null = null
  if (jpeg !== undefined) {
    if (typeof jpeg !== 'string' || jpeg.length > 500000 || jpeg.length % 4 !== 0 || !/^\/9j\/[A-Za-z0-9+/]*={0,2}$/.test(jpeg)) throw new TypeError('Invalid camera preview')
    image = `data:image/jpeg;base64,${jpeg}`
  }
  return { frame: { sequence, capturedAtMs: receivedAtMs - ageMs, receivedAtMs, detections }, image }
}
