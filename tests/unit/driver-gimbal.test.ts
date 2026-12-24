import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { expect, test } from 'bun:test'
import { gimbalPayload, parseGimbalAttitude, parseGimbalOutput } from '../../resources/functions/drone/drivers/gimbal'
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
  await expect(px4.protocol.pointGimbal({ ...target, gimbal: 2 })).rejects.toMatchObject({ code: 'unavailable' })
  await expect(old.protocol.pointGimbal(target)).rejects.toMatchObject({ code: 'unavailable' })
  let sent = 0
  const physical = createDriverProtocol({ driver: 'ardupilot', kind: 'telemetry-only', systemId: 1, componentId: 1, now: () => 0, transmit() { sent++ } })
  await expect(physical.pointGimbal(target)).rejects.toMatchObject({ code: 'read-only' })
  await expect(physical.readGimbal()).rejects.toMatchObject({ code: 'read-only' })
  expect(px4.sent.length + old.sent.length + sent).toBe(0)
})

/** GIMBAL_MANAGER_STATUS naming the client in control. */
const control = (systemId: number, componentId: number) => { const p = new Uint8Array(13); p.set([1, systemId, componentId], 8); return p }
/** MOUNT_ORIENTATION. */
function output(pitchDeg: number, yawDeg: number, northYawDeg: number, rollDeg = 0) {
  const payload = new Uint8Array(20), view = new DataView(payload.buffer)
  view.setUint32(0, 987, true); [rollDeg, pitchDeg, yawDeg, northYawDeg].forEach((value, i) => view.setFloat32(4 + i * 4, value, true))
  return payload
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

test('claiming a free PX4 gimbal names this client and waits until PX4 reports it', async () => {
  const s = await session('px4'), claim = s.protocol.claimGimbal()
  let done = false
  void claim.then(() => { done = true })
  s.deliver(281, control(0, 0)); s.ack(512); await settled()
  const sent = s.sent.at(-1)!, view = new DataView(sent.payload.buffer)
  expect([sent.id, view.getUint16(28, true), ...[0, 4, 8, 12, 16, 20, 24].map(at => view.getFloat32(at, true))]).toEqual([76, 1001, 245, 191, -1, -1, 0, 0, 0])
  // The acknowledgement and an older report do not settle it.
  s.ack(1001); s.deliver(281, control(0, 0)); await settled()
  expect(done).toBe(false)
  s.deliver(281, control(245, 191))
  expect(await claim).toEqual({ holder: { systemId: 245, componentId: 191 }, held: true })
})

test('another client keeps the PX4 gimbal unless told otherwise, and only our own control is released', async () => {
  const s = await session('px4'), commands = () => s.sent.map(({ payload }) => new DataView(payload.buffer).getUint16(28, true))
  const refused = s.protocol.claimGimbal().catch(error => error)
  s.ack(512); s.deliver(281, control(255, 190))
  expect(await refused).toMatchObject({ code: 'rejected', message: 'Gimbal is controlled by 255/190' })
  const kept = s.protocol.releaseGimbal()
  s.ack(512); s.deliver(281, control(255, 190))
  expect(await kept).toEqual({ holder: { systemId: 255, componentId: 190 }, held: false })
  // The same system with another component is another client.
  const sibling = s.protocol.claimGimbal().catch(error => error)
  s.ack(512); s.deliver(281, control(245, 190))
  expect(await sibling).toMatchObject({ code: 'rejected' })
  expect(commands()).toEqual([512, 512, 512])

  const taken = s.protocol.claimGimbal({ takeOver: true })
  s.ack(512); s.deliver(281, control(255, 190)); await settled()
  s.ack(1001); s.deliver(281, control(245, 191))
  expect((await taken).held).toBe(true)
  const released = s.protocol.releaseGimbal()
  s.ack(512); s.deliver(281, control(245, 191)); await settled()
  expect([0, 4].map(at => new DataView(s.sent.at(-1)!.payload.buffer).getFloat32(at, true))).toEqual([-3, -3])
  s.ack(1001); s.deliver(281, control(0, 0))
  expect(await released).toEqual({ holder: null, held: false })
})

test('PX4 refuses aiming without control, and a change that cannot be read back is not reported as done', async () => {
  const s = await session('px4')
  const denied = s.protocol.pointGimbal({ pitchDeg: 0, yawDeg: 0, yawReference: 'vehicle' }).catch(error => error)
  s.ack(1000, 2)
  expect(await denied).toMatchObject({ code: 'rejected' })
  const claim = s.protocol.claimGimbal().catch(error => error)
  s.ack(512); s.deliver(281, control(0, 0)); await settled()
  s.ack(1001); s.ack(512, 4)
  expect(await claim).toMatchObject({ code: 'rejected', message: 'The change was accepted but gimbal control could not be read back' })
})

test('the PX4 output is read with its own angles, also when trailing zeros were dropped', async () => {
  const s = await session('px4'), read = s.protocol.readGimbalOutput()
  s.deliver(265, output(-45, 30, 350)); s.ack(512)
  expect(await read).toEqual({ rollDeg: 0, pitchDeg: -45, yawDeg: 30, northYawDeg: -10, bootMs: 987 })
  const parse = (payload: Uint8Array) => parseGimbalOutput(decodeDatagram(encodeFrameV2(265, payload, 0, 1, 1))[0]!)
  expect(parse(output(-45, 0, 0))).toMatchObject({ pitchDeg: -45, yawDeg: 0, northYawDeg: 0 })
  expect(parse(output(0, 10, NaN)).northYawDeg).toBeNull()
  expect(() => parse(output(NaN, 0, 0))).toThrow('Invalid gimbal output')
})

test('a PX4 denial between two samples waits for the next one, and a missing gimbal is still refused', async () => {
  const s = await session('px4')
  // PX4 streams a sample, then denies the request because nothing newer exists yet.
  const next = s.protocol.readGimbalOutput()
  s.ack(512, 2); s.deliver(265, output(-20, 5, 5))
  expect((await next).pitchDeg).toBe(-20)
  const before = s.protocol.readGimbal()
  s.deliver(285, status(0, -30, 5)); s.ack(512, 2)
  expect((await before).pitchDeg).toBeCloseTo(-30, 2)

  s.sent.length = 0
  let settledAs: unknown = null
  const missing = s.protocol.readGimbalOutput().catch(error => { settledAs = error; return error })
  for (let i = 0; i < 3; i++) { s.ack(512, 2); await settled(); expect(settledAs).toBeNull(); s.advance(500) }
  expect(s.sent.filter(packet => packet.id === 76)).toHaveLength(4)
  s.ack(512, 2)
  expect(await missing).toMatchObject({ code: 'rejected' })
  // Nothing changed on the vehicle, so the next request may go out.
  const again = s.protocol.readGimbalOutput()
  s.deliver(265, output(0, 0, 0)); s.ack(512)
  expect((await again).pitchDeg).toBe(0)

  const ardupilot = await session('ardupilot'), refused = ardupilot.protocol.readGimbal().catch(error => error)
  ardupilot.ack(512, 2)
  expect(await refused).toMatchObject({ code: 'rejected' })
})

test('gimbal control is offered on a simulated PX4 link only', async () => {
  const ardupilot = await session('ardupilot')
  for (const request of [() => ardupilot.protocol.claimGimbal(), () => ardupilot.protocol.releaseGimbal(), () => ardupilot.protocol.readGimbalControl(), () => ardupilot.protocol.readGimbalOutput()]) await expect(request()).rejects.toMatchObject({ code: 'unavailable' })
  let sent = 0
  const physical = createDriverProtocol({ driver: 'px4', kind: 'telemetry-only', systemId: 1, componentId: 1, now: () => 0, transmit() { sent++ } })
  for (const request of [() => physical.claimGimbal(), () => physical.releaseGimbal(), () => physical.readGimbalOutput()]) await expect(request()).rejects.toMatchObject({ code: 'read-only' })
  expect(ardupilot.sent.length + sent).toBe(0)
})
