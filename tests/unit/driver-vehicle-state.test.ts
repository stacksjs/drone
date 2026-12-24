import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { expect, test } from 'bun:test'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import vectors from '../fixtures/drivers/wire.json'

const px4Mode = (main: number, sub: number) => main * 0x10000 + sub * 0x1000000

async function session(driver: AutopilotDriverId, armed = false, mode = 0) {
  let now = 0
  const state = { armed, mode }, sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) } })
  const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, 0, 1, 1))[0]!)
  const heartbeat = (change: Partial<typeof state> = {}) => {
    Object.assign(state, change)
    const p = Uint8Array.of(0, 0, 0, 0, 2, driver === 'ardupilot' ? 3 : 12, state.armed ? 128 : 0, 4, 3)
    new DataView(p.buffer).setUint32(0, state.mode, true)
    deliver(0, p)
  }
  const ack = (command: number, result = 0) => { const p = new Uint8Array(10); new DataView(p.buffer).setUint16(0, command, true); p[2] = result; p.set([245, 191], 8); deliver(77, p) }
  const landed = (value: number) => { deliver(245, Uint8Array.of(0, value)); ack(512) }
  heartbeat()
  const discovered = protocol.discover(), version = decodeDatagram(Uint8Array.fromHex(vectors.packets.version))[0]!.payload.slice()
  new DataView(version.buffer).setBigUint64(0, 8204n | (driver === 'px4' ? 16n : 131072n), true)
  deliver(148, version); ack(512); await discovered
  sent.length = 0
  /** Every command sent, without the questions about the landed state. */
  const commands = () => sent.filter(packet => packet.id === 76).map(({ payload }) => {
    const v = new DataView(payload.buffer)
    return [v.getUint16(28, true), ...[0, 1, 2, 3, 4, 5, 6].map(i => v.getFloat32(i * 4, true))]
  }).filter(([command]) => command !== 512)
  async function giveMission() {
    const uploaded = protocol.uploadMission([{ command: 16, frame: 6, latitudeDeg: 1, longitudeDeg: 1, altitudeM: 10 }])
    deliver(51, Uint8Array.of(0, 0, 245, 191, 0)); deliver(47, Uint8Array.of(245, 191, 0, 0))
    await uploaded
  }
  return { protocol, sent, deliver, heartbeat, ack, landed, commands, giveMission, advance(ms: number) { now += ms; heartbeat(); protocol.tick() } }
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

test('arming counts only once a later heartbeat shows it', async () => {
  const s = await session('ardupilot', false, 4), arming = s.protocol.arm()
  let done = false
  void arming.then(() => { done = true })
  s.landed(1); await settled()
  expect(s.commands()).toEqual([[400, 1, 0, 0, 0, 0, 0, 0]])
  s.ack(400); s.heartbeat(); await settled()
  expect(done).toBe(false)
  s.heartbeat({ armed: true })
  expect(await arming).toEqual({ armed: true, mode: 'guided', confirmed: true })
})

test('a heartbeat from before the acknowledgement does not confirm anything', async () => {
  const s = await session('px4', true, px4Mode(4, 3)), landing = s.protocol.setMode('land')
  let done = false
  void landing.then(() => { done = true })
  s.heartbeat({ mode: px4Mode(4, 6) }); await settled()
  expect(done).toBe(false)
  s.ack(176); await settled()
  expect(done).toBe(false)
  s.heartbeat()
  expect(await landing).toEqual({ armed: true, mode: 'land', confirmed: true })
  expect(s.commands()).toEqual([[176, 1, 4, 6, 0, 0, 0, 0]])
})

test('a vehicle that accepts a mode and reports another is caught, and the mode can be asked for again', async () => {
  const s = await session('ardupilot', true, 4), landing = s.protocol.setMode('land').catch(error => error)
  s.ack(176)
  for (let i = 0; i < 3; i++) s.heartbeat()
  expect(await landing).toMatchObject({ code: 'rejected', message: expect.stringContaining('does not report land mode') })
  const again = s.protocol.setMode('land')
  s.ack(176); s.heartbeat({ mode: 9 })
  expect(await again).toMatchObject({ mode: 'land' })
  // Without an acknowledgement the outcome stays unknown, so a repeat needs a new session.
  const silent = s.protocol.setMode('return').catch(error => error)
  for (let i = 0; i < 4; i++) s.advance(500)
  expect(await silent).toMatchObject({ code: 'timeout' })
  await expect(s.protocol.setMode('return')).rejects.toMatchObject({ code: 'ambiguous' })
})

