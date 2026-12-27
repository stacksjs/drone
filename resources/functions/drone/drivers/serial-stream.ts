import type { AutopilotSessionOptions } from './session'
import type { AutopilotDriverId } from './profiles'
import { createAutopilotSession } from './session'
import { createMavlinkSigning } from './signing'
import { driverProfiles } from './profiles'
import { createMavlinkStreamDecoder } from '../mavlink'
import { defaultLimits } from '../safety'

type End = 'frame-too-old' | 'heartbeat-expired' | 'stopped' | 'transport-ended' | 'profile-changed' | 'protocol-fault'

function missingDurations() {
  return {
    heartbeat: 0, battery: 0, heartbeatAndBattery: 0, position: 0,
    heartbeatAndPosition: 0, batteryAndPosition: 0, all: 0,
  }
}

// Bits identify missing readings: heartbeat 1, known battery 2, local position 4.
const missingKeys = [
  null, 'heartbeat', 'battery', 'heartbeatAndBattery', 'position',
  'heartbeatAndPosition', 'batteryAndPosition', 'all',
] as const

function arrivals() {
  let count = 0, firstMs: number | null = null, lastMs: number | null = null, maxGapMs: number | null = null
  let lastRead = 0, reads = 0, inRead = 0, maxPerRead = 0
  return {
    get last() { return lastMs ?? -Infinity },
    get count() { return count },
    accept(at: number, read: number) {
      // Separate reads may share a timestamp. A split frame belongs to its completing read.
      if (read !== lastRead) {
        lastRead = read
        reads++
        inRead = 0
      }
      maxPerRead = Math.max(maxPerRead, ++inRead)
      firstMs ??= at
      if (lastMs !== null) maxGapMs = Math.max(maxGapMs ?? 0, at - lastMs)
      lastMs = at
      count++
    },
    report(durationMs: number) {
      const meanHz = firstMs !== null && lastMs !== null && lastMs > firstMs ? (count - 1) * 1000 / (lastMs - firstMs) : null
      const meanReadHz = firstMs !== null && lastMs !== null && lastMs > firstMs ? (reads - 1) * 1000 / (lastMs - firstMs) : null
      return { count, reads, maxPerRead, meanReadHz, firstMs, lastMs, meanHz, maxGapMs, finalAgeMs: lastMs === null ? null : durationMs - lastMs }
    },
  }
}

// Compare elapsed intervals only. The source boot epoch has no known
// relationship to our clock. Never use this diagnostic as a freshness gate.
function positionTiming() {
  let firstReceipt: number | null = null, elapsedBoot = 0
  let minimum = 0, maximum = 0, growth = 0, catchUp = 0, batchSpan = 0
  return {
    accept(receipt: number, advance: number, span: number) {
      if (firstReceipt === null) firstReceipt = receipt
      else elapsedBoot += advance
      const offset = receipt - firstReceipt - elapsedBoot
      growth = Math.max(growth, offset - minimum)
      catchUp = Math.max(catchUp, maximum - offset)
      minimum = Math.min(minimum, offset)
      maximum = Math.max(maximum, offset)
      batchSpan = Math.max(batchSpan, span)
    },
    report() {
      return {
        sourceAgeUpperBoundMs: null,
        maxLagGrowthMs: elapsedBoot ? growth : null,
        maxCatchUpMs: elapsedBoot ? catchUp : null,
        maxBatchSpanMs: elapsedBoot ? batchSpan : null,
      }
    },
  }
}

