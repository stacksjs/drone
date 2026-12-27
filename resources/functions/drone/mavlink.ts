import type { MavlinkSigning } from './drivers/signing'
import type { Vector3 } from './types'

/** Deliberately small common.xml subset. Unknown dialects are skipped, never trusted. */
const definitions: Record<number, { crc: number, length: number, maxLength?: number }> = {
  2: { crc: 137, length: 12 },
  0: { crc: 50, length: 9 },
  1: { crc: 124, length: 31, maxLength: 43 },
  20: { crc: 214, length: 20 },
  21: { crc: 159, length: 2 },
  22: { crc: 220, length: 25 },
  23: { crc: 168, length: 23 },
  32: { crc: 185, length: 28 },
  40: { crc: 230, length: 4, maxLength: 5 },
  41: { crc: 28, length: 4 },
  42: { crc: 28, length: 2, maxLength: 18 },
  46: { crc: 11, length: 2 },
  43: { crc: 132, length: 2, maxLength: 3 },
  44: { crc: 221, length: 4, maxLength: 9 },
  47: { crc: 153, length: 3, maxLength: 8 },
  51: { crc: 196, length: 4, maxLength: 5 },
  73: { crc: 38, length: 37, maxLength: 38 },
  75: { crc: 158, length: 35 },
  76: { crc: 152, length: 33 },
  77: { crc: 143, length: 3, maxLength: 10 },
  110: { crc: 84, length: 254 },
  111: { crc: 34, length: 16, maxLength: 18 },
  117: { crc: 128, length: 6 },
  118: { crc: 56, length: 14 },
  119: { crc: 116, length: 12 },
  120: { crc: 134, length: 97 },
  122: { crc: 203, length: 2 },
  148: { crc: 178, length: 60, maxLength: 78 },
  233: { crc: 35, length: 182 },
  242: { crc: 104, length: 52, maxLength: 60 },
  244: { crc: 95, length: 6 },
  245: { crc: 130, length: 2 },
  253: { crc: 83, length: 51, maxLength: 54 },
  265: { crc: 26, length: 16, maxLength: 20 },
  281: { crc: 48, length: 13 },
  285: { crc: 137, length: 40, maxLength: 49 },
  397: { crc: 182, length: 108 },
  410: { crc: 160, length: 53 },
  411: { crc: 106, length: 3 },
  412: { crc: 33, length: 6 },
  413: { crc: 77, length: 7 },
  256: { crc: 71, length: 42 },
  84: { crc: 143, length: 53 },
}

export interface MavlinkFrame { version: 1 | 2, sequence: number, signed: boolean, id: number, systemId: number, componentId: number, payload: Uint8Array }

function checksum(bytes: Uint8Array, extra: number): number {
  let crc = 0xFFFF
  for (let i = 0; i <= bytes.length; i++) {
    const byte = i < bytes.length ? bytes[i]! : extra
    let temporary = byte ^ (crc & 0xFF)
    temporary ^= (temporary << 4) & 0xFF
    crc = ((crc >> 8) ^ (temporary << 8) ^ (temporary << 3) ^ (temporary >> 4)) & 0xFFFF
  }
  return crc
}

export function encodeFrame(id: number, payload: Uint8Array, sequence = 0, systemId = 245, componentId = 191): Uint8Array {
  const definition = definitions[id]
  // MAVLink 1 has one byte for the message ID.
  if (!definition || id > 255 || payload.length !== definition.length) throw new RangeError('Unsupported MAVLink payload')
  for (const value of [sequence, systemId, componentId]) {
    if (!Number.isInteger(value) || value < 0 || value > 255) throw new RangeError('Invalid MAVLink identity')
  }
  const frame = new Uint8Array(payload.length + 8)
  frame.set([0xFE, payload.length, sequence, systemId, componentId, id])
  frame.set(payload, 6)
  new DataView(frame.buffer).setUint16(frame.length - 2, checksum(frame.subarray(1, frame.length - 2), definition.crc), true)
  return frame
}

/** MAVLink 2 with common.xml zero-tail truncation and optional authenticated signing. */
export function encodeFrameV2(id: number, payload: Uint8Array, sequence = 0, systemId = 245, componentId = 191, signing?: MavlinkSigning): Uint8Array {
  const definition = definitions[id]
  if (!definition || payload.length < definition.length || payload.length > (definition.maxLength ?? definition.length)) throw new RangeError('Unsupported MAVLink 2 payload')
  if (![sequence, systemId, componentId].every(v => Number.isInteger(v) && v >= 0 && v <= 255)) throw new RangeError('Invalid MAVLink identity')
  let length = payload.length
  while (length > 1 && payload[length - 1] === 0) length--
  const frame = new Uint8Array(length + 12)
  frame.set([0xFD, length, signing ? 1 : 0, 0, sequence, systemId, componentId, id & 255, (id >>> 8) & 255, (id >>> 16) & 255])
  frame.set(payload.subarray(0, length), 10)
  new DataView(frame.buffer).setUint16(frame.length - 2, checksum(frame.subarray(1, frame.length - 2), definition.crc), true)
  return signing ? signing.sign(frame) : frame
}

