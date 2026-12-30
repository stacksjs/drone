import type { Socket } from 'node:net'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createSocket } from 'node:dgram'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'bun:test'
import { createDriverConnection, createPx4Driver, reconnectLimits } from '../../resources/functions/drone/drivers'
import { reconnectDelayMs } from '../../resources/functions/drone/drivers/reconnect'
import { createMavlinkSigning } from '../../resources/functions/drone/drivers/signing'
import { createSigningStore, openSigningStore } from '../../resources/functions/drone/drivers/signing-store'
import { createMavlinkStreamDecoder, decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import vectors from '../fixtures/drivers/wire.json'

async function until(condition: () => boolean, budgetMs = 4000) {
  const deadline = performance.now() + budgetMs
  while (!condition()) { if (performance.now() > deadline) throw new Error('Reconnection observation timed out'); await Bun.sleep(5) }
}
const versionPayload = Uint8Array.fromHex(vectors.packets.version).subarray(10, -2)

/** Answers discovery and lets each test decide what happens to other commands. */
async function autopilot(options: { sign?: (packet: Uint8Array) => Uint8Array, answer?: (command: number, connection: number) => boolean, uid?: (connection: number) => number, silent?: (connection: number) => boolean } = {}) {
  const sockets: Socket[] = [], commands: number[][] = [], bytes: number[] = [], frames: Uint8Array[][] = []
  let sequence = 0
  const server = createServer(socket => {
    const connection = sockets.push(socket) - 1, decoder = createMavlinkStreamDecoder(options.sign ? { sign: options.sign, verify: () => true } : undefined)
    commands.push([]); bytes.push(0); frames.push([])
    const send = (id: number, payload: Uint8Array) => {
      const packet = encodeFrameV2(id, payload, sequence++ % 256, 1, 1, options.sign ? { sign: options.sign, verify: () => true } : undefined)
      frames[connection]!.push(packet)
      if (!socket.destroyed) socket.write(packet)
    }
    const beat = () => { const heartbeat = new Uint8Array(9); heartbeat.set([2, 12, 0, 4, 3], 4); send(0, heartbeat) }
    if (!options.silent?.(connection)) beat()
    const timer = setInterval(() => { if (!options.silent?.(connection)) beat() }, 200)
    socket.on('error', () => {}); socket.on('close', () => clearInterval(timer))
    socket.on('data', data => {
      const input = typeof data === 'string' ? Buffer.from(data) : data
      bytes[connection]! += input.length
      for (const frame of decoder.push(input)) {
        if (frame.id !== 76) continue
        const command = new DataView(frame.payload.buffer, frame.payload.byteOffset).getUint16(28, true)
        commands[connection]!.push(command)
        if (command !== 512 && !options.answer?.(command, connection)) continue
        const ack = new Uint8Array(10); new DataView(ack.buffer).setUint16(0, command, true); ack.set([245, 191], 8)
        send(77, ack)
        if (command !== 512) continue
        const version = new Uint8Array(78); version.set(versionPayload)
        if (options.uid) new DataView(version.buffer).setBigUint64(8, BigInt(options.uid(connection)), true)
        send(148, version)
      }
    })
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing peer port')
  return { port: address.port, sockets, commands, bytes, frames, close: async () => { for (const socket of sockets) socket.destroy(); await new Promise<void>(resolve => server.close(() => resolve())) } }
}

test('a lost command stays blocked after reconnection and is never repeated', async () => {
  const remote = await autopilot({ answer: (command, connection) => command !== 400 || connection > 0 })
  const states: string[] = []
  const connection = createDriverConnection('px4', { transport: 'tcp', kind: 'sitl', port: remote.port, onChange: ({ state }) => states.push(state) })
  try {
    expect(connection.current()).toBeNull()
    await until(() => connection.current() !== null)
    const first = connection.current()!
    const lost = first.protocol.sendCommand(400, [1]).catch(error => error)
    await until(() => remote.commands[0]!.includes(400))
    remote.sockets[0]!.destroy()
    expect((await lost).code).toBe('transport-lost')
    await until(() => connection.snapshot().state === 'waiting')
    expect(connection.current()).toBeNull()
    expect(connection.snapshot()).toMatchObject({ failures: 1, uncertain: ['command:400'] })
    await until(() => connection.current() !== null)
    const second = connection.current()!
    expect(second).not.toBe(first)
    expect(connection.snapshot().session).toBe(2)
    // Only discovery was sent again.
    await second.protocol.sendCommand(511, [32, 200000])
    expect(remote.commands[1]).toEqual([512, 511])
    await expect(second.protocol.sendCommand(400, [1])).rejects.toThrow('Reconcile')
    expect(() => connection.reconcile('command:401')).toThrow('No uncertain transaction')
    connection.reconcile('command:400')
    expect(connection.snapshot().uncertain).toEqual([])
    expect(await second.protocol.sendCommand(400, [1])).toMatchObject({ command: 400, executionConfirmed: false })
    await expect(first.protocol.sendCommand(511)).rejects.toHaveProperty('code', 'transport-lost')
    expect(states).toEqual(['connecting', 'ready', 'waiting', 'connecting', 'ready'])
  }
  finally { connection.close(); connection.close(); await remote.close() }
  expect(connection.snapshot().state).toBe('stopped')
  expect(states.at(-1)).toBe('stopped')
})

test('a timed out command needs a deliberate restart before it can be reconciled', async () => {
  const remote = await autopilot({ answer: (_, connection) => connection > 0 })
  const connection = createDriverConnection('px4', { transport: 'tcp', kind: 'sitl', port: remote.port })
  try {
    expect(() => connection.restart()).toThrow('Only a ready connection')
    await until(() => connection.current() !== null)
    await expect(connection.current()!.protocol.sendCommand(400, [0])).rejects.toHaveProperty('code', 'timeout')
    expect(() => connection.reconcile('command:400')).toThrow('No uncertain transaction')
    expect(() => connection.current()!.protocol.reconcile('command:400')).toThrow('Only an outcome from an earlier session')
    connection.restart()
    expect(connection.current()).toBeNull()
    await until(() => connection.current() !== null)
    expect(connection.snapshot()).toMatchObject({ session: 2, failures: 0, uncertain: ['command:400'] })
    connection.reconcile('command:400')
    await connection.current()!.protocol.sendCommand(400, [0])
    expect(remote.commands[1]).toEqual([512, 400])
  }
  finally { connection.close(); await remote.close() }
})

test('reconnection backs off and stops after eight failures', async () => {
  expect([1, 2, 3, 4, 5, 6, 7, 8].map(reconnectDelayMs)).toEqual([250, 500, 1000, 2000, 4000, 8000, 8000, null])
  expect(() => reconnectDelayMs(0)).toThrow(RangeError)
  const remote = await autopilot()
  await remote.close() // Nothing listens here now.
  const retries: number[] = []
  const connection = createDriverConnection('ardupilot', { transport: 'tcp', kind: 'sitl', port: remote.port, onChange: ({ state }) => { if (state === 'connecting') retries.push(performance.now()) } })
  try {
    await until(() => retries.length === 3)
    expect(retries[1]! - retries[0]!).toBeGreaterThanOrEqual(249)
    expect(retries[2]! - retries[1]!).toBeGreaterThanOrEqual(499)
    await until(() => connection.snapshot().state === 'waiting' && connection.snapshot().failures === 3)
    expect(connection.snapshot().session).toBe(0)
    expect(connection.snapshot().lastError).toContain('ECONNREFUSED')
    connection.close()
    expect(connection.snapshot().state).toBe('stopped')
    const total = retries.length
    await Bun.sleep(250)
    expect(retries).toHaveLength(total)
  }
  finally { connection.close() }
})

test('a silent peer and a flapping peer both count as failures', async () => {
  const silent = await autopilot({ silent: () => true })
  const connection = createDriverConnection('px4', { transport: 'tcp', kind: 'sitl', port: silent.port })
  try {
    await until(() => connection.snapshot().state === 'waiting', reconnectLimits.heartbeatMs + 1500)
    expect(connection.snapshot()).toMatchObject({ failures: 1, uncertain: [] })
    expect(silent.commands[0]).toEqual([])
  }
  finally { connection.close(); await silent.close() }
  const flapping = await autopilot()
  const second = createDriverConnection('px4', { transport: 'tcp', kind: 'sitl', port: flapping.port })
  try {
    for (const expected of [1, 2]) {
      await until(() => second.current() !== null)
      flapping.sockets.at(-1)!.destroy()
      // A short successful connection does not reset the backoff.
      await until(() => second.snapshot().state === 'waiting')
      expect(second.snapshot().failures).toBe(expected)
    }
  }
  finally { second.close(); await flapping.close() }
})

test('a different autopilot after a loss stops the connection', async () => {
  const remote = await autopilot({ uid: connection => 100 + connection })
  const connection = createDriverConnection('px4', { transport: 'tcp', kind: 'sitl', port: remote.port })
  try {
    await until(() => connection.current() !== null)
    remote.sockets[0]!.destroy()
    await until(() => connection.snapshot().state === 'stopped')
    expect(connection.snapshot().lastError).toContain('different autopilot')
    expect(connection.current()).toBeNull()
  }
  finally { connection.close(); await remote.close() }
})

test('a receive-only connection comes back without sending anything', async () => {
  const remote = await autopilot()
  const connection = createDriverConnection('px4', { transport: 'tcp', kind: 'telemetry-only', port: remote.port })
  try {
    await until(() => connection.current() !== null)
    remote.sockets[0]!.destroy()
    await until(() => connection.snapshot().session === 2 && connection.current() !== null)
    await expect(connection.current()!.protocol.sendCommand(400, [1])).rejects.toHaveProperty('code', 'read-only')
    await Bun.sleep(50)
    expect(remote.bytes).toEqual([0, 0])
  }
  finally { connection.close(); await remote.close() }
})

test('signed reconnection needs a store and still refuses packets from the earlier session', async () => {
  const key = Uint8Array.from({ length: 32 }, (_, i) => 200 - i)
  const ticks = () => BigInt(Math.floor((Date.now() - Date.UTC(2015, 0, 1)) * 100))
  expect(() => createDriverConnection('px4', { transport: 'tcp', kind: 'sitl', port: 5760, signing: { key, linkId: 1, timestamp: ticks } })).toThrow('signing store')
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'drone-reconnect-'))), path = join(directory, 'store')
  createSigningStore(path, key)
  const store = openSigningStore(path), link = store.link(4)
  const remote = await autopilot({ sign: createMavlinkSigning({ key, linkId: 9, timestamp: ticks }).sign, silent: connection => connection === 1, answer: () => true })
  const connection = createDriverConnection('px4', { transport: 'tcp', kind: 'sitl', port: remote.port, signing: link })
  try {
    await until(() => connection.current() !== null)
    remote.sockets[0]!.destroy()
    await until(() => remote.sockets.length === 2)
    // Recorded packets are correctly signed, but must not revive the connection.
    for (const packet of remote.frames[0]!) remote.sockets[1]!.write(packet)
    await until(() => connection.snapshot().failures === 2)
    expect(connection.snapshot().lastError).toContain('heartbeat')
    await until(() => connection.current() !== null)
    expect(connection.snapshot().session).toBe(3)
    await connection.current()!.protocol.setMessageRate(32, 5)
  }
  finally { connection.close(); link.close(); store.close(); await remote.close(); rmSync(directory, { recursive: true, force: true }) }
})

