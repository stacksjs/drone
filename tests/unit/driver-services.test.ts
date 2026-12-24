import { expect, test } from 'bun:test'
import vectors from '../fixtures/drivers/wire.json'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import { clockRequestPayload, downloadVehicleLog, logDataPayload, logListPayload, parseClock, parseLogData, parseLogEntry } from '../../resources/functions/drone/drivers/vehicle-services'

const packet = (name: keyof typeof vectors.packets) => decodeDatagram(Uint8Array.fromHex(vectors.packets[name]))[0]!
const content = (at: number) => (at * 7 + (at >> 8)) & 255

async function session(driver: AutopilotDriverId = 'ardupilot') {
  let now = 0, seq = 0
  const sent: { id: number, payload: Uint8Array }[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id !== 0) sent.push({ id, payload: payload.slice() }) } })
  const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, 1, 1))[0]!)
  const heartbeat = () => { const p = new Uint8Array(9); p.set([2, driver === 'ardupilot' ? 3 : 12, 0, 4, 3], 4); deliver(0, p) }
  const advance = (ms: number) => { const to = now + ms; while (now < to) { now = Math.min(to, now + 250); heartbeat(); protocol.tick() } }
  heartbeat()
  const discovered = protocol.discover(), version = packet('version').payload.slice(), ack = new Uint8Array(10)
  new DataView(version.buffer).setBigUint64(0, 57356n | (driver === 'px4' ? 16n : 131072n), true)
  new DataView(ack.buffer).setUint16(0, 512, true); ack.set([245, 191], 8)
  deliver(148, version); deliver(77, ack); await discovered
  sent.length = 0
  const entry = (id: number, count: number, size: number, time = 1_700_000_000) => { const p = new Uint8Array(14), v = new DataView(p.buffer); v.setUint32(0, time, true); v.setUint32(4, size, true); v.setUint16(8, id, true); v.setUint16(10, count, true); deliver(118, p) }
  const data = (id: number, offset: number, count: number) => { const p = new Uint8Array(97), v = new DataView(p.buffer); v.setUint32(0, offset, true); v.setUint16(4, id, true); p[6] = count; for (let i = 0; i < count; i++) p[7 + i] = content(offset + i); deliver(120, p) }
  const requests = () => sent.filter(f => f.id === 119).map(f => { const v = new DataView(f.payload.buffer); return [v.getUint32(0, true), v.getUint32(4, true)] })
  const listed = async (size: number) => { const list = protocol.listLogs(), id = driver === 'px4' ? 0 : 1; entry(id, 1, size); await list; sent.length = 0; return id }
  return { protocol, sent, deliver, entry, data, requests, listed, advance }
}
const settle = (operation: Promise<unknown>) => operation.then(value => ({ value }), error => ({ error }))

test('log and clock messages match independent pymavlink vectors', () => {
  const wire = (id: number, payload: Uint8Array) => encodeFrameV2(id, payload, 11).toHex()
  expect(wire(117, logListPayload(0, 0xFFFF, 1, 1))).toBe(vectors.packets.logList)
  expect(wire(119, logDataPayload(2, 180, 90, 1, 1))).toBe(vectors.packets.logRequest)
  expect(wire(122, new Uint8Array([1, 1]))).toBe(vectors.packets.logEnd)
  expect(wire(111, clockRequestPayload(1234567890123n))).toBe(vectors.packets.clockRequest)
  expect(parseLogEntry(packet('logEntry'))).toEqual({ count: 3, log: { id: 2, sizeBytes: 123456, modifiedAtS: 1_700_000_000 } })
  expect(parseLogData(packet('logData'))).toEqual({ id: 2, offset: 180, data: new Uint8Array([7, 8, 9]) })
  expect(parseClock(packet('clockReply'))).toEqual({ vehicleNs: 5_000_000_000n, localNs: 1234567890123n })
})

test('a log list asks again only from the first entry it is missing', async () => {
  const s = await session(), list = settle(s.protocol.listLogs())
  s.entry(1, 3, 100); s.entry(3, 3, 300, 0)
  s.advance(500)
  expect(s.sent.filter(f => f.id === 117).map(f => [...f.payload])).toEqual([[0, 0, 255, 255, 1, 1], [2, 0, 3, 0, 1, 1]])
  s.entry(3, 3, 350, 0); s.entry(2, 3, 200)
  expect(await list).toEqual({ value: [{ id: 1, sizeBytes: 100, modifiedAtS: 1_700_000_000 }, { id: 2, sizeBytes: 200, modifiedAtS: 1_700_000_000 }, { id: 3, sizeBytes: 300, modifiedAtS: null }] })
})

test('an empty, changing or impossible list never becomes a partial one', async () => {
  const s = await session()
  const empty = settle(s.protocol.listLogs()); s.entry(0, 0, 0, 0)
  expect(await empty).toEqual({ value: [] })
  for (const [send, message] of [
    [() => { s.entry(1, 3, 1); s.entry(2, 4, 1) }, 'changed'], [() => s.entry(4, 3, 1), 'outside'], [() => s.entry(1, 1025, 1), 'bound'],
  ] as const) {
    const list = settle(s.protocol.listLogs()); send()
    expect(((await list) as { error: Error }).error.message).toContain(message)
  }
  const silent = settle(s.protocol.listLogs()); s.advance(2500)
  expect(await silent).toMatchObject({ error: { code: 'timeout' } })
  expect(s.protocol.snapshot().quarantined).toEqual([])
})