function messageId(bytes: Uint8Array, offset: number, v2: boolean) {
  return v2 ? bytes[offset + 7]! | (bytes[offset + 8]! << 8) | (bytes[offset + 9]! << 16) : bytes[offset + 5]!
}

function decodeExactFrame(bytes: Uint8Array, offset: number, signing?: MavlinkSigning): { frame: MavlinkFrame, total: number } | null {
  const magic = bytes[offset]
  if (magic !== 0xFE && magic !== 0xFD) return null
  const v2 = magic === 0xFD
  const header = v2 ? 10 : 6
  if (offset + header > bytes.length) return null
  const length = bytes[offset + 1]!
  const incompatibilityFlags = v2 ? bytes[offset + 2]! : 0
  const signed = (incompatibilityFlags & 1) !== 0
  const total = header + length + 2 + (signed ? 13 : 0)
  if (offset + total > bytes.length) return null
  const id = messageId(bytes, offset, v2)
  const definition = definitions[id]
  const flagsSupported = incompatibilityFlags === 0 || (incompatibilityFlags === 1 && signing !== undefined)
  const lengthValid = definition ? (v2 ? length >= 0 && length <= (definition.maxLength ?? definition.length) : length === definition.length) : false
  if (!definition || !flagsSupported || (signing && !signed) || !lengthValid) return null
  const expected = bytes[offset + header + length]! | (bytes[offset + header + length + 1]! << 8)
  const actual = checksum(bytes.subarray(offset + 1, offset + header + length), definition.crc)
  if (expected !== actual || (signed && !signing!.verify(bytes.subarray(offset, offset + total)))) return null
  const payload = new Uint8Array(Math.max(v2 ? (definition.maxLength ?? definition.length) : definition.length, length))
  payload.set(bytes.subarray(offset + header, offset + header + length))
  return {
    frame: { version: v2 ? 2 : 1, sequence: bytes[offset + (v2 ? 4 : 2)]!, signed, id, payload, systemId: bytes[offset + (v2 ? 5 : 3)]!, componentId: bytes[offset + (v2 ? 6 : 4)]! },
    total,
  }
}

/** Handles multiple v1/v2 frames in one datagram. Signed v2 is refused without a verifier. */
export function decodeDatagram(bytes: Uint8Array, signing?: MavlinkSigning): MavlinkFrame[] {
  const result: MavlinkFrame[] = []
  for (let offset = 0; offset < bytes.length;) {
    const magic = bytes[offset]
    if (magic !== 0xFE && magic !== 0xFD) { offset++; continue }
    const v2 = magic === 0xFD
    const header = v2 ? 10 : 6
    if (offset + header > bytes.length) break
    const length = bytes[offset + 1]!
    const incompatibilityFlags = v2 ? bytes[offset + 2]! : 0
    const signed = v2 && (incompatibilityFlags & 1) !== 0
    const total = header + length + 2 + (signed ? 13 : 0)
    if (offset + total > bytes.length) {
      if (signed && !signing) break
      offset++
      continue
    }
    if (signed && !signing) {
      offset += total
      continue
    }
    const decoded = decodeExactFrame(bytes, offset, signing)
    if (decoded) {
      result.push(decoded.frame)
      offset += decoded.total
      continue
    }
    const definition = definitions[messageId(bytes, offset, v2)]
    const flagsSupported = incompatibilityFlags === 0 || (incompatibilityFlags === 1 && signing !== undefined)
    const lengthValid = definition ? (v2 ? length >= 0 && length <= (definition.maxLength ?? definition.length) : length === definition.length) : false
    if (signing !== undefined) { offset++; continue }
    if (!signed && (definition || (!flagsSupported && (incompatibilityFlags & ~1) !== 0))) {
      if (definition && (!lengthValid || flagsSupported)) { offset++; continue }
      if (!flagsSupported && (incompatibilityFlags & ~1) !== 0) { offset++; continue }
    }
    offset += total
  }
  return result
}

export interface SkippedMavlinkFrame {
  systemId: number
  componentId: number
  sequence: number
  decodedIndex: number
}

