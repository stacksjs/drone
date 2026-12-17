import type { AutopilotSessionOptions } from './session'
import type { AutopilotDriverId } from './profiles'
import { driverProtocolLimits } from './messages'
import { createAutopilotSession } from './session'
import { createMavlinkSigning } from './signing'
import { driverProfiles } from './profiles'
import { createMavlinkStreamDecoder } from '../mavlink'
import { defaultLimits } from '../safety'

type End = 'heartbeat-expired' | 'stopped' | 'transport-ended' | 'profile-changed' | 'protocol-fault'

function arrivals() {
  let count = 0, firstMs: number | null = null, lastMs: number | null = null, maxGapMs: number | null = null
  return {
    get last() { return lastMs ?? -Infinity },
    get count() { return count },
    accept(at: number) {
      firstMs ??= at
      if (lastMs !== null) maxGapMs = Math.max(maxGapMs ?? 0, at - lastMs)
      lastMs = at
      count++
    },
    report(durationMs: number) {
      const meanHz = firstMs !== null && lastMs !== null && lastMs > firstMs ? (count - 1) * 1000 / (lastMs - firstMs) : null
      return { count, firstMs, lastMs, meanHz, maxGapMs, finalAgeMs: lastMs === null ? null : durationMs - lastMs }
    },
  }
}

