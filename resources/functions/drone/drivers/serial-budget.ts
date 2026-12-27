import { createSerialStream } from './serial-stream'
import { telemetrySerialRates } from '../serial'

/** Recorded simulator traffic only. Treat each packet as ready at its recorded
 * arrival and deliver it on the final stop bit. When limited, reserve space
 * for the entire packet or drop it without delaying later arrivals. */
export function modelSerialBudget(packets: readonly { at: number, packet: Uint8Array }[], capacityBytes: number | null = null) {
  if (capacityBytes !== null && (!Number.isSafeInteger(capacityBytes) || capacityBytes < 1))
    throw new RangeError('Invalid simulated queue capacity')
  if (!packets.length || packets.length > 12000) throw new RangeError('Invalid simulator packet count')
  let previous = 0
  for (const { at, packet } of packets) {
    if (!Number.isFinite(at) || at < previous || at > 30000 || !(packet instanceof Uint8Array) || !packet.length || packet.length > 280)
      throw new RangeError('Invalid simulator traffic')
    previous = at
  }
  return telemetrySerialRates.map((baud) => {
    let now = 0, finish = 0, maxWaitMs = 0, packetsRead = 0
    let peakBytes = 0, droppedPackets = 0, droppedBytes = 0
    let firstDropMs: number | null = null
    const stream = createSerialStream({ driver: 'px4', now: () => now })
    let listening = true
    for (const { at, packet } of packets) {
      // Carry fractional milliseconds across frames. An idle wire earns no credit.
      const start = Math.max(finish, at * baud)
      const pending = start - at * baud
      // A partially transmitted byte occupies one slot through its stop bit.
      const needed = Math.ceil(pending / 10000) + packet.length
      if (capacityBytes !== null && needed > capacityBytes) {
        firstDropMs ??= at
        droppedPackets++
        droppedBytes += packet.length
        continue
      }
      peakBytes = Math.max(peakBytes, needed)
      maxWaitMs = Math.max(maxWaitMs, pending / baud)
      finish = start + packet.length * 10000
      // Deliver the first byte at its stop bit and the remainder at end-of-frame so
      // frame-span accounting reflects real wire duration at the modeled baud rate.
      if (listening) {
        if (packet.length > 1) {
          now = (start + 10000) / baud
          listening = stream.push(packet.subarray(0, 1))
          now = finish / baud
          if (listening) listening = stream.push(packet.subarray(1))
        }
        else {
          now = finish / baud
          listening = stream.push(packet)
        }
        if (listening) packetsRead++
      }
      else {
        now = finish / baud
      }
    }
    // A rejected tail can extend the observation beyond the last delivery.
    now = Math.max(previous, now)
    if (listening) stream.active()
    stream.close()
    const report = stream.report()
    return {
      baud, capacityBytes, peakBytes, droppedPackets, droppedBytes, firstDropMs,
      maxWaitMs, drainMs: now - previous, packets: packets.length, packetsRead,
      reason: report.reason, heartbeats: report.heartbeat.count,
      batteries: report.sysStatus.count, positions: report.localPositionNed.count,
      knownBatteries: report.knownBattery.count, durationMs: report.durationMs,
      firstFreshMs: report.jointFreshness.firstFreshMs, freshMs: report.jointFreshness.freshMs,
      maxHeartbeatGapMs: report.heartbeat.maxGapMs, recoveredGaps: report.jointFreshness.recoveredGaps,
      positionTiming: report.positionTiming, positionHealthy: report.positionHealthy, physicalCommands: report.physicalCommands,
    }
  })
}
