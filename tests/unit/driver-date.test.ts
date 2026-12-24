import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { expect, test } from 'bun:test'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import vectors from '../fixtures/drivers/wire.json'

const today = Date.UTC(2026, 11, 24, 12)
const report = (unixMs: number) => { const p = new Uint8Array(12); new DataView(p.buffer).setBigUint64(0, BigInt(unixMs) * 1000n, true); p[8] = 1; return p }

async function session(driver: AutopilotDriverId, armed = false) {
  let now = 0
  const sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) } })
  const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, 0, 1, 1))[0]!)
  const heartbeat = () => deliver(0, Uint8Array.of(0, 0, 0, 0, 2, driver === 'ardupilot' ? 3 : 12, armed ? 128 : 0, 4, 3))
  const ack = (result = 0) => { const p = new Uint8Array(10); new DataView(p.buffer).setUint16(0, 512, true); p[2] = result; p.set([245, 191], 8); deliver(77, p) }
  heartbeat()
  const discovered = protocol.discover(), version = decodeDatagram(Uint8Array.fromHex(vectors.packets.version))[0]!.payload.slice()
  new DataView(version.buffer).setBigUint64(0, 8204n | (driver === 'px4' ? 16n : 131072n), true)
  deliver(148, version); ack(); await discovered
  sent.length = 0
  const dates = () => sent.filter(packet => packet.id === 2).map(({ payload }) => Number(new DataView(payload.buffer).getBigUint64(0, true)) / 1000)
  return { protocol, sent, deliver, ack, dates, advance(ms: number) { now += ms; heartbeat(); protocol.tick() } }
}
const settled = () => new Promise(resolve => setTimeout(resolve, 0))

test('a vehicle without a date says so on both firmwares', async () => {
  const ardupilot = await session('ardupilot'), none = ardupilot.protocol.readDate()
  ardupilot.deliver(2, report(0)); ardupilot.ack()
  expect(await none).toEqual({ unixMs: null })
  // PX4 will not send a date it knows is wrong.
  const px4 = await session('px4'), denied = px4.protocol.readDate()
  px4.ack(2)
  expect(await denied).toEqual({ unixMs: null })
})

test('a date counts as set only when the vehicle reports it, and a retry sends the time by then', async () => {
  const s = await session('ardupilot'), setting = s.protocol.setDate(today)
  let done = false
  void setting.then(() => { done = true })
  s.deliver(2, report(0)); s.ack(); await settled()
  expect(s.dates()).toEqual([today])
  s.ack(); s.deliver(2, report(0)); await settled()
  expect(done).toBe(false)
  s.advance(500)
  expect(s.dates()).toEqual([today, today + 500])
  s.deliver(2, report(today + 510))
  expect(await setting).toEqual({ unixMs: today + 510, changed: true })
})

test('a vehicle that keeps its own date is reported, and nothing stays blocked', async () => {
  const s = await session('ardupilot'), setting = s.protocol.setDate(today).catch(error => error)
  s.deliver(2, report(today - 86_400_000)); s.ack(); await settled()
  for (let i = 0; i < 4; i++) { s.deliver(2, report(today - 86_400_000 + i * 500)); if (i < 3) s.advance(500) }
  expect(await setting).toMatchObject({ code: 'rejected', message: expect.stringContaining('kept its own date') })
  const again = s.protocol.setDate(today)
  s.deliver(2, report(today)); s.ack()
  expect(await again).toMatchObject({ changed: false })
})

test('a close date is left alone, and an earlier, armed or impossible one is never sent', async () => {
  const s = await session('px4')
  for (const difference of [-60_000, 0, 60_000]) {
    const same = s.protocol.setDate(today)
    s.deliver(2, report(today + difference)); s.ack()
    expect(await same).toEqual({ unixMs: today + difference, changed: false })
  }
  const back = s.protocol.setDate(today).catch(error => error)
  s.deliver(2, report(today + 60_001)); s.ack()
  expect(await back).toMatchObject({ code: 'rejected', message: expect.stringContaining('cannot move its clock back') })
  for (const bad of [0, NaN, Date.UTC(2021, 11, 31), Date.UTC(2100, 0)]) await expect(s.protocol.setDate(bad)).rejects.toThrow('2022 to 2099')
  const flying = await session('px4', true), refused = flying.protocol.setDate(today).catch(error => error)
  flying.ack(2)
  expect(await refused).toMatchObject({ code: 'unavailable' })
  expect([...s.dates(), ...flying.dates()]).toEqual([])
  let sent = 0
  const physical = createDriverProtocol({ driver: 'px4', kind: 'telemetry-only', systemId: 1, componentId: 1, now: () => 0, transmit() { sent++ } })
  await expect(physical.setDate(today)).rejects.toMatchObject({ code: 'read-only' })
  expect(sent).toBe(0)
})