test('arming and disarming are refused before anything is sent unless the vehicle reports the ground', async () => {
  for (const driver of ['ardupilot', 'px4'] as const) for (const state of [0, 2, 3, 4]) {
    const s = await session(driver, true)
    for (const request of [() => s.protocol.arm(), () => s.protocol.disarm()]) {
      const refused = request().catch(error => error)
      s.landed(state)
      expect(await refused).toMatchObject({ code: 'unavailable', message: expect.stringContaining('on the ground') })
    }
    expect(s.commands()).toEqual([])
  }
  const s = await session('px4', true), disarming = s.protocol.disarm()
  s.landed(1); await settled(); s.ack(400); s.heartbeat({ armed: false })
  expect(await disarming).toMatchObject({ armed: false, confirmed: true })
  expect(s.commands()).toEqual([[400, 0, 0, 0, 0, 0, 0, 0]])
})

test('a mode is refused when the firmware lacks it or the vehicle is not ready for it', async () => {
  const ardupilot = await session('ardupilot', true, 4), px4 = await session('px4')
  await expect(ardupilot.protocol.setMode('takeoff')).rejects.toThrow('no takeoff mode')
  await expect(px4.protocol.setMode('guided')).rejects.toThrow('no guided mode')
  await expect(px4.protocol.setMode('constructor' as 'hold')).rejects.toMatchObject({ code: 'unavailable' })
  await expect(ardupilot.protocol.setMode('mission')).rejects.toThrow('Transfer a mission')
  await px4.giveMission()
  for (const mode of ['mission', 'takeoff'] as const) await expect(px4.protocol.setMode(mode)).rejects.toThrow('needs an armed vehicle')
  expect([...ardupilot.commands(), ...px4.commands()]).toEqual([])
  px4.heartbeat({ armed: true })
  const mission = px4.protocol.setMode('mission')
  px4.ack(176); px4.heartbeat({ mode: px4Mode(4, 4) })
  expect(await mission).toMatchObject({ mode: 'mission' })
  const flying = px4.protocol.setMode('takeoff').catch(error => error)
  px4.landed(2)
  expect(await flying).toMatchObject({ code: 'unavailable' })
  expect(px4.commands()).toEqual([[176, 1, 4, 4, 0, 0, 0, 0]])
})

test('takeoff waits until the vehicle says it left the ground', async () => {
  const s = await session('ardupilot', true, 4), climbing = s.protocol.takeOff(12)
  let done = false
  void climbing.then(() => { done = true })
  s.landed(1); await settled()
  expect(s.commands()).toEqual([[22, 0, 0, 0, 0, 0, 0, 12]])
  s.ack(22)
  // The motors can take longer than the usual three retries.
  for (let i = 0; i < 6; i++) { s.landed(1); s.advance(1000) }
  await settled()
  expect(done).toBe(false)
  s.landed(3)
  expect(await climbing).toEqual({ landed: 'taking-off', confirmed: true })
  expect(s.commands()).toHaveLength(1)
})

test('takeoff is refused in the wrong state and fails when the vehicle disarms itself', async () => {
  for (const [armed, mode] of [[false, 4], [true, 9]] as const) {
    const s = await session('ardupilot', armed, mode)
    await expect(s.protocol.takeOff(12)).rejects.toThrow('armed vehicle in Guided')
    expect(s.sent).toEqual([])
  }
  const px4 = await session('px4', true)
  await expect(px4.protocol.takeOff(12)).rejects.toThrow('Use setMode with takeoff')
  const s = await session('ardupilot', true, 4)
  for (const height of [1.9, 120.1, NaN, Infinity]) await expect(s.protocol.takeOff(height)).rejects.toBeInstanceOf(RangeError)
  const failing = s.protocol.takeOff(12).catch(error => error)
  s.landed(1); await settled(); s.ack(22); s.heartbeat({ armed: false })
  expect(await failing).toMatchObject({ code: 'rejected', message: expect.stringContaining('disarmed before') })
})

test('raw commands that skip safety checks or fly to 0, 0 are never sent', async () => {
  for (const driver of ['ardupilot', 'px4'] as const) {
    const s = await session(driver, true)
    for (const params of [[1, 21196], [0, 21196], [1, 2989], [0, 21196.4]]) await expect(s.protocol.sendCommand(400, params)).rejects.toMatchObject({ code: 'unavailable' })
    expect(s.sent).toEqual([])
  }
  const px4 = await session('px4', true)
  await expect(px4.protocol.sendCommand(22, [0, 0, 0, 0, 0, 0, 12])).rejects.toThrow('real place')
  expect(px4.sent).toEqual([])
})

test('a receive-only link refuses every one of these', async () => {
  let sent = 0
  const p = createDriverProtocol({ driver: 'ardupilot', kind: 'telemetry-only', systemId: 1, componentId: 1, now: () => 0, transmit() { sent++ } })
  for (const request of [() => p.arm(), () => p.disarm(), () => p.setMode('land'), () => p.takeOff(10), () => p.readLandedState()]) await expect(request()).rejects.toMatchObject({ code: 'read-only' })
  expect(sent).toBe(0)
})
