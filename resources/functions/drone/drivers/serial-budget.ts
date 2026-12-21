import { createSerialStream } from './serial-stream'
import { telemetrySerialRates } from '../serial'

/** Recorded simulator traffic only. Treat each packet as ready at its recorded
 * arrival and deliver it on the final stop bit. No hardware buffers or drops. */
export function modelSerialBudget(packets: readonly { at: number, packet: Uint8Array }[]) {
  if (!packets.length || packets.length > 12000) throw new RangeError('Invalid simulator packet count')
  let previous = 0
  for (const { at, packet } of packets) {
    if (!Number.isFinite(at) || at < previous || at > 30000 || !packet.length || packet.length > 280)
      throw new RangeError('Invalid simulator traffic')
    previous = at
  }
  return telemetrySerialRates.map((baud) => {
    let now = 0, finish = 0, maxWaitMs = 0, packetsRead = 0
    const stream = createSerialStream({ driver: 'px4', now: () => now })
    let listening = true
    for (const { at, packet } of packets) {
      // Carry fractional milliseconds across frames. An idle wire earns no credit.
      const start = Math.max(finish, at * baud)
      maxWaitMs = Math.max(maxWaitMs, (start - at * baud) / baud)
      finish = start + packet.length * 10000
      now = finish / baud
      // The wire still drains after a timeout. Never restart the receiver.
      if (listening) {
        listening = stream.push(packet)
        if (listening) packetsRead++
      }
    }
    stream.close()
    const report = stream.report()
    return {
      baud, maxWaitMs, drainMs: now - previous, packets: packets.length, packetsRead,
      reason: report.reason, heartbeats: report.heartbeat.count,
      maxHeartbeatGapMs: report.heartbeat.maxGapMs, recoveredGaps: report.jointFreshness.recoveredGaps,
      positionTiming: report.positionTiming, positionHealthy: report.positionHealthy, physicalCommands: report.physicalCommands,
    }
  })
}
