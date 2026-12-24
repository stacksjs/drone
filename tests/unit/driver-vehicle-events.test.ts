import { expect, test } from 'bun:test'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { createSerialStream } from '../../resources/functions/drone/drivers/serial-stream'
import { createVehicleEventLog, px4EventId, vehicleEventLimits } from '../../resources/functions/drone/drivers/vehicle-events'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import vectors from '../fixtures/drivers/wire.json'

/** Little-endian fields in the order MAVLink sorts them. */
function eventPayload(sequence: number, { id = 0x1000001, level = 6, bootMs = 1234, to = [0, 0], data = [] as number[] } = {}) {
  const payload = new Uint8Array(53), view = new DataView(payload.buffer)
  view.setUint32(0, id, true); view.setUint32(4, bootMs, true); view.setUint16(8, sequence, true)
  payload.set([...to, 0x60 | level], 10); payload.set(data, 13)
  return payload
}
function currentPayload(sequence: number, reset = false) { const p = new Uint8Array(3); new DataView(p.buffer).setUint16(0, sequence, true); p[2] = Number(reset); return p }
function refusal(sequence: number, to = [245, 191]) { const p = new Uint8Array(7); new DataView(p.buffer).setUint16(0, sequence, true); p.set(to, 4); return p }
const frame = (id: number, payload: Uint8Array) => decodeDatagram(encodeFrameV2(id, payload, 0, 1, 1))[0]!
const heartbeat = Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)

function log(repairs = true) {
  const requests: number[][] = [], events = createVehicleEventLog(repairs ? (payload) => { const v = new DataView(payload.buffer); requests.push([v.getUint16(0, true), v.getUint16(2, true), payload[4]!, payload[5]!]) } : undefined)
  return { events, requests, event: (sequence: number, options = {}, atMs = 0) => events.receive(frame(410, eventPayload(sequence, options)), atMs), current: (sequence: number, reset = false, atMs = 0) => events.receive(frame(411, currentPayload(sequence, reset)), atMs), sequences: () => events.since().map(event => event.sequence) }
}

