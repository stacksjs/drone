import { decodeRuntimeFrame, runtimeFlags, runtimeProtocol, type RuntimeFrame } from './protocol'
import { decodeSensorFrame, sensorFrameBytes } from '../sensors/protocol'

export const maxRuntimeCaptureBytes = 1048576

export function isValidRuntimeStatusFrame(frame: RuntimeFrame, options: { requireStateBytes?: boolean } = {}): boolean {
  if (frame.kind !== 'status') return false
  const leaseInconsistent = frame.leaseUs > runtimeProtocol.maxLeaseUs || Boolean(frame.flags & runtimeFlags.leased) !== (frame.leaseUs > 0)
  const validStateBytes = options.requireStateBytes === false ? frame.stateBytes <= 128 : frame.stateBytes !== 0 && frame.stateBytes <= 128
  return frame.bootId !== 0n && frame.sequence !== 0 && (frame.flags & (runtimeFlags.synthetic | runtimeFlags.neutralOnly)) === 3
    && (frame.flags & ~127) === 0 && validStateBytes && !leaseInconsistent
}

/** Inspect receive-only UART evidence; never treats a recorded frame as live authority. */
export function inspectRuntimeCapture(bytes: Uint8Array) {
  if (bytes.length > maxRuntimeCaptureBytes) throw new RangeError('Runtime capture exceeds 1 MiB')
  let offset = 0, frames = 0, discardedBytes = 0, corruptCandidates = 0, boots = 0, nonMonotonicFrames = 0
  let latest: RuntimeFrame | null = null
  const highWater = new Map<bigint, { sequence: number, ticks: number, sampleTimeUs: bigint }>()
  while (offset + runtimeProtocol.frameBytes <= bytes.length) {
    if (bytes[offset] === 68 && bytes[offset + 1] === 83 && offset + sensorFrameBytes <= bytes.length) {
      try {
        decodeSensorFrame(bytes.subarray(offset, offset + sensorFrameBytes))
        offset += sensorFrameBytes
        continue
      }
      catch {
        corruptCandidates++; offset++; discardedBytes++; continue
      }
    }
    if (bytes[offset] !== 68 || bytes[offset + 1] !== 82) { offset++; discardedBytes++; continue }
    let frame: RuntimeFrame
    try { frame = decodeRuntimeFrame(bytes.subarray(offset, offset + runtimeProtocol.frameBytes)) }
    catch { corruptCandidates++; offset++; discardedBytes++; continue }
    if (frame.kind !== 'status') { offset += runtimeProtocol.frameBytes; discardedBytes += runtimeProtocol.frameBytes; continue }
    if (!isValidRuntimeStatusFrame(frame)) {
      corruptCandidates++; offset++; discardedBytes++; continue
    }
    const prev = highWater.get(frame.bootId)
    if (prev && (frame.sequence <= prev.sequence || frame.ticks < prev.ticks || frame.sampleTimeUs < prev.sampleTimeUs)) {
      nonMonotonicFrames++
    }
    highWater.set(frame.bootId, {
      sequence: prev ? Math.max(prev.sequence, frame.sequence) : frame.sequence,
      ticks: prev ? Math.max(prev.ticks, frame.ticks) : frame.ticks,
      sampleTimeUs: prev && prev.sampleTimeUs > frame.sampleTimeUs ? prev.sampleTimeUs : frame.sampleTimeUs,
    })
    if (!latest || latest.bootId !== frame.bootId) boots++
    latest = frame; frames++; offset += runtimeProtocol.frameBytes
  }
  discardedBytes += bytes.length - offset
  if (!latest) throw new Error('No compatible CRC-valid runtime status frames in capture')
  return { evidence: 'recorded-uart', protocolVersion: 1, frames, observedBootSegments: boots, discardedBytes, corruptCandidates, nonMonotonicFrames, latest, physicalFlightEnabled: false as const }
}
