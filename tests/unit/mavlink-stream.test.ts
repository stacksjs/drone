import { expect, test } from 'bun:test'
import fixtures from '../fixtures/mavlink.json'
import sih from '../fixtures/px4-sih-stream.json'
import vectors from '../fixtures/drivers/wire.json'
import { createMavlinkStreamDecoder, encodeFrame, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import { createMavlinkSigning } from '../../resources/functions/drone/drivers/signing'

test('a stream reconstructs independent v1 and v2 wire fixtures across every split', () => {
  const packets = [fixtures.v1Heartbeat, fixtures.v2Heartbeat].map(hex => Buffer.from(hex, 'hex'))
  for (const packet of packets) {
    for (let split = 0; split <= packet.length; split++) {
      const decoder = createMavlinkStreamDecoder()
      const frames = [...decoder.push(packet.subarray(0, split)), ...decoder.push(packet.subarray(split))]
      expect(frames).toHaveLength(1)
      expect(frames[0]!.id).toBe(0)
      expect(frames[0]!.systemId).toBe(1)
      expect(decoder.retainedBytes).toBe(0)
    }
  }
})

test('handled and unhandled PX4 messages leave the next position available at every byte boundary', () => {
  // Consecutive HIGHRES_IMU and LOCAL_POSITION_NED packets from disarmed PX4 1.18.0 SIH. The decoder skips
  // HIGHRES_IMU and reads EXTENDED_SYS_STATE.
  const imu = Buffer.from(sih.imu, 'hex')
  const position = Buffer.from(sih.position, 'hex')
  const state = Buffer.from(sih.state, 'hex')
  const cases: [Buffer, number[][]][] = [[imu, [[32, 108]]], [state, [[245, 86], [32, 108]]]]
  for (const [prefix, read] of cases) {
    const wire = Buffer.concat([prefix, position])
    for (let split = 0; split <= wire.length; split++) {
      const decoder = createMavlinkStreamDecoder()
      const frames = [...decoder.push(wire.subarray(0, split)), ...decoder.push(wire.subarray(split))]
      expect(frames.map(f => [f.id, f.sequence])).toEqual(read)
      expect(decoder.retainedBytes).toBe(0)
    }
  }
})

test('unsupported v1 and v2 message bodies cannot supply nested heartbeats', () => {
  const inner = Buffer.from(fixtures.v1Heartbeat, 'hex')
  const real = Buffer.from(fixtures.v2Heartbeat, 'hex')
  for (const header of [[0xFE, inner.length, 0, 1, 1, 200], [0xFD, inner.length, 0, 0, 0, 1, 1, 0, 0, 1]]) {
    const wire = Buffer.concat([Buffer.from(header), inner, Buffer.alloc(2), real])
    const decoder = createMavlinkStreamDecoder()
    const frames = Array.from(wire).flatMap(byte => decoder.push(Uint8Array.of(byte)))
    expect(frames.map(f => f.version)).toEqual([2])
    expect(decoder.retainedBytes).toBe(0)
  }
})

test('a bounded stream resynchronizes noise and damaged length or CRC without trusting them', () => {
  const valid = Buffer.from(fixtures.v2Heartbeat, 'hex')
  for (const field of [1, valid.length - 1]) {
    const damaged = Buffer.from(valid); damaged[field] = field === 1 ? 255 : damaged[field]! ^ 1
    const decoder = createMavlinkStreamDecoder()
    const bytes = Buffer.concat([Buffer.from([7, 0, 8]), damaged, valid, Buffer.alloc(280)])
    expect(decoder.push(bytes).map(frame => frame.id)).toEqual([0])
    expect(decoder.retainedBytes).toBe(0)
  }
  const decoder = createMavlinkStreamDecoder()
  expect(decoder.push(Buffer.alloc(65_536, 0xFD))).toEqual([])
  expect(decoder.retainedBytes).toBeLessThan(280)
  expect(() => decoder.push(Buffer.alloc(65_537))).toThrow('65536')
  decoder.reset()
  expect(decoder.retainedBytes).toBe(0)
  expect(decoder.push(valid)).toHaveLength(1)
})

test('a damaged heartbeat ending in FD cannot delay a following signed envelope and valid heartbeat', () => {
  const payload = Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)
  const broken = encodeFrame(0, payload, 3, 1, 1)
  broken[8] = 1
  expect(broken.at(-1)).toBe(0xFD)
  const inner = encodeFrame(0, payload, 7, 1, 1)
  const data = new Uint8Array(31)
  data.set(inner)
  const signing = createMavlinkSigning({ key: new Uint8Array(32), linkId: 1, timestamp: () => 100n })
  const signed = encodeFrameV2(1, data, 4, 1, 1, signing)
  const wire = Buffer.concat([broken, signed, encodeFrame(0, payload, 255, 1, 1)])
  for (let i = 0; i <= wire.length; i++) {
    const decoder = createMavlinkStreamDecoder()
    const frames = [...decoder.push(wire.subarray(0, i)), ...decoder.push(wire.subarray(i))]
    expect(frames.map(f => f.sequence)).toEqual([255])
    expect(decoder.retainedBytes).toBe(0)
  }
})

test('fragmented signed wire vectors verify once, reject replay, tamper and unsigned downgrade', () => {
  const signed = Buffer.from(vectors.packets.signedHeartbeat, 'hex')
  for (let split = 0; split <= signed.length; split++) {
    const signing = createMavlinkSigning({ key: Uint8Array.from({ length: 32 }, (_, i) => i), linkId: 7, timestamp: () => 1000000n })
    const decoder = createMavlinkStreamDecoder(signing)
    expect([...decoder.push(signed.subarray(0, split)), ...decoder.push(signed.subarray(split))]).toHaveLength(1)
    expect(decoder.push(signed)).toEqual([])
    const altered = Buffer.from(signed); altered[altered.length - 1]! ^= 1
    expect(decoder.push(altered)).toEqual([])
    expect(decoder.push(Buffer.from(fixtures.v2Heartbeat, 'hex'))).toEqual([])
    decoder.reset() // Framing reset must not reset authenticated replay watermarks.
    expect(decoder.push(signed)).toEqual([])
  }
})

test('timed decoding keeps the correct first byte across CRC recovery, coalescing and reset', () => {
  const valid = Buffer.from(fixtures.v2Heartbeat, 'hex')
  const damaged = Buffer.from(valid)
  damaged[1] = 255
  const decoder = createMavlinkStreamDecoder()
  expect(decoder.push(damaged, 0)).toEqual([])
  expect(decoder.push(valid, 12.5)).toEqual([])
  const recovered = decoder.push(Buffer.concat([Buffer.alloc(280), valid]), 2013)
  expect(recovered.map(frame => frame.firstByteMs)).toEqual([12.5, 2013])
  decoder.push(valid.subarray(0, 1), 2020)
  decoder.reset()
  expect(decoder.push(valid, 2030)[0]!.firstByteMs).toBe(2030)
  expect(decoder.push(valid)[0]).not.toHaveProperty('firstByteMs')
})
