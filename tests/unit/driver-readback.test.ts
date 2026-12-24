import { expect, test } from 'bun:test'
import vectors from '../fixtures/drivers/wire.json'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import { missionAckPayload, missionCountPayload, parameterBytes, parseHome, parseMessageInterval, readParameterIndexPayload } from '../../resources/functions/drone/drivers/messages'
import type { StoredMissionItem } from '../../resources/functions/drone/drivers/mission-items'
import { missionItemPayload, normalizeMissionItem, samePlan } from '../../resources/functions/drone/drivers/mission-items'
import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'

const packet = (name: keyof typeof vectors.packets) => decodeDatagram(Uint8Array.fromHex(vectors.packets[name]))[0]!
const place = { latitudeDeg: 47.3977418, longitudeDeg: 8.5455938, altitudeM: 488.25 }
const waypoint = { command: 16 as const, frame: 6 as const, latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 10 }

async function session(driver: AutopilotDriverId = 'px4') {
  let now = 0, seq = 0, armed = false
  const sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) } })
  const deliver = (id: number, payload: Uint8Array, system = 1) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, system, 1))[0]!)
  const heartbeat = () => { const p = new Uint8Array(9); p.set([2, driver === 'ardupilot' ? 3 : 12, armed ? 128 : 0, 4, 3], 4); deliver(0, p) }
  const ack = (command: number, result = 0) => { const p = new Uint8Array(10); new DataView(p.buffer).setUint16(0, command, true); p[2] = result; p.set([245, 191], 8); deliver(77, p) }
  const home = (at = place, system = 1) => {
    const p = new Uint8Array(52), v = new DataView(p.buffer)
    v.setInt32(0, Math.trunc(at.latitudeDeg * 1e7), true); v.setInt32(4, Math.trunc(at.longitudeDeg * 1e7), true); v.setInt32(8, Math.round(at.altitudeM * 1000), true)
    deliver(242, p, system)
  }
  const parameter = (index: number, count: number, id = `P${index}`, value = index) => {
    const p = new Uint8Array(25), v = new DataView(p.buffer)
    p.set(parameterBytes(value, 6, driver === 'px4' ? 'bytewise' : 'c-cast')); v.setUint16(4, count, true); v.setUint16(6, index, true)
    p.set(new TextEncoder().encode(id), 8); p[24] = 6; deliver(22, p)
  }
  const withId = (bytes: Uint8Array, at: number, id: number) => { const p = new Uint8Array(at + 4); p.set(bytes); new DataView(p.buffer).setUint32(at, id, true); return p }
  const advance = (to: number) => { while (now < to) { now = Math.min(to, now + 500); heartbeat(); protocol.tick() } }
  heartbeat()
  const discovered = protocol.discover(), version = packet('version').payload.slice()
  new DataView(version.buffer).setBigUint64(0, 8204n | (driver === 'px4' ? 16n : 131072n), true)
  deliver(148, version); ack(512); await discovered
  sent.length = 0
  const arm = (state: boolean) => { armed = state; heartbeat() }
  return { protocol, sent, deliver, ack, home, parameter, withId, advance, arm }
}
/** Lets a rejected operation be inspected after more frames arrive. */
const settle = (operation: Promise<unknown>) => operation.then(value => ({ value }), error => ({ error }))

test('readback messages match independent pymavlink vectors', () => {
  expect(parseHome(packet('homePosition'))).toEqual(place)
  expect(parseMessageInterval(packet('interval'))).toEqual({ messageId: 32, state: 'streaming', intervalUs: 200000 })
  expect(parseMessageInterval(packet('intervalOff'))).toEqual({ messageId: 32, state: 'disabled', intervalUs: null })
  expect(encodeFrameV2(20, readParameterIndexPayload(7, 1, 1), 11).toHex()).toBe(vectors.packets.readIndex)
  expect(encodeFrameV2(21, new Uint8Array([1, 1]), 11).toHex()).toBe(vectors.packets.listParameters)
})

test('an interval read needs both the matching report and the acknowledgement', async () => {
  const s = await session()
  const read = settle(s.protocol.readMessageInterval(32))
  const other = packet('interval').payload.slice(); new DataView(other.buffer).setUint16(4, 33, true)
  s.deliver(244, other); s.ack(510)
  expect(s.protocol.snapshot().active?.key).toBe('command:510')
  s.deliver(244, packet('intervalOff').payload)
  expect(await read).toEqual({ value: { messageId: 32, state: 'disabled', intervalUs: null } })
  await expect(s.protocol.readMessageInterval(65536)).rejects.toThrow('16-bit')
})

