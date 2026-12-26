import { expect, test } from 'bun:test'
import vectors from '../fixtures/drivers/wire.json'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import { missionAckPayload, missionCountPayload } from '../../resources/functions/drone/drivers/messages'
import type { GeofenceRegion, RallyPoint } from '../../resources/functions/drone/drivers/plan-items'
import { fenceItems, fenceRegions, parsePlanItem, planItemPayload, rallyItems, rallyPoints } from '../../resources/functions/drone/drivers/plan-items'
import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'

const packet = (name: keyof typeof vectors.packets) => decodeDatagram(Uint8Array.fromHex(vectors.packets[name]))[0]!
const home = { latitudeDeg: 47.3977418, longitudeDeg: 8.5455938 }
const field: GeofenceRegion = { kind: 'polygon', rule: 'stay-inside', vertices: [{ latitudeDeg: 47.397, longitudeDeg: 8.545 }, home, { latitudeDeg: 47.399, longitudeDeg: 8.547 }, { latitudeDeg: 47.397, longitudeDeg: 8.547 }] }
const mast: GeofenceRegion = { kind: 'circle', rule: 'stay-outside', center: { latitudeDeg: -35.3632621, longitudeDeg: 149.1652374 }, radiusM: 12.5 }
const rally: RallyPoint = { ...home, frame: 6, altitudeM: 30 }
const waypoint = { command: 16 as const, frame: 6 as const, latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 10 }

async function session(driver: AutopilotDriverId = 'px4', flags = 57356n, softwareVersion?: number) {
  let now = 0, seq = 0
  const sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) } })
  const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, 1, 1))[0]!)
  const heartbeat = () => { const p = new Uint8Array(9); p.set([2, driver === 'ardupilot' ? 3 : 12, 0, 4, 3], 4); deliver(0, p) }
  const advance = (to: number) => { while (now < to) { now = Math.min(to, now + 500); heartbeat(); protocol.tick() } }
  heartbeat()
  const discovered = protocol.discover(), version = packet('version').payload.slice(), ack = new Uint8Array(10)
  new DataView(version.buffer).setBigUint64(0, flags | (driver === 'px4' ? 16n : 131072n), true)
  if (softwareVersion !== undefined) new DataView(version.buffer).setUint32(16, softwareVersion, true)
  new DataView(ack.buffer).setUint16(0, 512, true); ack.set([245, 191], 8)
  deliver(148, version); deliver(77, ack); await discovered
  sent.length = 0
  const request = (seq: number, type: number) => deliver(51, missionCountPayload(seq, 245, 191, type))
  const count = (total: number, type: number) => deliver(44, missionCountPayload(total, 245, 191, type))
  const accept = (type: number, result = 0) => deliver(47, missionAckPayload(result, 245, 191, type))
  /** Answers the home request that a PX4 fence upload sends first, then waits for the next step. */
  const answerHome = async (place: { latitudeDeg: number, longitudeDeg: number } | null) => {
    const reply = new Uint8Array(10), position = new Uint8Array(52), v = new DataView(position.buffer)
    new DataView(reply.buffer).setUint16(0, 512, true); reply.set([place ? 0 : 2], 2); reply.set([245, 191], 8)
    if (place) { v.setInt32(0, Math.round(place.latitudeDeg * 1e7), true); v.setInt32(4, Math.round(place.longitudeDeg * 1e7), true) }
    expect(sent.map(f => f.id)).toEqual([76])
    sent.length = 0
    deliver(77, reply)
    if (place) deliver(242, position)
    await Bun.sleep(0)
  }
  /** Answers the circle rate request that an ArduCopter 4.7 plan with turns sends first. */
  const answerCircleRate = async (rate: number) => {
    const value = new Uint8Array(25), v = new DataView(value.buffer)
    v.setFloat32(0, rate, true); v.setUint16(4, 1, true); value.set(new TextEncoder().encode('CIRCLE_RATE'), 8); value[24] = 9
    expect(sent.map(f => f.id)).toEqual([20])
    sent.length = 0
    deliver(22, value)
    await Bun.sleep(0)
  }
  return { protocol, sent, deliver, request, count, accept, advance, answerHome, answerCircleRate }
}
const settle = (operation: Promise<unknown>) => operation.then(value => ({ value }), error => ({ error }))