test('a log read fills gaps after each window and returns exact bytes', async () => {
  const s = await session('px4'), size = 90 * 300 + 17, id = await s.listed(size), lost = new Set([2, 3, 255])
  const read = s.protocol.readLog(id, 0, size)
  for (let served = 0; served < s.requests().length; served++) {
    const [from, count] = s.requests()[served] as [number, number]
    for (let at = from; at < from + count; at += 90) if (!lost.delete(at / 90)) s.data(id, at, Math.min(90, from + count - at))
    if (served + 1 === s.requests().length) s.advance(500)
  }
  expect(await read).toEqual(Uint8Array.from({ length: size }, (_, at) => content(at)))
  expect(s.requests()).toEqual([[0, 23040], [180, 180], [22950, 4067]])
})

test('a full packet past the requested range keeps only the bytes that were asked for', async () => {
  // PX4 always fills a packet up to the end of the log. ArduPilot stops at the requested range.
  const s = await session('px4'), id = await s.listed(1000), read = settle(s.protocol.readLog(id, 0, 100))
  s.data(id, 0, 90); s.data(id, 90, 90)
  expect(await read).toEqual({ value: Uint8Array.from({ length: 100 }, (_, at) => content(at)) })
  // The range after it starts where the first one stopped, not where the packet stopped.
  const next = settle(s.protocol.readLog(id, 100, 50)); s.data(id, 100, 90)
  expect(await next).toEqual({ value: Uint8Array.from({ length: 50 }, (_, at) => content(100 + at)) })
})

test('packets for another log, range or alignment are ignored and a short log is refused', async () => {
  const s = await session(), id = await s.listed(1000), read = settle(s.protocol.readLog(id, 90, 180))
  s.data(id + 1, 90, 90); s.data(id, 0, 90); s.data(id, 270, 90); s.data(id, 100, 90)
  expect(s.protocol.snapshot().active?.key).toBe('logs')
  s.data(id, 90, 40)
  expect(await read).toMatchObject({ error: { code: 'invalid-response' } })
  expect(s.sent.at(-1)!.id).toBe(122)
})

test('cancelling or losing a read tells the vehicle to stop and leaves nothing uncertain', async () => {
  const s = await session(), id = await s.listed(900), controller = new AbortController()
  const cancelled = settle(s.protocol.readLog(id, 0, 900, { signal: controller.signal })); controller.abort()
  expect(await cancelled).toMatchObject({ error: { code: 'cancelled' } })
  expect(s.sent.map(f => f.id)).toEqual([119, 122])
  const silent = settle(s.protocol.readLog(id, 0, 900)); s.advance(2500)
  expect(await silent).toMatchObject({ error: { code: 'timeout' } })
  expect(s.sent.at(-1)!.id).toBe(122)
  expect(s.protocol.snapshot().quarantined).toEqual([])
  for (const [offset, count] of [[0, 901], [900, 1], [-1, 10], [0, 0]] as const) await expect(s.protocol.readLog(id, offset, count)).rejects.toThrow('range')
  await expect(s.protocol.readLog(id + 1, 0, 1)).rejects.toThrow('listed')
})

test('a copy continues from the last byte written', async () => {
  const log = { id: 1, sizeBytes: 600_000, modifiedAtS: null }, copied = new Uint8Array(log.sizeBytes), reads: number[][] = []
  let failAt = 262_144
  const readLog = async (_: number, offset: number, length: number) => {
    reads.push([offset, length])
    if (offset === failAt) throw new Error('link lost')
    return Uint8Array.from({ length }, (__, i) => content(offset + i))
  }
  let written = 0
  const write = (bytes: Uint8Array, offset: number) => { copied.set(bytes, offset); written = offset + bytes.length }
  await expect(downloadVehicleLog({ readLog }, log, write)).rejects.toThrow('link lost')
  failAt = -1
  await downloadVehicleLog({ readLog }, log, write, { fromByte: written })
  expect(copied).toEqual(Uint8Array.from({ length: log.sizeBytes }, (_, at) => content(at)))
  expect(reads).toEqual([[0, 262_144], [262_144, 262_144], [262_144, 262_144], [524_288, 75_712]])
  await expect(downloadVehicleLog({ readLog }, log, write, { fromByte: 600_001 })).rejects.toThrow('inside the log')
})

test('clock offset keeps the fastest round trip and ignores late or unrelated answers', async () => {
  const s = await session(), bootNs = 90_000_000_000n, trips = [40, 12, 60, 8, 30, 30, 30, 30]
  const measured = s.protocol.measureClockOffset()
  const last = () => new DataView(s.sent.at(-1)!.payload.buffer).getBigInt64(8, true)
  const reply = (localNs: bigint, vehicleNs: bigint) => { const p = new Uint8Array(16), v = new DataView(p.buffer); v.setBigInt64(0, vehicleNs, true); v.setBigInt64(8, localNs, true); s.deliver(111, p) }
  reply(last(), 0n) // The autopilot's own request.
  const stale = last(); s.advance(500)
  expect(last()).toBeGreaterThan(stale)
  reply(stale, bootNs)
  for (const trip of trips) {
    const sentNs = last()
    s.advance(trip)
    // The answer is stamped just before it arrives, the worst uneven delay.
    reply(sentNs, sentNs + BigInt(trip) * 1_000_000n + bootNs)
  }
  const result = await measured
  expect(result).toMatchObject({ uncertaintyMs: 4, samples: 8 })
  expect(Math.abs(result.offsetMs - 90_000)).toBeLessThanOrEqual(result.uncertaintyMs + 1e-6)
})