test('home is confirmed only by a later matching report from the pinned source', async () => {
  const s = await session()
  const set = settle(s.protocol.setHome(place))
  s.home() // Sent before the acknowledgement, so it cannot be evidence of the new home.
  s.ack(179)
  s.home({ ...place, latitudeDeg: place.latitudeDeg + 0.001 }); s.home(place, 2)
  expect(s.protocol.snapshot().active?.key).toBe('command:179')
  expect(s.sent.map(f => f.id)).toEqual([75, 76])
  s.home()
  const result = await set as { value: { confirmed: true, latitudeDeg: number } }
  expect(result.value.confirmed).toBe(true)
  expect(Math.abs(result.value.latitudeDeg - place.latitudeDeg)).toBeLessThan(2e-7)
})

test('an accepted home that never appears stays uncertain, and a refused one does not', async () => {
  const s = await session()
  const set = settle(s.protocol.setHome(place))
  s.ack(179)
  for (let at = 500; at <= 2500; at += 500) { s.home({ ...place, altitudeM: 400 }); s.advance(at) }
  expect(await set).toMatchObject({ error: { code: 'timeout' } })
  expect(s.protocol.snapshot().quarantined).toContain('command:179')
  const refused = await session(), attempt = settle(refused.protocol.setHome(place))
  refused.ack(179, 4)
  expect(await attempt).toMatchObject({ error: { code: 'rejected' } })
  expect(refused.protocol.snapshot().quarantined).toEqual([])
})

test('a parameter list repairs lost entries by index without restarting', async () => {
  const s = await session(), count = 30, lost = [3, 4, 17, 29]
  const list = settle(s.protocol.listParameters())
  s.parameter(65535, count, '_HASH_CHECK', 9)
  for (let index = 0; index < count; index++) if (!lost.includes(index)) s.parameter(index, count)
  s.parameter(0, count)
  expect(s.sent.map(f => f.id)).toEqual([21])
  s.advance(500)
  const requested = s.sent.filter(f => f.id === 20).map(f => new DataView(f.payload.buffer).getInt16(0, true))
  expect(requested).toEqual(lost)
  for (const index of lost) s.parameter(index, count)
  const { value } = await list as { value: { id: string, index: number }[] }
  expect(value.map(p => p.index)).toEqual(Array.from({ length: count }, (_, i) => i))
  expect(s.sent.filter(f => f.id === 21).length).toBe(1)
})

test('large gaps are requested in bounded groups', async () => {
  const s = await session(), count = 25
  const list = settle(s.protocol.listParameters())
  s.parameter(0, count); s.advance(500)
  const groups: number[] = []
  while (s.protocol.snapshot().active) {
    const batch = s.sent.splice(0).filter(f => f.id === 20).map(f => new DataView(f.payload.buffer).getInt16(0, true))
    if (batch.length === 0) throw new Error('No repair request was sent')
    groups.push(batch.length)
    for (const index of batch) s.parameter(index, count)
  }
  expect(groups).toEqual([10, 10, 4])
  expect((await list as { value: unknown[] }).value.length).toBe(count)
})

test('a table that changes, repeats a name or exceeds its bound is refused and leaves nothing uncertain', async () => {
  for (const spoil of [
    (s: Awaited<ReturnType<typeof session>>) => s.parameter(1, 4),
    (s: Awaited<ReturnType<typeof session>>) => s.parameter(1, 3, 'P0'),
    (s: Awaited<ReturnType<typeof session>>) => s.parameter(0, 3, 'OTHER'),
    (s: Awaited<ReturnType<typeof session>>) => s.parameter(1, 5000),
  ]) {
    const s = await session(), list = settle(s.protocol.listParameters())
    s.parameter(0, 3); spoil(s)
    expect(await list).toMatchObject({ error: { code: 'invalid-response' } })
    expect(s.protocol.snapshot().quarantined).toEqual([])
  }
  const quiet = await session(), list = settle(quiet.protocol.listParameters())
  quiet.advance(2500)
  expect(await list).toMatchObject({ error: { code: 'timeout' } })
  expect(quiet.protocol.snapshot().quarantined).toEqual([])
})

