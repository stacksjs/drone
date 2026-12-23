import { expect, test } from 'bun:test'
import vectors from '../fixtures/drivers/wire.json'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import { createFileBenchServer } from '../../resources/functions/drone/drivers/bench-files'
import { createDriverProtocol } from '../../resources/functions/drone/drivers/protocol'
import type { FileCopyPoint } from '../../resources/functions/drone/drivers/vehicle-files'
import { downloadVehicleFile, fileChecksum, filePath, fileRequestPayload, parseFileEntries, parseFileReply } from '../../resources/functions/drone/drivers/vehicle-files'

const packet = (name: keyof typeof vectors.packets) => decodeDatagram(Uint8Array.fromHex(vectors.packets[name]))[0]!
const content = (length: number) => Uint8Array.from({ length }, (_, at) => at * 7 + (at >> 8))
const text = (value: string) => new TextEncoder().encode(value)
const settle = (operation: Promise<unknown>) => operation.then(value => ({ value }), error => ({ error }))
const drivers = ['ardupilot', 'px4'] as const

async function session(driver: AutopilotDriverId, contents: [string, Uint8Array][] = [], options: { flags?: bigint, change?: (reply: Uint8Array, count: number) => Uint8Array | null } = {}) {
  let now = 0, seq = 0, replies = 0
  const files = new Map(contents), server = createFileBenchServer(driver, files), queue: Uint8Array[] = []
  const protocol = createDriverProtocol({ driver, kind: 'sitl', systemId: 1, componentId: 1, now: () => now, transmit(id, payload) { if (id === 110) queue.push(payload.slice()) } })
  const deliver = (id: number, payload: Uint8Array) => protocol.receive(decodeDatagram(encodeFrameV2(id, payload, seq++ % 256, 1, 1))[0]!)
  const heartbeat = () => { const p = new Uint8Array(9); p.set([2, driver === 'ardupilot' ? 3 : 12, 0, 4, 3], 4); deliver(0, p) }
  const pump = () => {
    while (queue.length) {
      const reply = server.answer(queue.shift()!), changed = options.change ? options.change(reply.slice(), replies++) : reply
      if (changed) deliver(110, changed)
    }
  }
  const advance = (ms: number) => { const to = now + ms; while (now < to) { now = Math.min(to, now + 250); heartbeat(); protocol.tick(); pump() } }
  /** Answers requests until the operation settles. Time moves only when nothing is left to answer. */
  async function complete<T>(operation: Promise<T>) {
    let done = false
    const settled = settle(operation).finally(() => { done = true })
    for (let turn = 0; !done && turn < 5000; turn++) { pump(); await Promise.resolve(); await Promise.resolve(); if (!queue.length && !done) { await new Promise(resolve => setImmediate(resolve)); if (!queue.length && !done) advance(250) } }
    return settled as Promise<{ value?: T, error?: Error & { code?: string } }>
  }
  heartbeat()
  const discovered = protocol.discover(), version = packet('version').payload.slice(), ack = new Uint8Array(10)
  new DataView(version.buffer).setBigUint64(0, (options.flags ?? 57388n) | (driver === 'px4' ? 16n : 131072n), true)
  new DataView(ack.buffer).setUint16(0, 512, true); ack.set([245, 191], 8)
  deliver(148, version); deliver(77, ack); await discovered
  return { protocol, server, files, queue, complete, deliver, advance, now: () => now }
}

