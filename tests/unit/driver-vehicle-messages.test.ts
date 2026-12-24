import type { VehicleMessage } from '../../resources/functions/drone/drivers/vehicle-messages'
import { expect, test } from 'bun:test'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { createSerialStream } from '../../resources/functions/drone/drivers/serial-stream'
import { createVehicleMessageLog, vehicleMessageLimits } from '../../resources/functions/drone/drivers/vehicle-messages'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'

const heartbeat = (autopilot = 3) => Uint8Array.of(0, 0, 0, 0, 2, autopilot, 0, 4, 3)
/** STATUSTEXT as its definition lays it out. `id` and `chunk` are the MAVLink 2 extension. */
function statustext(severity: number, text: string, id = 0, chunk = 0) {
  const payload = new Uint8Array(54)
  payload[0] = severity
  payload.set(new TextEncoder().encode(text).subarray(0, 50), 1)
  new DataView(payload.buffer).setUint16(51, id, true)
  payload[53] = chunk
  return payload
}
const frame = (payload: Uint8Array, sequence = 0) => decodeDatagram(encodeFrameV2(253, payload, sequence, 1, 1))[0]!
/** A long message as both firmwares split it: a text of whole pieces ends with an empty one. */
const split = (severity: number, text: string, id: number) => Array.from({ length: Math.floor(text.length / 50) + 1 }, (_, i) => frame(statustext(severity, text.slice(i * 50, i * 50 + 50), id, i)))
const brief = (messages: VehicleMessage[]) => messages.map(({ severity, text, complete, count }) => ({ severity, text, complete, count }))

test('the message checksum seed follows from its published definition', () => {
  // MAVLink derives CRC_EXTRA from the name and base fields, so a wrong layout cannot decode a real packet.
  const seed = (definition: string, arrayLength?: number) => {
    let crc = 0xFFFF
    for (const byte of [...new TextEncoder().encode(definition), ...arrayLength === undefined ? [] : [arrayLength]]) {
      let t = (byte ^ crc) & 0xFF
      t = (t ^ (t << 4)) & 0xFF
      crc = ((crc >> 8) ^ (t << 8) ^ (t << 3) ^ (t >> 4)) & 0xFFFF
    }
    return (crc & 0xFF) ^ (crc >> 8)
  }
  expect(seed('HEARTBEAT uint32_t custom_mode uint8_t type uint8_t autopilot uint8_t base_mode uint8_t system_status uint8_t mavlink_version ')).toBe(50)
  expect(seed('STATUSTEXT uint8_t severity char text ', 50)).toBe(83)
})

test('short, repeated and full-length messages keep their words and urgency', () => {
  const log = createVehicleMessageLog(), full = 'x'.repeat(50)
  log.receive(frame(statustext(2, 'PreArm: Compass not calibrated')), 100)
  log.receive(frame(statustext(6, full)), 200)
  log.receive(frame(statustext(2, 'PreArm: Compass not calibrated')), 30_100)
  expect(brief(log.since())).toEqual([
    { severity: 'info', text: full, complete: true, count: 1 },
    { severity: 'critical', text: 'PreArm: Compass not calibrated', complete: true, count: 2 },
  ])
  expect(log.since().at(-1)).toMatchObject({ sequence: 3, firstAtMs: 100, lastAtMs: 30_100 })
  // A reader that has seen everything gets only the repeat.
  expect(log.since(2)).toHaveLength(1)
  expect(log.since(3)).toEqual([])
})

test('long messages join in any order, once, and a lost piece is shown', () => {
  const words = 'Battery 1 is low and the vehicle will return home now. Clear the landing area and stay away from the propellers.'
  const pieces = split(1, words, 7), log = createVehicleMessageLog()
  expect(pieces).toHaveLength(3)
  for (const piece of [pieces[2]!, pieces[0]!, pieces[1]!, pieces[2]!]) log.receive(piece, 0)
  log.tick(vehicleMessageLimits.chunkWaitMs)
  expect(brief(log.since())).toEqual([{ severity: 'alert', text: words, complete: true, count: 1 }])

  const lossy = createVehicleMessageLog()
  lossy.receive(pieces[0]!, 0); lossy.receive(pieces[2]!, 10)
  expect(lossy.since()).toEqual([])
  lossy.tick(10 + vehicleMessageLimits.chunkWaitMs)
  expect(brief(lossy.since())).toEqual([{ severity: 'alert', text: `${words.slice(0, 50)} [missing] ${words.slice(100)}`, complete: false, count: 1 }])

  const cut = createVehicleMessageLog()
  cut.receive(pieces[0]!, 0)
  // A new message under the same ID ends the old one instead of mixing them.
  for (const piece of split(6, 'y'.repeat(100), 7)) cut.receive(piece, 5)
  expect(brief(cut.since())).toEqual([
    { severity: 'alert', text: `${words.slice(0, 50)} [missing]`, complete: false, count: 1 },
    { severity: 'info', text: 'y'.repeat(100), complete: true, count: 1 },
  ])
})