const current = (s: Awaited<ReturnType<typeof session>>, id: number, index = 0) => { const p = new Uint8Array(6); new DataView(p.buffer).setUint16(0, index, true); s.deliver(42, id === 0 ? p : s.withId(p, 6, id)) }
async function upload(s: Awaited<ReturnType<typeof session>>, id: number) {
  const result = s.protocol.uploadMission([waypoint])
  s.deliver(51, missionCountPayload(0, 245, 191))
  s.deliver(47, id === 0 ? missionAckPayload(0, 245, 191) : s.withId(missionAckPayload(0, 245, 191), 4, id))
  await result
}

test('mission progress is kept as reported and starts over with a new upload', async () => {
  const s = await session(), progress = () => s.protocol.snapshot().missionProgress
  expect(progress()).toBeNull()
  s.deliver(46, new Uint8Array([2, 1])) // A reached item alone does not say what the mission is doing.
  expect(progress()).toBeNull()
  s.deliver(42, packet('current').payload)
  expect(progress()).toMatchObject({ currentIndex: 1, itemCount: 2, state: 'active', reachedIndex: 258 })
  s.deliver(42, new Uint8Array([3, 0])) // Older autopilots send only the index.
  expect(progress()).toMatchObject({ currentIndex: 3, itemCount: null, state: 'unknown' })
  s.deliver(42, new Uint8Array([3, 0, 0xFF, 0xFF, 1]))
  expect(progress()).toMatchObject({ itemCount: null, state: 'no-mission' })
  s.deliver(42, new Uint8Array([3, 0, 7, 0, 9]))
  expect(progress()).toMatchObject({ itemCount: 7, state: 'unknown' })
  await upload(s, 0)
  expect(progress()).toBeNull()
})

test('a plan changed by another client cannot be resumed until it is transferred again', async () => {
  const s = await session()
  await upload(s, 0x1201)
  expect(s.protocol.snapshot().plan).toEqual({ count: 1, id: 0x1201, changed: false })
  current(s, 0x1201)
  expect(s.protocol.snapshot().plan?.changed).toBe(false)
  current(s, 0x99)
  expect(s.protocol.snapshot().plan?.changed).toBe(true)
  s.sent.length = 0
  await expect(s.protocol.resumeMission(0)).rejects.toMatchObject({ code: 'unavailable' })
  expect(s.sent).toEqual([])
  await upload(s, 0x1202)
  expect(s.protocol.snapshot().plan).toEqual({ count: 1, id: 0x1202, changed: false })
})

test('a report from before the transfer blocks a resume only until the vehicle reports the new plan', async () => {
  const s = await session()
  await upload(s, 0x1201)
  current(s, 0x99) // PX4 can still send one report about the plan it held before.
  expect(s.protocol.snapshot().plan?.changed).toBe(true)
  await expect(s.protocol.resumeMission(0)).rejects.toMatchObject({ code: 'unavailable' })
  current(s, 0x1201)
  expect(s.protocol.snapshot().plan?.changed).toBe(false)
  current(s, 0x99); current(s, 0x1201) // From here a different ID is an edit, even if it is undone.
  expect(s.protocol.snapshot().plan?.changed).toBe(true)
})

test('a change during resume stops before the continue command', async () => {
  const s = await session()
  await upload(s, 0x1201); s.arm(true)
  s.sent.length = 0
  const resume = settle(s.protocol.resumeMission(0))
  current(s, 0x99)
  expect(await resume).toMatchObject({ error: { code: 'unavailable' } })
  expect(s.sent.map(f => f.id)).toEqual([41])
  expect(s.protocol.snapshot().quarantined).toEqual([])
})

test('PX4 resume selects the item, then Mission mode, and never arms or starts a parked vehicle', async () => {
  expect(encodeFrameV2(41, new Uint8Array([2, 1, 1, 1]), 11).toHex()).toBe(vectors.packets.setCurrent)
  const s = await session()
  await upload(s, 0x1201)
  s.sent.length = 0
  await expect(s.protocol.resumeMission(0)).rejects.toMatchObject({ code: 'unavailable' })
  expect(s.sent).toEqual([])

  s.arm(true)
  const resume = settle(s.protocol.resumeMission(0))
  current(s, 0x1201, 3) // Another item is still selected.
  expect(s.sent.map(f => f.id)).toEqual([41])
  s.advance(500)
  expect(s.sent.map(f => f.id)).toEqual([41, 41])
  current(s, 0x1201)
  const mode = new DataView(s.sent.at(-1)!.payload.buffer)
  expect([mode.getUint16(28, true), mode.getFloat32(0, true), mode.getFloat32(4, true), mode.getFloat32(8, true)]).toEqual([176, 1, 4, 4])
  s.ack(176)
  expect(await resume).toEqual({ value: { index: 0, accepted: true, executionConfirmed: false } })

  s.sent.length = 0
  const late = settle(s.protocol.resumeMission(0))
  s.arm(false); current(s, 0x1201)
  expect(await late).toMatchObject({ error: { code: 'unavailable' } })
  expect(s.sent.map(f => f.id)).toEqual([41])

  s.arm(true)
  const silent = settle(s.protocol.resumeMission(0)); s.advance(5000)
  expect(await silent).toMatchObject({ error: { code: 'timeout' } })
  await expect(s.protocol.resumeMission(0)).rejects.toMatchObject({ code: 'ambiguous' })
})