test('fence and rally messages match independent pymavlink vectors', () => {
  const items = fenceItems([field, mast]), points = rallyItems([rally], 'px4')
  const wire = (id: number, payload: Uint8Array) => encodeFrameV2(id, payload, 11).toHex()
  expect(wire(44, missionCountPayload(items.length, 1, 1, 1))).toBe(vectors.packets.fenceCount)
  expect(wire(73, planItemPayload(items[1]!, 1, 1, 1, 1))).toBe(vectors.packets.fenceVertex)
  expect(wire(73, planItemPayload(items[4]!, 4, 1, 1, 1))).toBe(vectors.packets.fenceCircle)
  expect(wire(51, missionCountPayload(0, 1, 1, 2))).toBe(vectors.packets.rallyRequest)
  expect(wire(73, planItemPayload(points[0]!, 0, 2, 1, 1))).toBe(vectors.packets.rallyPoint)
  expect(wire(47, missionAckPayload(0, 1, 1, 2))).toBe(vectors.packets.rallyAck)
  expect(parsePlanItem(packet('storedVertex'))).toEqual(items[1]!)
  expect(rallyPoints([parsePlanItem(packet('storedRally'))])).toEqual([rally])
  expect(fenceRegions(items)).toEqual([field, mast])
})

test('adjacent polygons with the same rule and size stay separate', () => {
  const regions = [field, field, { ...field, rule: 'stay-outside' as const }]
  expect(fenceRegions(fenceItems(regions))).toEqual(regions)
})

test('invalid regions and points are refused before anything is sent', async () => {
  const s = await session('ardupilot')
  const corner = { latitudeDeg: 0, longitudeDeg: 0 }
  for (const [regions, reason] of [
    [[{ ...field, vertices: [corner, home] }], 'three vertices'],
    [[{ ...mast, radiusM: 0 }], 'radius'],
    [[{ ...mast, radiusM: Number.NaN }], 'radius'],
    [[{ ...mast, center: { latitudeDeg: 91, longitudeDeg: 0 } }], 'coordinate bounds'],
    [[{ ...field, rule: 'near' }], 'Unknown fence region'],
    [[{ ...field, vertices: Array.from({ length: 129 }, () => corner) }], '128 item'],
    [Array.from({ length: 33 }, () => field), '128 item'],
  ] as const) await expect(s.protocol.uploadFence(regions as unknown as GeofenceRegion[])).rejects.toThrow(reason)
  await expect(s.protocol.uploadRally([{ ...rally, altitudeM: 30.5 }])).rejects.toThrow('whole metres')
  await expect(s.protocol.uploadRally([{ ...rally, frame: 11 as 6 }])).rejects.toThrow('above sea level')
  expect(s.sent).toEqual([])
  expect(s.protocol.snapshot().quarantined).toEqual([])
})

test('a plan the autopilot does not advertise is never attempted', async () => {
  const s = await session('px4', 8204n)
  await expect(s.protocol.uploadFence([field])).rejects.toMatchObject({ code: 'unavailable' })
  await expect(s.protocol.downloadRally()).rejects.toMatchObject({ code: 'unavailable' })
  expect(s.sent).toEqual([])
})

test('only messages for the same plan can advance or accept a fence upload', async () => {
  const s = await session(), upload = settle(s.protocol.uploadFence([mast]))
  await s.answerHome(home)
  s.request(0, 0); s.request(0, 2); s.accept(0)
  expect(s.sent.map(f => f.id)).toEqual([44])
  s.accept(1) // Too early: the item has not been requested.
  expect(s.protocol.snapshot().active?.key).toBe('fence')
  s.request(0, 1)
  expect(s.sent.map(f => [f.id, f.payload.at(-1)])).toEqual([[44, 1], [73, 1]])
  s.accept(0, 5)
  expect(s.protocol.snapshot().active?.key).toBe('fence')
  s.accept(1)
  expect(await upload).toEqual({ value: { count: 1, accepted: true } })
})