/** Bounded byte-stream framing. Partial frames belong to exactly one connection. */
export function createMavlinkStreamDecoder(signing?: MavlinkSigning, options?: { onSkippedFrame?: (frame: SkippedMavlinkFrame) => void, onResync?: (decodedIndex: number) => void }) {
  // MAVLink 2: 10-byte header, 255-byte payload, CRC and 13-byte signature.
  const pending = new Uint8Array(280)
  // Only timed streams need the parallel buffer. Keep each candidate's
  // original start time through CRC recovery and leading noise removal.
  let times: Float64Array | undefined
  let used = 0, recovering = 0, unsynced = false
  function discard(count: number) {
    pending.copyWithin(0, count, used)
    times?.copyWithin(0, count, used)
    used -= count
    recovering = Math.max(0, recovering - count)
  }
  return {
    get retainedBytes() { return used },
    reset() { used = 0; recovering = 0; unsynced = false },
    push(bytes: Uint8Array, readAt?: number) {
      if (!(bytes instanceof Uint8Array) || bytes.length > 65_536) throw new RangeError('MAVLink stream chunk exceeds 65536 bytes')
      const frames: (MavlinkFrame & { firstByteMs?: number })[] = []
      if (readAt !== undefined && !times) times = new Float64Array(pending.length).fill(NaN)
      for (const byte of bytes) {
        if (times) times[used] = readAt ?? NaN
        pending[used++] = byte
        while (used > 0) {
          const v2 = pending[0] === 0xFD
          if (!v2 && pending[0] !== 0xFE) { if (!unsynced) options?.onResync?.(frames.length); unsynced = true; discard(1); continue }
          if (used < (v2 ? 3 : 2)) break
          // A stray start marker (including a corrupt packet's final CRC byte)
          // cannot start a supported frame when the header flags are impossible.
          if (v2 && (pending[2]! & ~1) !== 0) { if (!unsynced) options?.onResync?.(frames.length); unsynced = true; discard(1); continue }
          const length = pending[1]! + (v2 ? 12 + ((pending[2]! & 1) ? 13 : 0) : 8)
          if (used < length) break
          // Signed envelopes must not yield nested unsigned messages when signing is inactive,
          // even for unsupported message IDs during noise or corruption recovery.
          if (v2 && (pending[2]! & 1) !== 0 && !signing) { discard(length); continue }
          // On a signed stream, reject MAVLink v1 or unsigned v2 headers before skipping unknown IDs.
          if (signing && (!v2 || (pending[2]! & 1) === 0)) {
            if (!unsynced) options?.onResync?.(frames.length)
            unsynced = true
            discard(1)
            continue
          }
          // No CRC extra is known for an unsupported message. Its payload
          // and checksum can contain start bytes or entire nested frames; only
          // skip the full envelope when not recovering from noise/corruption.
          if (!definitions[messageId(pending, 0, v2)]) {
            if (!recovering && !unsynced) {
              options?.onSkippedFrame?.({
                sequence: pending[v2 ? 4 : 2]!,
                systemId: pending[v2 ? 5 : 3]!,
                componentId: pending[v2 ? 6 : 4]!,
                decodedIndex: frames.length,
              })
            }
            discard(recovering || unsynced ? 1 : length)
            continue
          }
          const decoded = decodeExactFrame(pending.subarray(0, length), 0, signing)
          if (decoded && decoded.total === length) {
            const frame = decoded.frame
            frames.push(times && Number.isFinite(times[0]) ? { ...frame, firstByteMs: times[0]! } : frame)
            recovering = 0
            unsynced = false
            discard(length)
          }
          else {
            if (!recovering) options?.onResync?.(frames.length)
            recovering = Math.max(recovering, length)
            discard(1) // Scan the failed candidate for a following frame.
          }
        }
      }
      return frames
    },
  }
}

/** LOCAL_NED velocity-only setpoint. Does not arm, take off, land or change modes. */
export function encodeVelocity(velocity: Vector3, options: { sequence?: number, targetSystem?: number, targetComponent?: number, bootMs?: number, signing?: MavlinkSigning } = {}): Uint8Array {
  if (![velocity.north, velocity.east, velocity.down].every(v => Number.isFinite(v) && Math.abs(v) <= 20))
    throw new RangeError('Invalid velocity setpoint')
  if (![options.targetSystem ?? 1, options.targetComponent ?? 1].every(id => Number.isInteger(id) && id >= 1 && id <= 255)
    || !Number.isFinite(options.bootMs ?? 0) || (options.bootMs ?? 0) < 0)
    throw new RangeError('Invalid setpoint destination or clock')
  const payload = new Uint8Array(53)
  const view = new DataView(payload.buffer)
  view.setUint32(0, (options.bootMs ?? 0) >>> 0, true)
  view.setFloat32(16, velocity.north, true)
  view.setFloat32(20, velocity.east, true)
  view.setFloat32(24, velocity.down, true)
  view.setUint16(48, 0x0DC7, true) // ignore position, acceleration, yaw and yaw rate
  payload[50] = options.targetSystem ?? 1
  payload[51] = options.targetComponent ?? 1
  payload[52] = 1 // MAV_FRAME_LOCAL_NED
  return options.signing ? encodeFrameV2(84, payload, options.sequence, 245, 191, options.signing) : encodeFrame(84, payload, options.sequence)
}