test('file messages match independent pymavlink vectors', () => {
  const wire = (payload: Uint8Array) => encodeFrameV2(110, payload, 11).toHex()
  expect(wire(fileRequestPayload({ sequence: 7, session: 0, operation: 3, offset: 2, data: filePath('/APM/LOGS') }, 1, 1))).toBe(vectors.packets.fileList)
  expect(wire(fileRequestPayload({ sequence: 65535, session: 1, operation: 5, offset: 478, size: 239 }, 1, 1))).toBe(vectors.packets.fileRead)
  const entries = parseFileReply(packet('fileEntries'))
  expect(entries).toMatchObject({ addressed: true, sequence: 8, operation: 3, offset: 2, accepted: true, refusal: null })
  expect(parseFileEntries(entries.data)).toEqual({ count: 3, files: [{ name: 'scripts', kind: 'directory', sizeBytes: null }, { name: 'notes.txt', kind: 'file', sizeBytes: 1234 }] })
  expect(parseFileReply(packet('fileRefused'))).toMatchObject({ sequence: 0, session: 1, operation: 5, accepted: false, refusal: 6 })
})

test('the checksum starts from zero without inversion, as both firmwares calculate it', () => {
  // The bitwise definition both tables are built from.
  const bitwise = (bytes: Uint8Array) => { let crc = 0; for (const byte of bytes) { crc ^= byte; for (let i = 0; i < 8; i++) crc = crc & 1 ? crc >>> 1 ^ 0xEDB88320 : crc >>> 1 } return crc >>> 0 }
  const bytes = content(1000)
  expect(fileChecksum(bytes)).toBe(bitwise(bytes))
  expect(fileChecksum(bytes.subarray(300), fileChecksum(bytes.subarray(0, 300)))).toBe(bitwise(bytes))
  expect(fileChecksum(new Uint8Array())).toBe(0)
})

for (const driver of drivers) test(`${driver} directory pages join into one list`, async () => {
  const names = Array.from({ length: 40 }, (_, i) => `/logs/record-${String(i).padStart(3, '0')}.bin`)
  const s = await session(driver, [...names.map((name, i): [string, Uint8Array] => [name, content(i)]), ['/logs/old/a.bin', content(1)]])
  const { value } = await s.complete(s.protocol.listFiles('/logs'))
  expect(value).toHaveLength(41)
  expect(value!.slice(0, 2)).toEqual([{ name: 'record-000.bin', kind: 'file', sizeBytes: 0 }, { name: 'record-001.bin', kind: 'file', sizeBytes: 1 }])
  expect(value!.at(-1)).toEqual({ name: 'old', kind: 'directory', sizeBytes: null })
  expect(s.server.received.length).toBeGreaterThan(3)
  expect((await s.complete(s.protocol.listFiles('/empty'))).value).toEqual([])
})

for (const driver of drivers) test(`${driver} file survives lost replies in every step and matches the checksum of the vehicle`, async () => {
  const bytes = content(70_000), answered = new Set<number>()
  // The first answer of each kind is lost, and one more in the middle of the copy.
  const s = await session(driver, [['/data/record.bin', bytes]], { change: (reply, count) => answered.has(reply[8]!) && count !== 150 ? reply : (answered.add(reply[8]!), null) })
  const copied = new Uint8Array(bytes.length), points: FileCopyPoint[] = []
  const { value, error } = await s.complete(downloadVehicleFile(s.protocol, '/data/record.bin', (part, offset, next) => { copied.set(part, offset); points.push(next) }))
  expect(error).toBeUndefined()
  expect(value).toEqual({ path: '/data/record.bin', sizeBytes: 70_000, checksum: fileChecksum(bytes), verified: true })
  expect(copied).toEqual(bytes)
  expect(points.map(point => point.offset)).toEqual([65_536, 70_000])
  expect(s.server.open).toBeNull()
  expect([...answered].sort((a, b) => a - b)).toEqual([1, 2, 4, 5, 14])
  // A repeated request keeps its sequence number, so the vehicle repeats its answer instead of acting twice.
  const opens = s.server.received.filter(item => item.operation === 4)
  expect(opens).toHaveLength(3)
  expect(opens[0]!.sequence).toBe(opens[1]!.sequence)
})