test('PX4 fence regions that home breaks are refused before the fence is touched', async () => {
  const inField = { latitudeDeg: 47.3975, longitudeDeg: 8.5465 }, around: GeofenceRegion = { ...mast, center: inField }
  for (const [place, regions, ignored] of [
    [{ latitudeDeg: 47.5, longitudeDeg: 8.5 }, [mast, field], '1'],
    [inField, [field, around], '1'],
    [mast.center, [field, mast], '0, 1'],
  ] as const) {
    const s = await session(), refused = settle(s.protocol.uploadFence(regions))
    await s.answerHome(place)
    expect(await refused).toMatchObject({ error: { code: 'unavailable', message: `PX4 would ignore fence region ${ignored}, because home breaks its rule` } })
    expect(s.sent).toEqual([])
    expect(s.protocol.snapshot().quarantined).toEqual([])
  }
})

test('a PX4 fence is sent when home keeps it, is not set, or the caller allows an ignored region', async () => {
  for (const place of [{ latitudeDeg: 47.3975, longitudeDeg: 8.5465 }, null, 'allowed'] as const) {
    const s = await session(), upload = settle(s.protocol.uploadFence([field], { allowIgnoredRegions: place === 'allowed' }))
    if (place !== 'allowed') await s.answerHome(place)
    for (let seq = 0; seq < 4; seq++) s.request(seq, 1)
    s.accept(1)
    expect(await upload).toEqual({ value: { count: 4, accepted: true } })
    expect(s.sent.map(f => f.id)).toEqual([44, 73, 73, 73, 73])
  }
})

test('a PX4 fence is not sent when home does not arrive, and removing or ArduPilot fences do not ask', async () => {
  const s = await session(), silent = settle(s.protocol.uploadFence([field]))
  s.advance(10000)
  expect(await silent).toMatchObject({ error: { code: 'timeout' } })
  expect(s.sent.every(f => f.id === 76)).toBe(true)
  const cleared = await session(), removed = settle(cleared.protocol.uploadFence([]))
  cleared.accept(1)
  expect(await removed).toEqual({ value: { count: 0, accepted: true } })
  const other = await session('ardupilot'), upload = settle(other.protocol.uploadFence([mast]))
  other.request(0, 1); other.accept(1)
  expect(await upload).toEqual({ value: { count: 1, accepted: true } })
})

const turns = (direction: 'clockwise' | 'counterclockwise') => ({ command: 18, frame: 6, latitudeDeg: 0.001, longitudeDeg: 0.002, altitudeM: 10, turns: 1, radiusM: 5, direction } as const)

test('turns that ArduCopter 4.7 would fly the wrong way are refused before anything is sent', async () => {
  for (const [rate, plan, reason] of [
    [20, [waypoint, turns('clockwise'), turns('counterclockwise')], 'fly the turns clockwise in item 2'],
    [-20, [waypoint, turns('clockwise'), waypoint, turns('clockwise')], 'fly the turns counterclockwise in item 1, 3'],
    [0, [waypoint, turns('clockwise')], 'never finish the turns in item 1'],
  ] as const) {
    const s = await session('ardupilot', 57356n, 0x040703FF), refused = settle(s.protocol.uploadMission(plan))
    await s.answerCircleRate(rate)
    expect(await refused).toMatchObject({ error: { code: 'unavailable', message: `ArduCopter 4.7 would ${reason}, because CIRCLE_RATE is ${rate}` } })
    expect(s.sent).toEqual([])
    expect(s.protocol.snapshot().quarantined).toEqual([])
  }
})

