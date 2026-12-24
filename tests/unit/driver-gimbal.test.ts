import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { expect, test } from 'bun:test'
import { gimbalPayload, parseGimbalAttitude } from '../../resources/functions/drone/drivers/gimbal'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import vectors from '../fixtures/drivers/wire.json'

/** GIMBAL_DEVICE_ATTITUDE_STATUS built from separate turns about each axis: yaw, then pitch, then roll. */
function status(rollDeg: number, pitchDeg: number, yawDeg: number, { flags = 32, gimbal = 1, scale = 1 } = {}) {
  const multiply = ([a, b, c, d]: number[], [e, f, g, h]: number[]) => [a! * e! - b! * f! - c! * g! - d! * h!, a! * f! + b! * e! + c! * h! - d! * g!, a! * g! - b! * h! + c! * e! + d! * f!, a! * h! + b! * g! - c! * f! + d! * e!]
  const half = (degrees: number) => degrees * Math.PI / 360
  const q = multiply(multiply([Math.cos(half(yawDeg)), 0, 0, Math.sin(half(yawDeg))], [Math.cos(half(pitchDeg)), 0, Math.sin(half(pitchDeg)), 0]), [Math.cos(half(rollDeg)), Math.sin(half(rollDeg)), 0, 0])
  const payload = new Uint8Array(49), view = new DataView(payload.buffer)
  view.setUint32(0, 4321, true)
  q.forEach((value, i) => view.setFloat32(4 + i * 4, value * scale, true))
  view.setUint16(36, flags, true); payload[48] = gimbal
  return payload
}
const frame = (payload: Uint8Array) => decodeDatagram(encodeFrameV2(285, payload, 0, 1, 1))[0]!

async function session(driver: AutopilotDriverId, flags = 8204n) {
  let now = 0, seq = 0
  const sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) } })
  const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, 1, 1))[0]!)
  const heartbeat = () => deliver(0, Uint8Array.of(0, 0, 0, 0, 2, driver === 'ardupilot' ? 3 : 12, 0, 4, 3))
  const ack = (command: number, result = 0) => { const p = new Uint8Array(10); new DataView(p.buffer).setUint16(0, command, true); p[2] = result; p.set([245, 191], 8); deliver(77, p) }
  heartbeat()
  const discovered = protocol.discover(), version = decodeDatagram(Uint8Array.fromHex(vectors.packets.version))[0]!.payload.slice()
  new DataView(version.buffer).setBigUint64(0, flags | (driver === 'px4' ? 16n : 131072n), true)
  deliver(148, version); ack(512); await discovered
  sent.length = 0
  return { protocol, sent, deliver, ack, advance(ms: number) { now += ms; heartbeat(); protocol.tick() } }
}

test('reported gimbal angles are recovered in every direction, including straight down', () => {
  for (const pitch of [-89, -45, 0, 20]) for (const yaw of [-170, -45, 0, 90, 179]) for (const roll of [-20, 0, 15]) {
    const seen = parseGimbalAttitude(frame(status(roll, pitch, yaw)))
    expect(seen.pitchDeg).toBeCloseTo(pitch, 2); expect(seen.yawDeg).toBeCloseTo(yaw, 2); expect(seen.rollDeg).toBeCloseTo(roll, 2)
  }
  for (const yaw of [-120, 0, 60]) {
    const down = parseGimbalAttitude(frame(status(0, -90, yaw)))
    expect(down).toMatchObject({ pitchDeg: -90, rollDeg: 0, gimbal: 1, bootMs: 4321, failureFlags: 0 })
    expect(down.yawDeg).toBeCloseTo(yaw, 2)
  }
})

test('the yaw reference follows the reported flags, and unusable attitudes are refused', () => {
  const reference = (flags: number) => parseGimbalAttitude(frame(status(0, 0, 10, { flags }))).yawReference
  // ArduPilot can hold a compass direction and still report the angle against the vehicle.
  expect([32, 32 | 16, 64, 16, 0].map(reference)).toEqual(['vehicle', 'vehicle', 'north', 'north', 'vehicle'])
  expect(() => reference(96)).toThrow('Contradictory')
  expect(() => parseGimbalAttitude(frame(status(0, 0, 0, { scale: 0 })))).toThrow('Invalid gimbal attitude')
  expect(() => parseGimbalAttitude(frame(status(0, 0, 0, { scale: NaN })))).toThrow('Invalid gimbal attitude')
})

test('aiming sends one exact COMMAND_INT without asking for a rate', () => {
  const payload = gimbalPayload({ pitchDeg: -30, yawDeg: 45, yawReference: 'north', gimbal: 2 }, 1, 1), view = new DataView(payload.buffer)
  expect([0, 4, 8, 12].map(at => view.getFloat32(at, true))).toEqual([-30, 45, NaN, NaN])
  expect([view.getInt32(16, true), view.getInt32(20, true), view.getFloat32(24, true), view.getUint16(28, true), ...payload.subarray(30)]).toEqual([16, 0, 2, 1000, 1, 1, 0, 0, 0])
  expect(new DataView(gimbalPayload({ pitchDeg: 0, yawDeg: 0, yawReference: 'vehicle' }, 1, 1).buffer).getInt32(16, true)).toBe(0)
  for (const bad of [{ pitchDeg: NaN }, { yawDeg: 181 }, { gimbal: 0 }, { gimbal: 1.5 }, { yawReference: 'south' as 'north' }]) expect(() => gimbalPayload({ pitchDeg: 0, yawDeg: 0, yawReference: 'vehicle', ...bad }, 1, 1)).toThrow()
})

test('acceptance and the reported attitude stay separate, and another gimbal does not answer', async () => {
  const s = await session('ardupilot')
  const aimed = s.protocol.pointGimbal({ pitchDeg: -90, yawDeg: 0, yawReference: 'vehicle' })
  expect(s.sent.map(packet => packet.id)).toEqual([75])
  s.ack(1000)
  expect(await aimed).toMatchObject({ command: 1000, result: 0, executionConfirmed: false })

  const read = s.protocol.readGimbal()
  s.ack(512); s.deliver(285, status(0, -10, 0, { gimbal: 2 }))
  expect(s.protocol.snapshot().active?.key).toBe('command:512')
  s.deliver(285, status(0, -60, 5))
  expect((await read).pitchDeg).toBeCloseTo(-60, 2)

  const refused = s.protocol.pointGimbal({ pitchDeg: 0, yawDeg: 0, yawReference: 'vehicle' }).catch(error => error)
  s.ack(1000, 4)
  expect(await refused).toMatchObject({ code: 'rejected' })
})

test('aiming is refused where it has no evidence or no writable link', async () => {
  const target = { pitchDeg: 0, yawDeg: 0, yawReference: 'vehicle' } as const, px4 = await session('px4'), old = await session('ardupilot', 8196n)
  await expect(px4.protocol.pointGimbal(target)).rejects.toMatchObject({ code: 'unavailable' })
  await expect(old.protocol.pointGimbal(target)).rejects.toMatchObject({ code: 'unavailable' })
  let sent = 0
  const physical = createDriverProtocol({ driver: 'ardupilot', kind: 'telemetry-only', systemId: 1, componentId: 1, now: () => 0, transmit() { sent++ } })
  await expect(physical.pointGimbal(target)).rejects.toMatchObject({ code: 'read-only' })
  await expect(physical.readGimbal()).rejects.toMatchObject({ code: 'read-only' })
  expect(px4.sent.length + old.sent.length + sent).toBe(0)
})