test('a copy continues from a reported point and refuses a file that changed', async () => {
  const bytes = content(70_000), s = await session('px4', [['/a.bin', bytes]]), points: FileCopyPoint[] = []
  await s.complete(downloadVehicleFile(s.protocol, '/a.bin', (_, __, next) => { points.push(next) }))
  const rest: number[] = [], from = points[0]!
  expect((await s.complete(downloadVehicleFile(s.protocol, '/a.bin', (_, offset) => { rest.push(offset) }, { from }))).value).toMatchObject({ verified: true, checksum: fileChecksum(bytes) })
  expect(rest).toEqual([65_536])
  // Same size, different bytes before the point: only the checksum can see it.
  const changed = bytes.slice(); changed[5]! ^= 1; s.files.set('/a.bin', changed)
  expect((await s.complete(downloadVehicleFile(s.protocol, '/a.bin', () => {}, { from }))).error?.message).toContain('does not match the checksum')
  s.files.set('/a.bin', content(70_001))
  expect((await s.complete(downloadVehicleFile(s.protocol, '/a.bin', () => {}, { from }))).error?.message).toContain('changed size')
  await expect(downloadVehicleFile(s.protocol, '/a.bin', () => {}, { from: { ...from, offset: 70_001 } })).rejects.toThrow('continue from a point')
})

test('a generated file is copied in one read and never called verified', async () => {
  const s = await session('ardupilot', [['@PARAM/param.pck', content(5000)], ['@SYS/threads.txt', content(65_537)]])
  // ArduPilot declares a large size for these and ends them early.
  const declare = s.server.answer
  s.server.answer = payload => { const reply = declare(payload).slice(); if (payload[6] === 4 && reply[6] === 128) new DataView(reply.buffer).setUint32(15, 1_000_000, true); return reply }
  const parts: Uint8Array[] = []
  expect((await s.complete(downloadVehicleFile(s.protocol, '@PARAM/param.pck', part => { parts.push(part) }))).value).toEqual({ path: '@PARAM/param.pck', sizeBytes: 5000, checksum: fileChecksum(content(5000)), verified: false })
  expect(parts).toEqual([content(5000)])
  expect(s.server.received.some(item => item.operation === 14)).toBe(false)
  expect((await s.complete(downloadVehicleFile(s.protocol, '@SYS/threads.txt', () => {}))).error?.message).toContain('does not fit in one read')
})

test('an ordinary file that ends early is refused, and an empty file is complete', async () => {
  const s = await session('px4', [['/short.bin', content(100)], ['/empty.txt', new Uint8Array()]]), answer = s.server.answer
  s.server.answer = payload => { const reply = answer(payload).slice(); if (payload[6] === 4 && reply[15]) new DataView(reply.buffer).setUint32(15, 400, true); return reply }
  expect((await s.complete(downloadVehicleFile(s.protocol, '/short.bin', () => {}))).error?.message).toContain('ended before')
  expect((await s.complete(downloadVehicleFile(s.protocol, '/empty.txt', () => {}))).value).toMatchObject({ sizeBytes: 0, checksum: 0, verified: true })
})

test('refusals name their reason and leave the session usable', async () => {
  const s = await session('px4', [['/a.bin', content(10)]])
  expect((await s.complete(s.protocol.readFile('/missing.bin', 0, 10))).error).toMatchObject({ code: 'rejected', message: expect.stringContaining('does not exist') })
  expect((await s.complete(s.protocol.readFileChecksum('/missing.bin'))).error).toMatchObject({ code: 'rejected' })
  expect((await s.complete(s.protocol.readFile('/a.bin', 4, 100))).value).toEqual({ bytes: content(10).slice(4), sizeBytes: 10, ended: false })
  expect(s.protocol.snapshot().quarantined).toEqual([])
  const without = await session('px4', [], { flags: 57356n })
  await expect(without.protocol.listFiles('/')).rejects.toMatchObject({ code: 'unavailable' })
  for (const path of ['relative', '/a/../b', '/a\n', '/é', '', `/${'a'.repeat(240)}`]) await expect(s.protocol.listFiles(path)).rejects.toThrow('Vehicle path')
  for (const [offset, length] of [[-1, 1], [0, 0], [0, 65_537], [0.5, 1]] as const) await expect(s.protocol.readFile('/a.bin', offset, length)).rejects.toThrow('range')
})