/** One receive-only connection. A profile change or heartbeat timeout requires a new reader. */
export function createSerialStream(options: Omit<AutopilotSessionOptions, 'kind' | 'driver'> & { driver: AutopilotDriverId }) {
  const { driver, signing: signingOptions, systemId = 1, componentId = 1, now = () => performance.now() } = options
  const signing = signingOptions ? createMavlinkSigning(signingOptions) : undefined
  const skippedAt = new Map<number, number>()
  const resyncedAt = new Set<number>()
  const decoder = createMavlinkStreamDecoder(signing, {
    onSkippedFrame(skipped) {
      if (skipped.systemId !== systemId || skipped.componentId !== componentId) return
      skippedAt.set(skipped.decodedIndex, (skippedAt.get(skipped.decodedIndex) ?? 0) + 1)
    },
    onResync(decodedIndex) {
      resyncedAt.add(decodedIndex)
    },
  })
  const session = createAutopilotSession({ kind: 'telemetry-only', driver, systemId, componentId, now }, signing, {
    available: () => false,
    write() { throw new Error('Serial telemetry has no writable transport') },
  })
  const profile = driverProfiles[driver]
  let closed = false, lastFix: number | null = null
  let heartbeatSequence: number | null = null, batterySequence: number | null = null
  let framesSinceHeartbeat = 0, framesSinceBattery = 0
  const start = now()
  const heartbeat = arrivals(), position = arrivals(), battery = arrivals()
  const knownBattery = arrivals()
  const timing = positionTiming()
  const windowMs = defaultLimits.maxTelemetryAgeMs
  let accountedMs = 0, freshMs = 0, lastFreshEndMs = 0
  let recoveredGaps = 0, longestRecoveredGapMs = 0
  let firstFreshMs: number | null = null, batteryKnown = false

  const startup = missingDurations(), afterFirstFresh = missingDurations()

  // A read can straddle up to three expirations. Split at each one before
  // replacing receipts, including when silence lasts until close.
  function accountUntil(endMs: number) {
    const h = heartbeat.last + windowMs, p = position.last + windowMs
    const b = batteryKnown ? battery.last + windowMs : -Infinity
    while (accountedMs < endMs) {
      let until = endMs, missing = 0
      if (h > accountedMs) until = Math.min(until, h)
      else missing |= 1
      if (b > accountedMs) until = Math.min(until, b)
      else missing |= 2
      if (p > accountedMs) until = Math.min(until, p)
      else missing |= 4
      const key = missingKeys[missing]
      if (key) {
        const durations = firstFreshMs === null ? startup : afterFirstFresh
        durations[key] += until - accountedMs
      }
      else {
        if (firstFreshMs !== null && accountedMs > lastFreshEndMs) {
          recoveredGaps++
          longestRecoveredGapMs = Math.max(longestRecoveredGapMs, accountedMs - lastFreshEndMs)
        }
        firstFreshMs ??= accountedMs
        freshMs += until - accountedMs
        lastFreshEndMs = until
      }
      accountedMs = until
    }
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
      if (reason === 'protocol-fault' && session.protocol.heartbeatExpired)
        reason = 'heartbeat-expired'
      terminal = { reason, durationMs: Math.max(accountedMs, end - start) }
      accountUntil(terminal.durationMs)
      closed = true
      decoder.reset()
      session.close()
      signing?.close?.()
    }
    return false
  }

  function active() {
    if (closed) return false
    session.protocol.tick()
    return session.protocol.faulted ? close('protocol-fault') : true
  }

  let readNumber = 0, maxFrameSpanMs: number | null = null
  function push(chunk: Uint8Array) {
    const readAt = now()
    if (!active()) return false
    const receivedMs = readAt - start
    accountUntil(receivedMs)
    skippedAt.clear()
    resyncedAt.clear()
    const frames: ReturnType<typeof decoder.push> = []
    for (let offset = 0; offset < chunk.byteLength; offset += 65_536) {
      const part = decoder.push(chunk.subarray(offset, offset + 65_536), readAt)
      if (signing?.fault) return close('protocol-fault')
      for (const frame of part) frames.push(frame)
    }
    readNumber++
    input.bytes += chunk.byteLength
    input.decodedFrames += frames.length
    let batchSpan = 0, hasPosition = false
    for (let i = 0; i < frames.length; i++) {
      if (resyncedAt.has(i) && heartbeatSequence !== null) {
        framesSinceHeartbeat = Math.max(framesSinceHeartbeat, 255)
        framesSinceBattery = Math.max(framesSinceBattery, 255)
      }
      const skippedBefore = skippedAt.get(i) ?? 0
      if (skippedBefore > 0 && heartbeatSequence !== null) {
        framesSinceHeartbeat += skippedBefore
        framesSinceBattery += skippedBefore
      }
      const frame = frames[i]!
      if (frame.systemId !== systemId || frame.componentId !== componentId) {
        if (frame.id === 0) input.otherSourceHeartbeats++
        continue
      }
      const checkFrameSpan = () => {
        // Even with a fresh final byte, an earlier read can already prove
        // that this frame spent too long in the local decoder.
        const span = readAt - frame.firstByteMs!
        if (!Number.isFinite(span) || span < 0) { close('protocol-fault'); return false }
        maxFrameSpanMs = Math.max(maxFrameSpanMs ?? 0, span)
        if (span > windowMs) { close('frame-too-old'); return false }
        return true
      }
      if (frame.id === 0) {
        if (frame.payload[4] !== profile.vehicleType || frame.payload[5] !== profile.autopilotId) {
          if (frame.payload[5] !== profile.autopilotId) input.otherAutopilotHeartbeats++
          else if (frame.payload[4] === 0) input.genericVehicleHeartbeats++
          else input.otherVehicleHeartbeats++
          if (heartbeatSequence !== null) return close('profile-changed')
          continue
        }
        if (!checkFrameSpan()) return false
        if (frame.sequence === heartbeatSequence && framesSinceHeartbeat < 255) { skipped.sameHeartbeatSequence++; continue }
        if (!session.receive(frame, readAt)) return close('protocol-fault')
        heartbeatSequence = frame.sequence
        framesSinceHeartbeat = 0
        framesSinceBattery++
        heartbeat.accept(receivedMs, readNumber)
      }
      else if (heartbeatSequence !== null && frame.id === 1) {
        if (!checkFrameSpan()) return false
        const value = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength).getInt8(30)
        if (frame.sequence === batterySequence && framesSinceBattery < 255) { skipped.sameBatterySequence++; continue }
        if (value < -1 || value > 100) { skipped.invalidBattery++; framesSinceHeartbeat++; framesSinceBattery++; continue }
        if (!session.receive(frame, readAt)) return close('protocol-fault')
        batterySequence = frame.sequence
        framesSinceBattery = 0
        framesSinceHeartbeat++
        battery.accept(receivedMs, readNumber)
        batteryKnown = value !== -1
        if (batteryKnown) knownBattery.accept(receivedMs, readNumber)
      }
      else if (heartbeatSequence !== null && (frame.id === 253 || frame.id === 410 || frame.id === 411 || frame.id === 413)) {
        if (!session.receive(frame, readAt)) return close('protocol-fault')
        framesSinceHeartbeat++
        framesSinceBattery++
      }
      else if (heartbeatSequence !== null && frame.id === 32) {
        if (!checkFrameSpan()) return false
        const payload = new DataView(frame.payload.buffer, frame.payload.byteOffset, frame.payload.byteLength)
        const bootMs = payload.getUint32(0, true)
        const advance = lastFix === null ? 1 : (bootMs - lastFix) >>> 0
        if (advance === 0) { skipped.repeatedBootTime++; framesSinceHeartbeat++; framesSinceBattery++; continue }
        if (advance >= 0x80000000) { skipped.regressedOrAmbiguousBootTime++; framesSinceHeartbeat++; framesSinceBattery++; continue }
        if (![4, 8, 12, 16, 20, 24].every(offset => Number.isFinite(payload.getFloat32(offset, true)))) {
          skipped.nonFinitePositionOrVelocity++
          framesSinceHeartbeat++
          framesSinceBattery++
          continue
        }
        if (!session.receive(frame, readAt)) return close('protocol-fault')
        framesSinceHeartbeat++
        framesSinceBattery++
        if (hasPosition) batchSpan += advance
        hasPosition = true
        timing.accept(receivedMs, advance, batchSpan)
        lastFix = bootMs
        position.accept(receivedMs, readNumber)
      }
      else if (heartbeatSequence !== null) {
        // Count all other decoded frames from this vehicle so 8-bit sequence wraparound
        // never triggers false duplicate rejection on heartbeats or SYS_STATUS.
        framesSinceHeartbeat++
        framesSinceBattery++
      }
    }
    if (resyncedAt.has(frames.length) && heartbeatSequence !== null) {
      framesSinceHeartbeat = Math.max(framesSinceHeartbeat, 255)
      framesSinceBattery = Math.max(framesSinceBattery, 255)
    }
    const trailingSkipped = skippedAt.get(frames.length) ?? 0
    if (trailingSkipped > 0 && heartbeatSequence !== null) {
      framesSinceHeartbeat += trailingSkipped
      framesSinceBattery += trailingSkipped
    }
    return true
  }

  return {
    active, push, close,
    read: () => active() ? session.read() : undefined,
    // Left out of the report on purpose. Autopilots print board serial numbers here.
    messages: session.protocol.messages,
    events: session.protocol.events,
    eventCounts: session.protocol.eventCounts,
    counters: () => ({
      heartbeatSequence, batterySequence, lastFix,
      heartbeats: heartbeat.count, positions: position.count, batteries: battery.count,
    }),
    /** Read-only per-stream liveness for indoor bench telemetry where GPS/position may not exist yet. */
    liveStatus() {
      const elapsed = now() - start
      const age = (lastMs: number) => Number.isFinite(lastMs) ? Math.max(0, Math.round(elapsed - lastMs)) : null
      return {
        bytes: input.bytes,
        decodedFrames: input.decodedFrames,
        heartbeats: heartbeat.count,
        batteries: battery.count,
        knownBatteries: knownBattery.count,
        positions: position.count,
        heartbeatAgeMs: age(heartbeat.last),
        batteryAgeMs: age(battery.last),
        positionAgeMs: age(position.last),
        otherSourceHeartbeats: input.otherSourceHeartbeats,
        otherAutopilotHeartbeats: input.otherAutopilotHeartbeats,
        genericVehicleHeartbeats: input.genericVehicleHeartbeats,
        otherVehicleHeartbeats: input.otherVehicleHeartbeats,
      }
    },
    report() {
      if (!terminal) throw new Error('Serial session still active')
      const { durationMs, reason } = terminal
      return {
        kind: 'serial-receipt-v1', driver, systemId, componentId, durationMs, reason,
        maxFrameSpanMs, positionTiming: timing.report(),
        jointFreshness: {
          windowMs, firstFreshMs, freshMs, recoveredGaps, longestRecoveredGapMs,
          terminalGapMs: firstFreshMs === null ? null : durationMs - lastFreshEndMs,
        },
        missingMs: { startup: { ...startup }, afterFirstFresh: { ...afterFirstFresh } },
        input: { ...input },
        heartbeat: heartbeat.report(durationMs), sysStatus: battery.report(durationMs), localPositionNed: position.report(durationMs),
        knownBattery: knownBattery.report(durationMs), unknownBatteryCount: battery.count - knownBattery.count, skipped: { ...skipped },
        positionHealthy: false, physicalCommands: false,
      }
    },
  }
}
