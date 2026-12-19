import { expect, test } from 'bun:test'
import { createSerialStream } from '../../resources/functions/drone/drivers/serial-stream'
import { encodeFrameV2 } from '../../resources/functions/drone/mavlink'

// Model the receiver's read boundaries, without sleeping or opening a device.
// One four-second source, 1 Hz heartbeat, 5 Hz battery, 100 Hz position.
function replay({ delayMs = 0, resumeMs = 0, baud = 0 } = {}) {
  let now = 0, sequence = 0, finish = 0
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  const reads = new Map<number, Uint8Array[]>()
  function enqueue(at: number, id: number, payload: Uint8Array) {
    const frame = encodeFrameV2(id, payload, sequence++ % 256, 1, 1)
    // 8N1 FIFO. Accumulate integer bit-milliseconds until the final stop bit.
    finish = Math.max(finish, at * baud) + frame.length * 10000
    const arrival = baud ? Math.ceil(finish / baud) : at + delayMs
    const readAt = at >= 1100 ? Math.max(arrival, resumeMs) : arrival
    const batch = reads.get(readAt) ?? []
    batch.push(frame)
    reads.set(readAt, batch)
  }
  for (let at = 0; at < 4000; at += 10) {
    if (at % 1000 === 0) enqueue(at, 0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3))
    if (at % 200 === 0) {
      const battery = Buffer.alloc(31)
      battery[30] = 72
      enqueue(at, 1, battery)
    }
    const position = Buffer.alloc(28)
    position.writeUInt32LE(10000 + at)
    position.writeFloatLE(0.2, 24)
    enqueue(at, 32, position)
  }
  for (const [time, batch] of reads) {
    now = time
    if (!stream.push(Buffer.concat(batch))) break
    expect(stream.read()?.positionHealthy).toBe(false)
  }
  stream.close()
  const report = stream.report()
  expect(report.physicalCommands).toBe(false)
  return { reason: report.reason, ...stream.counters(), ...report.jointFreshness, timing: report.positionTiming }
}

test('a constant transport delay changes startup but cannot be inferred from local receipt gaps', () => {
  const control = replay()
  expect(control.timing).toEqual({
    sourceAgeUpperBoundMs: null, maxLagGrowthMs: 0, maxCatchUpMs: 0, maxBatchSpanMs: 0,
  })
  expect(control).toMatchObject({ firstFreshMs: 0, freshMs: 3990, recoveredGaps: 0, positions: 400 })
  expect(replay({ delayMs: 2000 })).toEqual({ ...control, firstFreshMs: 2000 })
})

test('a buffered heartbeat can recover a freshness gap but cannot revive an expired reader', () => {
  expect(replay({ resumeMs: 2400 })).toMatchObject({
    reason: 'stopped', positions: 400, recoveredGaps: 1, longestRecoveredGapMs: 400, lastFix: 13990,
    timing: { sourceAgeUpperBoundMs: null, maxLagGrowthMs: 1300, maxCatchUpMs: 1300, maxBatchSpanMs: 1300 },
  })
  expect(replay({ resumeMs: 2700 })).toMatchObject({
    reason: 'heartbeat-expired', heartbeats: 2, positions: 110, recoveredGaps: 0, lastFix: 11090,
    timing: { maxLagGrowthMs: 0, maxCatchUpMs: 0, maxBatchSpanMs: 0 },
  })
})

test('the same packet sequence expires when the modelled wire cannot keep up', () => {
  expect(replay({ baud: 19200 }).timing.maxLagGrowthMs).toBeGreaterThan(500)
  expect(replay({ baud: 19200 })).toMatchObject({ reason: 'heartbeat-expired', heartbeats: 1, positions: 67 })
  expect(replay({ baud: 57600 })).toMatchObject({
    reason: 'stopped', heartbeats: 4, batteries: 20, positions: 400, recoveredGaps: 0,
  })
})