test('answers for another client, request or offset are never taken as file bytes', async () => {
  const bytes = content(300)
  for (const alter of [
    (reply: Uint8Array) => { reply[1] = 246 }, (reply: Uint8Array) => { reply[3]! ^= 4 }, (reply: Uint8Array) => { reply[8] = 3 },
  ]) {
    const s = await session('ardupilot', [['/a.bin', bytes]], { change: reply => { if (reply[8] === 5) alter(reply); return reply } })
    expect((await s.complete(s.protocol.readFile('/a.bin', 0, 300))).error).toMatchObject({ code: 'timeout' })
  }
  for (const alter of [(reply: Uint8Array) => { reply[5] = 9 }, (reply: Uint8Array) => { reply[11] = 1 }, (reply: Uint8Array) => { reply[7] = 0 }]) {
    const s = await session('ardupilot', [['/a.bin', bytes]], { change: reply => { if (reply[8] === 5) alter(reply); return reply } })
    expect((await s.complete(s.protocol.readFile('/a.bin', 0, 300))).error).toMatchObject({ code: 'invalid-response' })
    // The vehicle is told to close the file even though the read failed.
    expect(s.queue.concat().some(payload => payload[6] === 1) || s.server.open === null).toBe(true)
  }
})

test('damaged listings are refused instead of returned in part', () => {
  for (const damaged of ['', 'Fa\t1', '\0\0', 'Fa\0', 'Da\t1\0', 'Fa\tx\0', 'Fa\t4294967296\0', 'Fa/b\t1\0', 'Xa\0', 'F\t1\0', 'Fa\t1\t2\0']) expect(() => parseFileEntries(text(damaged)), JSON.stringify(damaged)).toThrow()
  expect(() => parseFileEntries(new Uint8Array([70, 0xFF, 9, 49, 0]))).toThrow()
})

test('cancelling a read closes the file and the next read starts clean', async () => {
  const s = await session('ardupilot', [['/a.bin', content(5000)]]), controller = new AbortController()
  let reads = 0
  const answer = s.server.answer
  s.server.answer = payload => { if (payload[6] === 5 && ++reads === 3) controller.abort(); return answer(payload) }
  expect((await s.complete(s.protocol.readFile('/a.bin', 0, 5000, { signal: controller.signal }))).error).toMatchObject({ code: 'cancelled' })
  expect((await s.complete(s.protocol.readFile('/a.bin', 0, 5000))).value!.bytes).toEqual(content(5000))
})

test('a slow checksum is asked for again only every two seconds', async () => {
  const s = await session('ardupilot', [['/a.bin', content(50)]]), answer = s.server.answer, asked: number[] = []
  s.server.answer = payload => { asked.push(s.now()); const reply = answer(payload); if (asked.length < 3) { const other = reply.slice(); other[1] = 9; return other } return reply }
  const started = s.now()
  expect((await s.complete(s.protocol.readFileChecksum('/a.bin'))).value).toBe(fileChecksum(content(50)))
  expect(asked.map(at => at - started)).toEqual([0, 2000, 4000])
})

test('a physical telemetry link cannot ask for files', async () => {
  const sent: number[] = [], protocol = createDriverProtocol({ driver: 'px4', kind: 'telemetry-only', systemId: 1, componentId: 1, now: () => 0, transmit: id => { sent.push(id) } })
  for (const request of [() => protocol.listFiles('/'), () => protocol.readFile('/a', 0, 1), () => protocol.readFileChecksum('/a')]) await expect(request()).rejects.toMatchObject({ code: 'read-only' })
  expect(sent).toEqual([])
})