/** One receive-only connection. A profile change or heartbeat timeout requires a new reader. */
export function createSerialStream(options: Omit<AutopilotSessionOptions, 'kind' | 'driver'> & { driver: AutopilotDriverId }) {
  const { driver, signing: signingOptions, systemId = 1, componentId = 1, now = () => performance.now() } = options
  const signing = signingOptions ? createMavlinkSigning(signingOptions) : undefined
  const decoder = createMavlinkStreamDecoder(signing)
  const session = createAutopilotSession({ kind: 'telemetry-only', driver, systemId, componentId, now }, signing, {
    available: () => false,
    write() { throw new Error('Serial telemetry has no writable transport') },
  })
  const profile = driverProfiles[driver]
  let closed = false, lastFix: number | null = null
  let heartbeatSequence: number | null = null, batterySequence: number | null = null
  const start = now()
  const heartbeat = arrivals(), position = arrivals(), battery = arrivals()
  const knownBattery = arrivals()
  const windowMs = defaultLimits.maxTelemetryAgeMs
  let accountedMs = 0, freshMs = 0, lastFreshEndMs = 0
  let recoveredGaps = 0, longestRecoveredGapMs = 0
  let firstFreshMs: number | null = null, batteryKnown = false

  // Account for the previous state before replacing any receipts from this read.
  function accountUntil(endMs: number) {
    const expiry = Math.min(heartbeat.last, position.last, battery.last) + windowMs
    const until = Math.min(endMs, expiry)
    if (batteryKnown && until > accountedMs) {
      if (firstFreshMs !== null && accountedMs > lastFreshEndMs) {
        recoveredGaps++
        longestRecoveredGapMs = Math.max(longestRecoveredGapMs, accountedMs - lastFreshEndMs)
      }
      firstFreshMs ??= accountedMs
      freshMs += until - accountedMs
      lastFreshEndMs = until
    }
    accountedMs = endMs
  }

  const input = {
    bytes: 0, decodedFrames: 0, otherSourceHeartbeats: 0,
    otherAutopilotHeartbeats: 0, genericVehicleHeartbeats: 0, otherVehicleHeartbeats: 0,
  }
  const skipped = {
    sameHeartbeatSequence: 0, sameBatterySequence: 0, invalidBattery: 0,
    repeatedBootTime: 0, regressedOrAmbiguousBootTime: 0, nonFinitePositionOrVelocity: 0,
  }
  let terminal: { reason: End, durationMs: number } | undefined

  function close(reason: End = 'stopped') {
    if (!closed) {
      const end = now()
      const lastHeartbeat = session.protocol.snapshot().lastHeartbeatAtMs
      if (reason === 'protocol-fault' && Number.isFinite(lastHeartbeat) && end - lastHeartbeat > driverProtocolLimits.heartbeatMs)
        reason = 'heartbeat-expired'
      terminal = { reason, durationMs: end - start }
      accountUntil(terminal.durationMs)
      closed = true
      decoder.reset()
      session.close()
    }
    return false
  }

  function active() {
    if (closed) return false
    session.protocol.tick()
    return session.protocol.faulted ? close('protocol-fault') : true
  }

  function push(chunk: Uint8Array) {
    if (!active()) return false
    const receivedMs = now() - start
    accountUntil(receivedMs)
    const frames = decoder.push(chunk)
    input.bytes += chunk.byteLength
    input.decodedFrames += frames.length
    for (const frame of frames) {
      if (frame.systemId !== systemId || frame.componentId !== componentId) {
        if (frame.id === 0) input.otherSourceHeartbeats++
        continue
      }
      if (frame.id === 0) {
        if (frame.payload[4] !== profile.vehicleType || frame.payload[5] !== profile.autopilotId) {
          if (frame.payload[5] !== profile.autopilotId) input.otherAutopilotHeartbeats++
          else if (frame.payload[4] === 0) input.genericVehicleHeartbeats++
          else input.otherVehicleHeartbeats++
          if (heartbeatSequence !== null) return close('profile-changed')
          continue
        }
        if (frame.sequence === heartbeatSequence) { skipped.sameHeartbeatSequence++; continue }
        if (!session.receive(frame)) return close('protocol-fault')
        heartbeatSequence = frame.sequence
        heartbeat.accept(receivedMs)
      }
      else if (heartbeatSequence !== null && frame.id === 1) {
        const value = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength).getInt8(30)
        if (frame.sequence === batterySequence) { skipped.sameBatterySequence++; continue }
        if (value < -1 || value > 100) { skipped.invalidBattery++; continue }
        if (!session.receive(frame)) return close('protocol-fault')
        batterySequence = frame.sequence
        battery.accept(receivedMs)
        batteryKnown = value !== -1
        if (batteryKnown) knownBattery.accept(receivedMs)
      }
      else if (heartbeatSequence !== null && frame.id === 32) {
        const payload = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength)
        const bootMs = payload.getUint32(0, true)
        const advance = lastFix === null ? 1 : (bootMs - lastFix) >>> 0
        if (advance === 0) { skipped.repeatedBootTime++; continue }
        if (advance >= 0x80000000) { skipped.regressedOrAmbiguousBootTime++; continue }
        if (![4, 8, 12, 16, 20, 24].every(offset => Number.isFinite(payload.getFloat32(offset, true)))) {
          skipped.nonFinitePositionOrVelocity++
          continue
        }
        if (!session.receive(frame)) return close('protocol-fault')
        lastFix = bootMs
        position.accept(receivedMs)
      }
    }
    return true
  }

  return {
    active, push, close,
    read: () => active() ? session.read() : undefined,
    counters: () => ({
      heartbeatSequence, batterySequence, lastFix,
      heartbeats: heartbeat.count, positions: position.count, batteries: battery.count,
    }),
    report() {
      if (!terminal) throw new Error('Serial session still active')
      const { durationMs, reason } = terminal
      return {
        kind: 'serial-receipt-v1', driver, systemId, componentId, durationMs, reason,
        jointFreshness: {
          windowMs, firstFreshMs, freshMs, recoveredGaps, longestRecoveredGapMs,
          terminalGapMs: firstFreshMs === null ? null : durationMs - lastFreshEndMs,
        },
        input: { ...input },
        heartbeat: heartbeat.report(durationMs), sysStatus: battery.report(durationMs), localPositionNed: position.report(durationMs),
        knownBattery: knownBattery.report(durationMs), unknownBatteryCount: battery.count - knownBattery.count, skipped: { ...skipped },
        positionHealthy: false, physicalCommands: false,
      }
    },
  }
}