test('turns are sent when the setting matches, the caller allows them or the version flies the plan', async () => {
  for (const [version, rate, direction, allowed] of [
    [0x040703FF, 20, 'clockwise', false], [0x040703FF, -20, 'counterclockwise', false], [0x040703FF, null, 'counterclockwise', true],
    [0x040603FF, null, 'counterclockwise', false], [0x040800FF, null, 'counterclockwise', false],
  ] as const) {
    const s = await session('ardupilot', 57356n, version), upload = settle(s.protocol.uploadMission([waypoint, turns(direction)], { allowWrongTurns: allowed }))
    if (rate !== null) await s.answerCircleRate(rate)
    s.request(0, 0); s.request(1, 0); s.accept(0)
    expect(await upload).toEqual({ value: { count: 2, accepted: true } })
    expect(s.sent.map(f => f.id)).toEqual([44, 73, 73])
  }
})

test('turns are not sent when the setting does not arrive, and other plans do not ask', async () => {
  const s = await session('ardupilot', 57356n, 0x040703FF), silent = settle(s.protocol.uploadMission([waypoint, turns('clockwise')]))
  s.advance(10000)
  expect(await silent).toMatchObject({ error: { code: 'timeout' } })
  expect(s.sent.every(f => f.id === 20)).toBe(true)
  const other = await session('ardupilot', 57356n, 0x040703FF), upload = settle(other.protocol.uploadMission([waypoint]))
  other.request(0, 0); other.accept(0)
  expect(await upload).toEqual({ value: { count: 1, accepted: true } })
})

test('a fence transfer leaves the known mission and its uncertainty alone', async () => {
  const s = await session(), mission = s.protocol.uploadMission([waypoint])
  s.request(0, 0); s.accept(0); await mission
  s.sent.length = 0
  const fence = settle(s.protocol.uploadFence([mast]))
  await s.answerHome(home)
  s.advance(3000)
  expect(await fence).toMatchObject({ error: { code: 'timeout' } })
  expect(s.protocol.snapshot()).toMatchObject({ quarantined: ['fence'], knownMissionCount: 1 })
  await expect(s.protocol.downloadFence()).rejects.toMatchObject({ code: 'ambiguous' })
  const points = settle(s.protocol.uploadRally([]))
  s.accept(2)
  expect(await points).toEqual({ value: { count: 0, accepted: true } })
})

test('a stored fence that cannot be represented is refused without blocking its replacement', async () => {
  const s = await session('ardupilot')
  const items = fenceItems([field])
  const broken = [
    { items: [{ ...items[0]!, command: 5000, value: 0 }], reason: 'Unsupported fence item 5000' },
    { items: items.slice(0, 3), reason: 'Incomplete fence polygon' },
    { items: [...items.slice(0, 3), { ...items[3]!, command: 5002 }], reason: 'Incomplete fence polygon' },
  ]
  for (const { items: stored, reason } of broken) {
    const read = settle(s.protocol.downloadFence())
    s.count(stored.length, 1)
    stored.forEach((item, seq) => s.deliver(73, planItemPayload(item, seq, 1, 245, 191)))
    expect(await read).toMatchObject({ error: { code: 'invalid-response', message: reason } })
  }
  expect(s.protocol.snapshot().quarantined).toEqual([])
  const replaced = settle(s.protocol.uploadFence([mast]))
  s.request(0, 1); s.accept(1)
  expect(await replaced).toMatchObject({ value: { accepted: true } })
})

test('a repeated final item is acknowledged for its own plan only', async () => {
  const s = await session(), read = s.protocol.downloadRally()
  const item = planItemPayload(rallyItems([rally], 'px4')[0]!, 0, 2, 245, 191)
  s.count(1, 2); s.deliver(73, item)
  expect(await read).toEqual([rally])
  s.sent.length = 0
  s.deliver(73, item)
  const other = item.slice(); other[37] = 1; s.deliver(73, other)
  expect(s.sent.map(f => [f.id, ...f.payload])).toEqual([[47, 1, 1, 0, 2]])
})

test('cancelling names the plan it abandons', async () => {
  const s = await session(), controller = new AbortController()
  const upload = settle(s.protocol.uploadRally([rally], { signal: controller.signal }))
  controller.abort()
  expect(await upload).toMatchObject({ error: { code: 'cancelled' } })
  expect([...s.sent.at(-1)!.payload]).toEqual([1, 1, 15, 2])
  expect(s.protocol.snapshot().quarantined).toEqual(['rally'])
})