test('event checksum seeds and IDs follow from their published definitions', () => {
  const seed = (name: string, fields: [string, string, number?][]) => {
    let crc = 0xFFFF
    const bytes = [...new TextEncoder().encode(`${name} `), ...fields.flatMap(([type, field, length]) => [...new TextEncoder().encode(`${type} ${field} `), ...length ? [length] : []])]
    for (const byte of bytes) { let t = (byte ^ crc) & 0xFF; t = (t ^ (t << 4)) & 0xFF; crc = ((crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xFFFF }
    return (crc & 0xFF) ^ (crc >> 8)
  }
  expect(seed('EVENT', [['uint32_t', 'id'], ['uint32_t', 'event_time_boot_ms'], ['uint16_t', 'sequence'], ['uint8_t', 'destination_component'], ['uint8_t', 'destination_system'], ['uint8_t', 'log_levels'], ['uint8_t', 'arguments', 40]])).toBe(160)
  expect(seed('CURRENT_EVENT_SEQUENCE', [['uint16_t', 'sequence'], ['uint8_t', 'flags']])).toBe(106)
  expect(seed('REQUEST_EVENT', [['uint16_t', 'first_sequence'], ['uint16_t', 'last_sequence'], ['uint8_t', 'target_system'], ['uint8_t', 'target_component']])).toBe(33)
  expect(seed('RESPONSE_EVENT_ERROR', [['uint16_t', 'sequence'], ['uint16_t', 'sequence_oldest_available'], ['uint8_t', 'target_system'], ['uint8_t', 'target_component'], ['uint8_t', 'reason']])).toBe(77)
  // FNV-1a of "a" is a published test vector.
  expect(px4EventId('a')).toBe((0xE40C292C & 0xFFFFFF) + 0x1000000)
  expect(() => px4EventId('')).toThrow('Invalid event name')
})

test('events keep their number, urgency, time and arguments across the counter wrap', () => {
  const l = log()
  l.event(65535, { id: px4EventId('commander_armed_by'), level: 4, bootMs: 98765, data: [1, 2, 3] })
  l.event(0, { level: 8 }); l.event(0); l.event(1, { level: 9 }); l.event(2, { to: [100, 0] }); l.event(3)
  expect(l.events.since()[0]).toMatchObject({ arrival: 1, sequence: 65535, id: px4EventId('commander_armed_by'), severity: 'warning', bootMs: 98765 })
  expect([...l.events.since()[0]!.arguments]).toEqual([1, 2, 3, ...new Array(37).fill(0)])
  // A repeat, a disabled event and one for another component are counted in sequence but not shown.
  expect(l.events.since().map(event => [event.sequence, event.severity])).toEqual([[65535, 'warning'], [0, 'protocol'], [3, 'info']])
  expect(l.events.since(2)).toHaveLength(1)
  expect(l.events.counts()).toEqual({ received: 3, waiting: 0, lost: 0, discarded: 0 })
})

test('a gap is requested as one run, recovered, or reported as lost', () => {
  const l = log()
  l.event(65533); l.event(1)
  l.events.tick(0, false)
  expect(l.requests).toEqual([])
  l.events.tick(0, true); l.events.tick(100, true)
  expect(l.requests).toEqual([[65534, 0, 1, 1]])
  l.event(65534); l.event(0)
  l.events.receive(frame(413, refusal(65535, [100, 1])), 0)
  expect(l.events.counts()).toMatchObject({ waiting: 1, lost: 0 })
  l.events.receive(frame(413, refusal(65535)), 0)
  expect(l.sequences()).toEqual([65533, 1, 65534, 0])
  expect(l.events.counts()).toMatchObject({ waiting: 0, lost: 1 })

  // The regular broadcast reveals a loss even when no later event does. A silent vehicle ends the retries.
  l.current(2)
  for (let t = 1000; t <= 4000; t += 100) l.events.tick(t, true)
  expect(l.requests.slice(1)).toEqual(new Array(vehicleEventLimits.attempts).fill([2, 2, 1, 1]))
  expect(l.events.counts()).toMatchObject({ waiting: 0, lost: 2 })
})

test('joining late, reordering, a restart and a huge jump do not invent or hide losses', () => {
  const late = log()
  late.current(500); late.current(499); late.event(501)
  expect(late.events.counts()).toMatchObject({ waiting: 0, lost: 0, received: 1 })

  // PX4 announces its first event with a reset flag just before sending it.
  const first = log()
  first.current(65525, true); first.current(65526, true); first.event(65526); first.current(65526, true)
  expect(first.events.counts()).toEqual({ received: 1, waiting: 0, lost: 0, discarded: 0 })
  const dropped = log()
  dropped.current(65526, true); dropped.current(65526)
  expect(dropped.events.counts()).toMatchObject({ waiting: 1 })

  const jump = log()
  jump.event(10); jump.event(1010)
  expect(jump.events.counts()).toMatchObject({ waiting: vehicleEventLimits.missing, lost: 999 - vehicleEventLimits.missing })
  jump.current(3, true)
  expect(jump.events.counts()).toMatchObject({ waiting: 0, lost: 999 })
})

test('software reports and routine events make room before a critical one', () => {
  const l = log()
  l.event(0, { level: 2 })
  for (let i = 1; i <= 300; i++) l.event(i, { level: i % 2 ? 8 : 6 })
  const kept = l.events.since()
  expect(kept).toHaveLength(vehicleEventLimits.retained)
  expect(kept[0]).toMatchObject({ sequence: 0, severity: 'critical' })
  expect(kept.filter(event => event.severity === 'protocol').length).toBeLessThan(3)
  expect(l.events.counts()).toEqual({ received: 301, waiting: 0, lost: 0, discarded: 301 - vehicleEventLimits.retained })
})

test('a simulated session asks for a lost event only after discovery, and a receive-only link never does', async () => {
  for (const kind of ['sitl', 'telemetry-only'] as const) {
    let now = 0, seq = 0
    const sent: { id: number, payload: Uint8Array }[] = []
    const protocol = createDriverProtocol({ driver: 'px4', kind, systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { sent.push({ id, payload: payload.slice() }) } })
    const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, 1, 1))[0]!)
    deliver(0, heartbeat); deliver(410, eventPayload(5)); deliver(410, eventPayload(7))
    now = 600; protocol.tick()
    expect(sent).toEqual([])
    expect(protocol.eventCounts()).toMatchObject({ received: 2, waiting: 1 })
    if (kind === 'telemetry-only') {
      now = 1400; deliver(0, heartbeat); now = 2100; protocol.tick()
      expect(protocol.eventCounts()).toEqual({ received: 2, waiting: 0, lost: 1, discarded: 0 })
      expect(sent).toEqual([])
      continue
    }
    const discovered = protocol.discover(), version = decodeDatagram(Uint8Array.fromHex(vectors.packets.version))[0]!.payload.slice(), ack = new Uint8Array(10)
    new DataView(version.buffer).setBigUint64(0, 57404n, true)
    new DataView(ack.buffer).setUint16(0, 512, true); ack.set([245, 191], 8)
    deliver(148, version); deliver(77, ack); await discovered
    protocol.tick()
    const requests = sent.filter(packet => packet.id === 412)
    expect(requests.map(packet => [...packet.payload])).toEqual([[6, 0, 6, 0, 1, 1]])
    // The request is a valid packet for the pinned definition.
    expect(decodeDatagram(encodeFrameV2(412, requests[0]!.payload))[0]!.id).toBe(412)
    deliver(410, eventPayload(6))
    expect(protocol.events().map(event => event.sequence)).toEqual([5, 7, 6])
    expect(protocol.eventCounts()).toMatchObject({ waiting: 0, lost: 0 })
  }
})

test('the serial reader reports events and their gaps', () => {
  let now = 0
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  stream.push(encodeFrameV2(0, heartbeat, 0, 1, 1))
  stream.push(encodeFrameV2(410, eventPayload(1), 1, 1, 1))
  stream.push(encodeFrameV2(411, currentPayload(2), 2, 1, 1))
  now = 1200; stream.push(encodeFrameV2(0, heartbeat, 3, 1, 1))
  now = 2100; stream.active()
  expect(stream.events()).toHaveLength(1)
  expect(stream.eventCounts()).toMatchObject({ received: 1, waiting: 0, lost: 1 })
  stream.close()
})