test('without plan IDs a change is reported as unknown, not as absent', async () => {
  const s = await session('ardupilot')
  await upload(s, 0); current(s, 0)
  expect(s.protocol.snapshot().plan).toEqual({ count: 1, id: null, changed: null })
})

test('reading the plan back shows an edit that ArduPilot does not report, and blocks a resume', async () => {
  const s = await session('ardupilot')
  const plan = [waypoint, { ...waypoint, altitudeM: 20.004, holdSeconds: 3, yawDeg: 90 }, { command: 178, speedMps: 2.5 }] as const
  /** Answers a whole download with these items. */
  const check = async (items: readonly StoredMissionItem[]) => {
    const checked = settle(s.protocol.checkPlan())
    s.deliver(44, missionCountPayload(items.length, 245, 191))
    items.forEach((item, index) => s.deliver(73, missionItemPayload(item, index, 245, 191)))
    return checked
  }
  await expect(s.protocol.checkPlan()).rejects.toMatchObject({ code: 'unavailable' })
  const sending = s.protocol.uploadMission(plan)
  plan.forEach((_, index) => s.deliver(51, missionCountPayload(index, 245, 191)))
  s.deliver(47, missionAckPayload(0, 245, 191))
  await sending
  // Home moved, and ArduPilot keeps whole centimetres and no heading.
  const stored = [{ ...waypoint, latitudeDeg: 0.0015 }, { ...waypoint, altitudeM: 20, holdSeconds: 3, acceptanceRadiusM: 0, yawDeg: 0 }, plan[2]].map(normalizeMissionItem)
  expect(await check(stored)).toEqual({ value: { count: 3, id: null, changed: null, checkedAtMs: 0 } })
  expect(await check(stored.with(1, normalizeMissionItem({ ...waypoint, altitudeM: 21, holdSeconds: 3 })))).toMatchObject({ value: { count: 3, changed: true } })
  await expect(s.protocol.resumeMission(1)).rejects.toMatchObject({ code: 'unavailable' })
  // Restoring the old contents is still another client's edit.
  expect(await check(stored)).toMatchObject({ value: { changed: true } })
})

test('only values a firmware rounds or drops are ignored when plans are compared', () => {
  const home = normalizeMissionItem(waypoint), step = normalizeMissionItem({ ...waypoint, holdSeconds: 2.5, passRadiusM: 4, yawDeg: 270 })
  const same = (change: Partial<typeof waypoint> & Record<string, unknown>, driver: AutopilotDriverId) => samePlan([home, step], [home, { ...step, ...change } as StoredMissionItem], driver)
  for (const driver of ['ardupilot', 'px4'] as const) {
    expect(same({}, driver)).toBe(true)
    expect(same({ passRadiusM: 0, altitudeM: 10.01 }, driver)).toBe(true)
    for (const change of [{ latitudeDeg: 0.0010001 }, { frame: 5 }, { altitudeM: 10.02 }, { holdSeconds: 4 }] as Parameters<typeof same>[0][]) expect(same(change, driver)).toBe(false)
    expect(samePlan([home, step], [home], driver)).toBe(false)
    expect(samePlan([home, step], [home, { command: 20 }], driver)).toBe(false)
  }
  expect(same({ yawDeg: -90.001 }, 'px4')).toBe(true)
  for (const change of [{ yawDeg: 90 }, { yawDeg: null }, { acceptanceRadiusM: 5 }, { holdSeconds: 2 }]) {
    expect(same(change, 'px4')).toBe(false)
    expect(same(change, 'ardupilot')).toBe(true)
  }
  const jump = normalizeMissionItem({ command: 177, toIndex: 1, repeats: 2 })
  expect(samePlan([home, step, jump], [home, step, { ...jump, repeats: 3 } as StoredMissionItem], 'px4')).toBe(false)
})
