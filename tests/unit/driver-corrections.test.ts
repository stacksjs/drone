import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { expect, test } from 'bun:test'
import { correctionChecksum, correctionLimits, correctionPackets, createCorrectionReader, parseCorrectionFrame } from '../../resources/functions/drone/drivers/corrections'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import vectors from '../fixtures/drivers/wire.json'

/** The example base position message printed in the RTCM 10403 standard. */
const example = Uint8Array.fromHex('D300133ED7D30202980EDEEF34B4BD62AC0941986F33360B98')
/** A valid message of an exact total size. */
function message(size: number, type = 4000) {
  const bytes = Uint8Array.from({ length: size }, (_, i) => i * 7 & 0x7F), length = size - 6
  bytes.set([0xD3, length >> 8, length & 255, type >> 4, (type & 15) << 4])
  const crc = correctionChecksum(bytes.subarray(0, -3))
  bytes.set([crc >> 16, crc >> 8 & 255, crc & 255], size - 3)
  return bytes
}
/** Rebuilds one message by the rule in the MAVLink definition, from packets in any order. */
function rebuild(packets: Uint8Array[]) {
  const parts = new Map(packets.map(packet => [packet[0]! >> 1 & 3, packet.slice(2, 2 + packet[1]!)]))
  if (packets.length === 1 && !(packets[0]![0]! & 1)) return parts.get(0)!
  const joined: number[] = []
  for (let i = 0; i < 4; i++) {
    const part = parts.get(i)
    if (!part) return null
    joined.push(...part)
    if (part.length < 180) break
  }
  return Uint8Array.from(joined)
}

test('messages are found in a stream however it is cut, with other data around them', () => {
  const stream = Uint8Array.from([0xD3, 0xFF, 1, 2, ...example, 0x24, 0x47, ...message(300), ...example])
  for (const size of [1, 2, 3, 7, 64, stream.length]) {
    const reader = createCorrectionReader(), found: number[] = []
    for (let at = 0; at < stream.length; at += size) for (const frame of reader.push(stream.subarray(at, at + size))) found.push(frame.type, frame.bytes.length)
    expect(found).toEqual([1005, 25, 4000, 300, 1005, 25])
    expect(reader.counts()).toEqual({ frames: 3, checksumErrors: 0, discardedBytes: 6 })
  }
})

test('a damaged message is dropped without losing the one behind it', () => {
  const damaged = message(40); damaged[10]! ^= 1
  // This length claims bytes that belong to the next message.
  const long = message(40); long[2] = 50
  for (const bad of [damaged, long]) {
    const reader = createCorrectionReader()
    expect(reader.push(Uint8Array.from([...bad, ...example, ...example])).map(frame => frame.type)).toEqual([1005, 1005])
    expect(reader.counts()).toMatchObject({ frames: 2, checksumErrors: 1, discardedBytes: bad.length })
  }
  for (const bad of [damaged, example.slice(0, -1), Uint8Array.from([...example, 0]), new Uint8Array(0)]) expect(() => parseCorrectionFrame(bad)).toThrow('Not one complete RTCM 3 message')
})

test('a start byte inside a damaged message delays the ones behind it but loses none', () => {
  // The standard's example contains 0xD3 again, followed by what reads as a length of 514.
  const damaged = example.slice(), reader = createCorrectionReader()
  damaged[10]! ^= 1
  expect(reader.push(Uint8Array.from([...damaged, ...example]))).toEqual([])
  let found = 0
  for (let i = 0; i < 30; i++) found += reader.push(example).length
  expect(found).toBe(31)
  expect(reader.counts()).toEqual({ frames: 31, checksumErrors: 2, discardedBytes: 25 })
})

test('packets rebuild to the same message, and exact multiples end with an empty fragment', () => {
  for (const [size, packets, last] of [[25, 1, 25], [179, 1, 179], [180, 2, 0], [181, 2, 1], [360, 3, 0], [540, 4, 0], [719, 4, 179], [720, 4, 180]] as const) {
    const bytes = message(size), sent = correctionPackets(bytes, 33)
    expect([sent.length, sent.at(-1)![1]]).toEqual([packets, last])
    expect(sent.every(packet => packet.length === 182 && packet[0]! >> 3 === 1)).toBe(true)
    expect(rebuild(sent.toReversed())).toEqual(bytes)
  }
  expect(() => correctionPackets(message(721), 0)).toThrow('cannot be relayed')
})

async function session(driver: AutopilotDriverId) {
  let now = 0
  const sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) } })
  const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, 0, 1, 1))[0]!)
  const heartbeat = () => deliver(0, Uint8Array.of(0, 0, 0, 0, 2, driver === 'ardupilot' ? 3 : 12, 0, 4, 3))
  heartbeat()
  expect(() => protocol.relayCorrection(example, 0)).toThrow('capability discovery')
  const discovered = protocol.discover(), version = decodeDatagram(Uint8Array.fromHex(vectors.packets.version))[0]!.payload.slice()
  new DataView(version.buffer).setBigUint64(0, 8204n | (driver === 'px4' ? 16n : 131072n), true)
  const ack = new Uint8Array(10); new DataView(ack.buffer).setUint16(0, 512, true); ack.set([245, 191], 8)
  deliver(148, version); deliver(77, ack); await discovered
  sent.length = 0
  return { protocol, sent, advance(ms: number) { now += ms; heartbeat() } }
}

test('corrections go out beside a running transaction, each with its own sequence', async () => {
  const s = await session('px4'), listing = s.protocol.listParameters().catch(error => error)
  s.sent.length = 0
  for (let i = 0; i < 33; i++) expect(s.protocol.relayCorrection(i % 2 ? example : message(200), 0)).toEqual({ type: i % 2 ? 1005 : 4000, packets: i % 2 ? 1 : 2, acknowledged: false })
  expect(s.sent.every(packet => packet.id === 233)).toBe(true)
  const sequences = s.sent.map(({ payload }) => payload[0]! >> 3)
  expect(sequences.slice(0, 5)).toEqual([0, 0, 1, 2, 2])
  expect(sequences.slice(-2)).toEqual([0, 0])
  expect(s.protocol.snapshot().active?.key).toBe('parameters')
  s.protocol.close(); await listing
  expect(() => s.protocol.relayCorrection(example, 0)).toThrow()
})

test('old, undated, damaged and physical corrections are not sent', async () => {
  const s = await session('ardupilot')
  for (let i = 0; i < 6; i++) s.advance(1000)
  s.sent.length = 0
  expect(s.protocol.relayCorrection(example, 6000 - correctionLimits.maxAgeMs).packets).toBe(1)
  for (const receivedAtMs of [6000 - correctionLimits.maxAgeMs - 1, 6001, NaN]) expect(() => s.protocol.relayCorrection(example, receivedAtMs)).toThrow('too old')
  expect(() => s.protocol.relayCorrection(example.slice(1), 6000)).toThrow('Not one complete')
  expect(() => s.protocol.relayCorrection(message(1000), 6000)).toThrow('cannot be relayed')
  expect(s.sent).toHaveLength(1)
  let sent = 0
  const physical = createDriverProtocol({ driver: 'px4', kind: 'telemetry-only', systemId: 1, componentId: 1, now: () => 0, transmit() { sent++ } })
  expect(() => physical.relayCorrection(example, 0)).toThrow('receive-only')
  expect(sent).toBe(0)
})