test('a flood cannot push out an emergency, exhaust memory or reach a terminal', () => {
  const log = createVehicleMessageLog()
  log.receive(frame(statustext(0, 'Crash: disarming')), 0)
  for (let i = 1; i <= 500; i++) log.receive(frame(statustext(6, `notice ${i}`)), i)
  expect(log.since()).toHaveLength(vehicleMessageLimits.retained)
  expect(log.since()[0]).toMatchObject({ severity: 'emergency', text: 'Crash: disarming' })
  expect(log.since().at(-1)!.text).toBe('notice 500')
  expect(log.discarded).toBe(500 + 1 - vehicleMessageLimits.retained)
  // Pieces that never finish are bounded too.
  for (let id = 1; id <= 100; id++) log.receive(frame(statustext(4, 'z'.repeat(50), id, 0)), 600)
  expect(log.since().filter(message => !message.complete)).toHaveLength(1)

  const odd = createVehicleMessageLog()
  odd.receive(frame(statustext(3, '\x1B[2Jfake\r\nprompt')), 0)
  odd.receive(frame(statustext(8, 'no such severity')), 0)
  odd.receive(frame(statustext(3, '')), 0)
  odd.receive(frame(statustext(3, 'q', 3, vehicleMessageLimits.chunks)), 0)
  expect(brief(odd.since())).toEqual([{ severity: 'error', text: '\uFFFD[2Jfake  prompt', complete: true, count: 1 }])
  // PX4 marks a notice it also sends as an event with a final tab.
  odd.receive(frame(statustext(6, 'Takeoff detected\t')), 0)
  expect(odd.since().at(-1)!.text).toBe('Takeoff detected')
})

test('a receive-only link hears its own autopilot, sends nothing and keeps the words after loss', () => {
  let now = 0, sent = 0
  const protocol = createDriverProtocol({ driver: 'ardupilot', kind: 'telemetry-only', systemId: 1, componentId: 1, now: () => now, transmit() { sent++ } })
  const say = (text: string, component = 1) => protocol.receive(decodeDatagram(encodeFrameV2(253, statustext(4, text), 0, 1, component))[0]!)
  say('before any heartbeat')
  protocol.receive(decodeDatagram(encodeFrameV2(0, heartbeat(), 0, 1, 1))[0]!)
  say('another component', 100)
  now = 1000
  say('Battery failsafe')
  now = 5000
  protocol.tick()
  expect(protocol.faulted).toBe(true)
  say('after the session ended')
  expect(brief(protocol.messages())).toEqual([{ severity: 'warning', text: 'Battery failsafe', complete: true, count: 1 }])
  expect(protocol.messages()[0]!.lastAtMs).toBe(1000)
  expect(sent).toBe(0)
})

test('the serial reader gives messages to its operator but not to the shareable receipt', () => {
  let now = 0
  const stream = createSerialStream({ driver: 'ardupilot', now: () => now })
  stream.push(encodeFrameV2(253, statustext(6, 'too early'), 0, 1, 1))
  stream.push(encodeFrameV2(0, heartbeat(), 1, 1, 1))
  now = 500
  // One packet split across two reads.
  const packet = encodeFrameV2(253, statustext(6, 'Pixhawk6C 00370041 3432510F'), 2, 1, 1)
  stream.push(packet.subarray(0, 20)); stream.push(packet.subarray(20))
  expect(brief(stream.messages())).toEqual([{ severity: 'info', text: 'Pixhawk6C 00370041 3432510F', complete: true, count: 1 }])
  stream.close()
  expect(JSON.stringify(stream.report())).not.toContain('Pixhawk')
  // A vehicle that only talks has no heartbeat, position or battery to show for it.
  expect(stream.report().heartbeat.count).toBe(1)
})
