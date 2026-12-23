import { createHash, timingSafeEqual } from 'node:crypto'
/** Distinct senders remembered for one key. */
export const signingStreamLimit = 16
export interface MavlinkSigning {
  sign: (packet: Uint8Array) => Uint8Array
  verify: (packet: Uint8Array) => boolean
}
/**
 * Durable timestamp state for one key and link. Both writes happen before the
 * timestamp is used, so an interrupted process can only leave a stricter floor.
 */
export interface MavlinkSigningState {
  /** No outgoing timestamp at or below this value may be used again. */
  readonly outgoingFloor: bigint
  /** Inbound streams known for this key, keyed system:component:link by sender. */
  readonly incomingStreams: number
  /** Latest admitted timestamp or recorded floor, shared by every open link. */
  lastIncoming(stream: string): bigint | undefined
  reserveOutgoing(timestamp: bigint): void
  admitIncoming(stream: string, timestamp: bigint): void
}
export interface MavlinkSigningOptions {
  key: Uint8Array
  linkId: number
  timestamp: () => bigint
  /** Without it, timestamps are remembered only for this session. */
  state?: MavlinkSigningState
}
/** Key is copied, never logged. Clock is 10-microsecond ticks since 2015-01-01 UTC, not performance.now(). */
export function createMavlinkSigning(options: MavlinkSigningOptions): MavlinkSigning {
  if (!(options.key instanceof Uint8Array) || options.key.length !== 32 || !Number.isInteger(options.linkId) || options.linkId < 0 || options.linkId > 255) throw new TypeError('Signing requires a 32-byte key and byte link ID')
  const key = Uint8Array.from(options.key), linkId = options.linkId, timestamp = options.timestamp, state = options.state
  const incoming = new Map<string, bigint>()
  let lastClock: bigint | null = null, outgoing = state?.outgoingFloor ?? -1n, failed = false
  function clock() {
    const now = timestamp()
    if (typeof now !== 'bigint' || now < 0n || now > 0xFFFFFFFFFFFFn || (lastClock !== null && now < lastClock)) failed = true
    if (failed) throw new Error('Signing clock invalid or reversed')
    lastClock = now
    return now
  }
  // Losing durable state ends the session. Continuing in memory would let a
  // restart reuse or accept a timestamp that was never recorded.
  function persist(write: () => void) {
    try { write() }
    catch (cause) { failed = true; throw new Error('Signing state could not be recorded', { cause }) }
  }
  const digest = (bytes: Uint8Array) => createHash('sha256').update(key).update(bytes).digest().subarray(0, 6)
  return {
    sign(packet) {
      const now = clock(); outgoing = now > outgoing ? now : outgoing + 1n
      if (outgoing > 0xFFFFFFFFFFFFn) throw new Error('Signing timestamp exhausted')
      if (state) persist(() => state.reserveOutgoing(outgoing))
      const signed = new Uint8Array(packet.length + 13)
      signed.set(packet); signed[packet.length] = linkId
      for (let i = 0; i < 6; i++) signed[packet.length + 1 + i] = Number((outgoing >> BigInt(i * 8)) & 255n)
      signed.set(digest(signed.subarray(0, -6)), signed.length - 6)
      return signed
    },
    verify(packet) {
      try {
        const now = clock()
        if (packet[0] !== 0xFD || packet[2] !== 1 || packet.length !== 10 + packet[1]! + 2 + 13) return false
        const signature = packet.length - 13
        let at = 0n
        for (let i = 0; i < 6; i++) at |= BigInt(packet[signature + 1 + i]!) << BigInt(i * 8)
        const stream = `${packet[5]}:${packet[6]}:${packet[signature]}`
        const previous = state ? state.lastIncoming(stream) : incoming.get(stream)
        if (at < now - 6000000n || at > now + 6000000n || (previous !== undefined && at <= previous) || (previous === undefined && (state?.incomingStreams ?? incoming.size) >= signingStreamLimit)) return false
        if (!timingSafeEqual(digest(packet.subarray(0, -6)), packet.subarray(-6))) return false
        if (state) persist(() => state.admitIncoming(stream, at))
        else incoming.set(stream, at)
        return true
      }
      catch { return false }
    },
  }
}
