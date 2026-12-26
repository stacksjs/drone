/** One checked RTCM 3 message from a GNSS base station or correction service. */
export interface CorrectionFrame {
  /** RTCM message number, such as 1005 for the base position. */
  type: number
  bytes: Uint8Array
}
export interface CorrectionCounts { frames: number, checksumErrors: number, discardedBytes: number }

export const correctionLimits = Object.freeze({
  fragmentBytes: 180,
  /** Four fragments. Neither firmware can put a longer message back together. */
  frameBytes: 720,
  maxAgeMs: 5000,
})
const preamble = 0xD3

/** CRC-24Q, as RTCM 3 ends every message. */
export function correctionChecksum(bytes: Uint8Array) {
  let crc = 0
  for (const byte of bytes) {
    crc ^= byte << 16
    for (let bit = 0; bit < 8; bit++) crc = crc & 0x800000 ? (crc << 1 ^ 0x1864CFB) & 0xFFFFFF : crc << 1
  }
  return crc
}
/** Null while the header is incomplete. Negative when it cannot start a message. */
function frameLength(bytes: Uint8Array) {
  if (bytes.length < 3) return bytes.length > 1 && bytes[1]! & 0xFC ? -1 : null
  // The six bits before the length are reserved as zero. A message needs at least its own number.
  const length = (bytes[1]! & 3) << 8 | bytes[2]!
  return bytes[1]! & 0xFC || length < 2 ? -1 : length + 6
}
const checksumMatches = (frame: Uint8Array) => correctionChecksum(frame.subarray(0, -3)) === (frame.at(-3)! << 16 | frame.at(-2)! << 8 | frame.at(-1)!)
const messageType = (frame: Uint8Array) => frame[3]! << 4 | frame[4]! >> 4

export function parseCorrectionFrame(bytes: Uint8Array): CorrectionFrame {
  if (bytes[0] !== preamble || frameLength(bytes) !== bytes.length || !checksumMatches(bytes)) throw new RangeError('Not one complete RTCM 3 message')
  return { type: messageType(bytes), bytes: bytes.slice() }
}

/**
 * Finds messages in a byte stream that arrives in pieces and can contain other data. After damage, a byte
 * that looks like a start can hold later messages back until up to 1,029 more bytes arrive. None are lost.
 */
export function createCorrectionReader() {
  let held = new Uint8Array(0)
  const counts: CorrectionCounts = { frames: 0, checksumErrors: 0, discardedBytes: 0 }
  return {
    counts: (): CorrectionCounts => ({ ...counts }),
    push(chunk: Uint8Array): CorrectionFrame[] {
      if (!(chunk instanceof Uint8Array) || chunk.length > 65_536) throw new RangeError('RTCM correction chunk exceeds 65536 bytes')
      const data = new Uint8Array(held.length + chunk.length), frames: CorrectionFrame[] = []
      data.set(held); data.set(chunk, held.length)
      let at = 0
      while (at < data.length) {
        const rest = data.subarray(at), length = rest[0] === preamble ? frameLength(rest) : -1
        if (length === null || length > rest.length) break
        const frame = length > 0 ? rest.subarray(0, length) : null
        if (frame && checksumMatches(frame)) { frames.push({ type: messageType(frame), bytes: frame.slice() }); counts.frames++; at += frame.length }
        else {
          // A damaged length can hide the next message, so search again from the following byte.
          if (frame) counts.checksumErrors++
          counts.discardedBytes++; at++
        }
      }
      held = data.slice(at)
      return frames
    },
  }
}

/** GPS_RTCM_DATA payloads for one message. The sequence keeps fragments of two messages apart. */
export function correctionPackets(frame: Uint8Array, sequence: number): Uint8Array[] {
  const { fragmentBytes, frameBytes } = correctionLimits
  if (frame.length > frameBytes) throw new RangeError(`An RTCM message above ${frameBytes} bytes cannot be relayed`)
  const fragmented = frame.length >= fragmentBytes
  // The receiver ends a message at its first short fragment, so exact multiples need an empty one.
  const count = Math.min(Math.floor(frame.length / fragmentBytes) + 1, frameBytes / fragmentBytes)
  return Array.from({ length: count }, (_, index) => {
    const payload = new Uint8Array(182), part = frame.subarray(index * fragmentBytes, (index + 1) * fragmentBytes)
    payload[0] = (sequence & 31) << 3 | index << 1 | (fragmented ? 1 : 0)
    payload[1] = part.length
    payload.set(part, 2)
    return payload
  })
}