test('a UDP connection rebinds its fixed port after heartbeat loss and an immediate restart', async () => {
  const probe = createSocket('udp4')
  await new Promise<void>(resolve => probe.bind(0, '127.0.0.1', resolve))
  const listenPort = probe.address().port
  await new Promise<void>(resolve => probe.close(() => resolve()))
  const peer = createSocket('udp4')
  await new Promise<void>(resolve => peer.bind(0, '127.0.0.1', resolve))
  let sequence = 0, alive = true, discoveries = 0
  const send = (id: number, payload: Uint8Array) => peer.send(encodeFrameV2(id, payload, sequence++ % 256, 1, 1), listenPort, '127.0.0.1')
  const timer = setInterval(() => { if (alive) send(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)) }, 100)
  peer.on('message', bytes => {
    for (const frame of decodeDatagram(bytes)) {
      if (frame.id !== 76) continue
      discoveries++
      send(77, Uint8Array.of(0, 2, 0, 0, 0, 0, 0, 0, 245, 191))
      peer.send(Uint8Array.fromHex(vectors.packets.version), listenPort, '127.0.0.1')
    }
  })
  const connection = createDriverConnection('px4', { kind: 'sitl', listenPort, sitlPort: peer.address().port })
  try {
    await until(() => connection.current() !== null)
    connection.restart()
    await until(() => connection.current() !== null)
    expect(connection.snapshot()).toMatchObject({ session: 2, failures: 0 })
    alive = false
    await until(() => connection.snapshot().state === 'waiting')
    expect(connection.snapshot().lastError).toContain('heartbeat expired')
    alive = true
    await until(() => connection.current() !== null)
    expect(connection.current()!.localPort).toBe(listenPort)
    expect(connection.snapshot().session).toBe(3)
    expect(discoveries).toBe(3)
  }
  finally { connection.close(); clearInterval(timer); peer.close() }
})

