import { createHash, timingSafeEqual } from 'node:crypto'
/** Distinct senders remembered for one key. */
export const signingStreamLimit = 16
/** MAVLink's limit for an old packet: one minute. */
const oldestTicks = 6_000_000n
/**
 * A peer may run ahead of the local clock. ArduPilot starts at least one minute ahead after every
 * restart, and both sides then follow the later timestamp. One day bounds a peer with a wrong clock,
 * whose timestamps would otherwise be recorded as the new floor for good.
 */
export const signingLeadTicks = 8_640_000_000n
export interface MavlinkSigning {
  sign: (packet: Uint8Array) => Uint8Array
  verify: (packet: Uint8Array) => boolean
}
export interface MavlinkSigner extends MavlinkSigning {
  /** The latest timestamp this key has used or seen here, and never earlier than the clock. */
  latest: () => bigint
  /** Non-null once a clock or durable-state failure has permanently faulted this signer. */
  readonly fault: string | null
  /** Clears the in-memory copy of the signing key when a session closes. */
  close?: () => void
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
  /** Latest admitted timestamp or recorded floor of any sender, or -1n before the first. */
  readonly latestIncoming: bigint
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
export function createMavlinkSigning(options: MavlinkSigningOptions): MavlinkSigner {
  if (!(options.key instanceof Uint8Array) || options.key.length !== 32 || !Number.isInteger(options.linkId) || options.linkId < 0 || options.linkId > 255) throw new TypeError('Signing requires a 32-byte key and byte link ID')
  const key = Uint8Array.from(options.key), linkId = options.linkId, timestamp = options.timestamp, state = options.state
  const incoming = new Map<string, bigint>()
  let lastClock: bigint | null = null, outgoing = state?.outgoingFloor ?? -1n, newest = -1n, failed = false, faultMessage: string | null = null
  function clock() {
    if (failed) throw new Error(faultMessage ?? 'Signing clock invalid or reversed')
    let now: bigint
    try { now = timestamp() }
    catch (cause) {
      failed = true
      faultMessage = cause instanceof Error ? cause.message : 'Signing clock invalid or reversed'
      throw cause
    }
    if (typeof now !== 'bigint' || now < 0n || now > 0xFFFFFFFFFFFFn || (lastClock !== null && now < lastClock)) {
      failed = true
      faultMessage = 'Signing clock invalid or reversed'
    }
    if (failed) throw new Error(faultMessage ?? 'Signing clock invalid or reversed')
    lastClock = now
    return now
  }
  // Losing durable state ends the session. Continuing in memory would let a
  // restart reuse or accept a timestamp that was never recorded.
  function persist(write: () => void) {
    try { write() }
    catch (cause) {
      failed = true
      faultMessage = 'Signing state could not be recorded'
      throw new Error(faultMessage, { cause })
    }
  }
  const latestIncoming = () => state ? state.latestIncoming : newest
  const latest = (...values: bigint[]) => values.reduce((most, value) => value > most ? value : most)
  const digest = (bytes: Uint8Array) => createHash('sha256').update(key).update(bytes).digest().subarray(0, 6)
  return {
    sign(packet) {
      if (!(packet instanceof Uint8Array) || packet.length < 12 || packet[0] !== 0xFD || packet[2] !== 1 || packet.length !== 12 + packet[1]!) {
        throw new RangeError('Signing requires an unsigned MAVLink 2 frame with signed incompatibility flag')
      }
      // A receiver refuses a new sender more than a minute behind its own time, so follow the peer.
      const nextOutgoing = latest(clock(), outgoing + 1n, latestIncoming() + 1n)
      if (nextOutgoing > 0xFFFFFFFFFFFFn) {
        failed = true
        faultMessage = 'Signing timestamp exhausted'
        throw new Error(faultMessage)
      }
      if (state) persist(() => state.reserveOutgoing(nextOutgoing))
      outgoing = nextOutgoing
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
        if (at < now - oldestTicks || at > now + signingLeadTicks || (previous !== undefined && at <= previous) || (previous === undefined && (state?.incomingStreams ?? incoming.size) >= signingStreamLimit)) return false
        if (!timingSafeEqual(digest(packet.subarray(0, -6)), packet.subarray(-6))) return false
        if (state) persist(() => state.admitIncoming(stream, at))
        else { incoming.set(stream, at); newest = latest(newest, at) }
        return true
      }
      catch { return false }
    },
    get fault() { return faultMessage },
    close() {
      failed = true
      faultMessage ??= 'Signing session closed'
      key.fill(0)
    },
    latest: () => latest(clock(), outgoing, latestIncoming()),
  }
}
