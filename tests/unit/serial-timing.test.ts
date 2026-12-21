import { expect, test } from 'bun:test'
import { modelSerialBudget } from '../../resources/functions/drone/drivers/serial-budget'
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

function burst(extraByte: number) {
  const beat = (seq: number) => encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), seq, 1, 1)
  // Foreign traffic consumes the same FIFO. Its final position has a
  // trimmed payload, giving 431 * 40 + 19 + 21 = 17,280 bytes between beats.
  const foreign = (bytes: number) => {
    const payload = new Uint8Array(28)
    payload[bytes - 1] = 1
    return encodeFrameV2(32, payload, 0, 2, 1)
  }
  return [beat(1), ...Array.from({ length: 431 }, () => foreign(28)), foreign(7 + extraByte), beat(2)]
    .map(packet => ({ at: 0, packet }))
}

test('8N1 counts other systems and preserves the exact heartbeat deadline across a burst', () => {
  const packets = burst(0)
  const rates = modelSerialBudget(packets)
  expect(rates.map(row => row.baud)).toEqual([57600, 115200, 230400, 460800, 921600])
  expect(rates[0]).toMatchObject({ reason: 'heartbeat-expired', heartbeats: 1 })
  expect(rates[1]).toMatchObject({ reason: 'stopped', packetsRead: packets.length, heartbeats: 2, maxHeartbeatGapMs: 1500 })
  expect(rates[1]!.maxWaitMs).toBe(1500)
  expect(rates[1]!.drainMs).toBeCloseTo(1500 + 21 * 10000 / 115200, 9)
  expect(modelSerialBudget(burst(1))[1]).toMatchObject({ reason: 'heartbeat-expired', heartbeats: 1 })
  for (const rate of rates) {
    expect(rate.positionTiming.sourceAgeUpperBoundMs).toBeNull()
    expect(rate.physicalCommands || rate.positionHealthy).toBe(false)
  }
})

test('idle time clears the queue without saving credit or reopening a timed-out stream', () => {
  const packets = burst(1)
  packets.push({ at: 4000, packet: packets[0]!.packet })
  const rate = modelSerialBudget(packets)[1]!
  expect(rate.heartbeats).toBe(1)
  expect(rate.drainMs).toBeCloseTo(21 * 10000 / rate.baud, 9)
  expect(rate.maxWaitMs).toBeGreaterThan(1500)
  expect(() => modelSerialBudget(packets.reverse())).toThrow()
  expect(() => modelSerialBudget([{ ...packets[0]!, at: NaN }])).toThrow()
  expect(() => modelSerialBudget([])).toThrow()
})

test('a bounded transmitter can sustain every heartbeat while losing every battery reading', () => {
  const packets = []
  for (let n = 0; n < 4; n++) {
    const at = n * 1000
    const pos = Buffer.alloc(28), battery = Buffer.alloc(31)
    pos.writeUInt32LE(1000 + at)
    pos.writeFloatLE(0.25, 24)
    battery[30] = 80
    packets.push({ at, packet: encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), n * 3, 1, 1) },
      { at, packet: encodeFrameV2(32, pos, n * 3 + 1, 1, 1) },
      { at, packet: encodeFrameV2(1, battery, n * 3 + 2, 1, 1) })
  }
  for (const row of modelSerialBudget(packets, 103)) {
    expect(row).toMatchObject({
      reason: 'stopped', packets: 12, packetsRead: 8, heartbeats: 4, positions: 4, batteries: 0,
      firstDropMs: 0, droppedPackets: 4, droppedBytes: 172, peakBytes: 61,
      firstFreshMs: null, freshMs: 0, recoveredGaps: 0, physicalCommands: false, positionHealthy: false,
    })
  }
  const control = modelSerialBudget(packets)
  for (const [i, row] of modelSerialBudget(packets, 104).entries()) {
    expect(row).toEqual({ ...control[i]!, capacityBytes: 104 })
    expect(row).toMatchObject({ peakBytes: 104, droppedPackets: 0, firstDropMs: null, knownBatteries: 4 })
    expect(row.freshMs).toBeGreaterThan(2900)
  }
})

test('a partially transmitted byte occupies its slot and a dropped packet consumes no wire time', () => {
  const first = burst(0)[0]!
  const packet = first.packet
  const at = packet.length * 10000 / 115200
  const row = modelSerialBudget([first, { at: at - 0.001, packet }, { at, packet }], packet.length)[1]!
  expect(row).toMatchObject({ packetsRead: 2, peakBytes: 21, droppedPackets: 1, droppedBytes: 21,
    firstDropMs: at - 0.001, maxWaitMs: 0, drainMs: at })
})

test('late oversize arrivals expire a silent receiver and cannot make drain time negative', () => {
  const first = burst(0)[0]!
  const tail = { at: 2000, packet: burst(0)[1]!.packet }
  for (const row of modelSerialBudget([first, tail], first.packet.length))
    expect(row).toMatchObject({ reason: 'heartbeat-expired', heartbeats: 1, packetsRead: 1, droppedPackets: 1,
      firstDropMs: 2000, durationMs: 2000, drainMs: 0 })
  for (const row of modelSerialBudget([first, tail], 1))
    expect(row).toMatchObject({ packetsRead: 0, droppedPackets: 2, peakBytes: 0, firstDropMs: 0, drainMs: 0, freshMs: 0 })
  for (const limit of [0, -1, 1.5, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1])
    expect(() => modelSerialBudget([first], limit)).toThrow()
})

test('the transmitter continues accounting after receiver expiry without reopening it', () => {
  const first = burst(0)[0]!
  const late = { ...first, at: 2000 }
  const last = { ...first, at: 3000 }
  for (const row of modelSerialBudget([first, late, last, last, last], first.packet.length * 2)) {
    expect(row).toMatchObject({ reason: 'heartbeat-expired', heartbeats: 1, packetsRead: 1,
      peakBytes: 42, droppedPackets: 1, droppedBytes: 21, firstDropMs: 3000 })
    expect(row.drainMs).toBeCloseTo(42 * 10000 / row.baud, 8)
  }
})