test('a vehicle that restarts before its heartbeat expires ends the UDP session', async () => {
  const peer = createSocket('udp4')
  await new Promise<void>(resolve => peer.bind(0, '127.0.0.1', resolve))
  const adapter = await createPx4Driver({ kind: 'sitl', listenPort: 0, sitlPort: peer.address().port })
  let sequence = 0
  const send = (id: number, payload: Uint8Array) => peer.send(encodeFrameV2(id, payload, sequence++ % 256, 1, 1), adapter.localPort, '127.0.0.1')
  const position = (bootMs: number) => { const p = new Uint8Array(28); new DataView(p.buffer).setUint32(0, bootMs, true); send(32, p) }
  const frames = () => adapter.telemetryWindow().localPosition.frames
  try {
    send(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3))
    await until(() => adapter.read()?.armed === false && Number.isFinite(adapter.protocol.snapshot().lastHeartbeatAtMs))
    // A reordered packet and the 49-day wrap of the counter are not restarts.
    position(0xFFFF_FF00)
    await until(() => frames() === 1)
    // The reordered packet is stale, so it must not count as a fresh position either.
    position(0xFFFF_FE00); position(20)
    await until(() => frames() >= 2)
    expect(frames()).toBe(2)
    position(90_000)
    await until(() => frames() === 3)
    expect(adapter.protocol.faulted).toBe(false)
    position(800)
    await until(() => adapter.protocol.faulted)
    expect(adapter.protocol.snapshot().fault).toBe('Vehicle restarted during this session')
    expect(adapter.read()).toBeUndefined()
  }
  finally { adapter.close(); peer.close() }
})
