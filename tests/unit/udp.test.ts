import { createMavlinkSigning } from '../../resources/functions/drone/drivers/signing'
import { createSocket } from 'node:dgram'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { reapPidGroup, waitForExit } from '../helpers/spawn-isolated'
import { describe, expect, test } from 'bun:test'
import fixtures from '../fixtures/mavlink.json'
import { decodeDatagram, encodeFrame, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import type { UdpOptions } from '../../resources/functions/drone/udp'
import { createUdpAdapter } from '../../resources/functions/drone/udp'

async function bindPeer() {
  const socket = createSocket('udp4')
  await new Promise<void>(resolve => socket.bind(0, '127.0.0.1', resolve))
  return socket
}
async function waitUntil(condition: () => boolean) {
  const deadline = performance.now() + 1500
  while (!condition()) {
    if (performance.now() > deadline) throw new Error('UDP test timed out')
    await Bun.sleep(10)
  }
}
function dataFrames() {
  const battery = new Uint8Array(31)
  new DataView(battery.buffer).setInt8(30, 90)
  const position = new Uint8Array(28)
  const view = new DataView(position.buffer)
  view.setFloat32(4, -20, true)
  view.setFloat32(12, -12, true)
  return [Buffer.from(fixtures.v2Heartbeat, 'hex'), encodeFrame(1, battery, 1, 1, 1), encodeFrame(32, position, 2, 1, 1)]
}

test('native receiver accepts a PX4 heartbeat with loopback telemetry and never sends a MAVLink reply', async () => {
  const peer = await bindPeer()
  const child = spawn('./buddy', ['telemetry:receive', 'px4', '--port', '0'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const exited = waitForExit(child)
  const lines = createInterface({ input: child.stdout })
  const output = lines[Symbol.asyncIterator]()
  let stderr = ''
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  let replies = 0
  peer.on('message', () => replies++)
  const guard = setTimeout(() => reapPidGroup(child.pid, 'SIGKILL'), 20000)
  try {
    let ready: RegExpMatchArray | null = null
    while (!ready) {
      const line = await output.next()
      if (line.done) throw new Error(`Receiver did not bind. ${stderr}`)
      ready = line.value.match(/^Receive-only px4 telemetry on 127\.0\.0\.1:(\d+)$/)
    }
    const port = Number(ready[1])
    const [wrong, battery, position] = dataFrames() as [Uint8Array, Uint8Array, Uint8Array]
    const send = async (...packets: Uint8Array[]) => {
      await new Promise<void>((resolve, reject) => peer.send(Buffer.concat(packets), port, '127.0.0.1', error => error ? reject(error) : resolve()))
    }
    const read = async () => {
      const line = await output.next()
      if (line.done) throw new Error(`Receiver ended before a telemetry sample. ${stderr}`)
      return JSON.parse(line.value)
    }
    await send(wrong, battery, position)
    expect(await read()).toMatchObject({ receivedAtMs: null, positionHealthy: false, batteryPercent: -1 })

    const heartbeat = new Uint8Array([0, 0, 0, 0, 2, 12, 0, 4, 3])
    await send(encodeFrame(0, heartbeat, 0, 1, 1), battery, position)
    const sample = await read()
    expect(sample).toMatchObject({ position: { north: -20, east: 0, down: -12 }, batteryPercent: 90, positionHealthy: false, armed: false })
    expect(typeof sample.receivedAtMs).toBe('number')
    const warning = new Uint8Array(51)
    warning[0] = 4
    warning.set(new TextEncoder().encode('Low battery'), 1)
    await send(encodeFrameV2(0, heartbeat, 1, 1, 1), encodeFrameV2(253, warning, 2, 1, 1))
    let heard = await read()
    if (heard.kind === undefined) heard = await read()
    expect(heard).toMatchObject({ kind: 'vehicle-message-v1', severity: 'warning', text: 'Low battery', complete: true, count: 1 })
    expect(replies).toBe(0)
    child.kill('SIGTERM')
    expect(await exited).toEqual([0, null])
    expect(stderr).toBe('')
  }
  finally {
    clearTimeout(guard)
    lines.close()
    reapPidGroup(child.pid, 'SIGKILL')
    await exited
    peer.close()
  }
}, 25000)

describe('real loopback UDP boundary', () => {
  test('physical telemetry mode never transmits, even if asked to move', async () => {
    const peer = await bindPeer()
    let adapter: Awaited<ReturnType<typeof createUdpAdapter>> | undefined
    try {
      const options: UdpOptions = { kind: 'telemetry-only', listenPort: 0 }
      adapter = await createUdpAdapter(options)
      const port = adapter.localPort
      options.kind = 'sitl' // Mutating caller config must not promote a physical receiver.
      let replies = 0
      peer.on('message', () => replies++)
      for (const packet of dataFrames()) peer.send(packet, port, '127.0.0.1')
      await waitUntil(() => adapter!.read()?.batteryPercent === 90)
      expect(adapter.read()?.position.down).toBe(-12)
      expect(adapter.read()?.positionHealthy).toBe(false)
      expect(adapter.kind).toBe('telemetry-only')
      adapter.send({ kind: 'velocity', velocity: { north: 1, east: 0, down: 0 }, reason: 'test' })
      adapter.send({ kind: 'hold', reason: 'test' })
      await Bun.sleep(50)
      expect(replies).toBe(0)
    }
    finally { adapter?.close(); peer.close() }
  })
  test('SITL learns its return port, emits setpoints and stops on release', async () => {
    const peer = await bindPeer()
    let adapter: Awaited<ReturnType<typeof createUdpAdapter>> | undefined
    try {
      adapter = await createUdpAdapter({ kind: 'sitl', listenPort: 0 })
      const port = adapter.localPort
      const packets: Uint8Array[] = []
      peer.on('message', packet => packets.push(packet))
      for (const packet of dataFrames()) peer.send(packet, port, '127.0.0.1')
      await waitUntil(() => Number.isFinite(adapter!.read()?.receivedAtMs))
      expect(adapter.read()?.armed).toBe(true)
      expect(adapter.read()?.mode).toBe('guided')
      adapter.send({ kind: 'velocity', velocity: { north: 1, east: 0, down: 0 }, reason: 'test' })
      await waitUntil(() => packets.length === 1)
      expect(decodeDatagram(packets[0]!)[0]?.id).toBe(84)
      adapter.send({ kind: 'release', reason: 'test' })
      await Bun.sleep(50)
      expect(packets.length).toBe(1)
    }
    finally { adapter?.close(); peer.close() }
  })
  test('partial streams and wrong systems cannot refresh all telemetry', async () => {
    const peer = await bindPeer()
    let adapter: Awaited<ReturnType<typeof createUdpAdapter>> | undefined
    try {
      adapter = await createUdpAdapter({ kind: 'sitl', listenPort: 0 })
      const port = adapter.localPort
      peer.send(Buffer.from(fixtures.v1Heartbeat, 'hex'), port, '127.0.0.1')
      await Bun.sleep(20)
      expect(adapter.read()?.receivedAtMs).toBe(-Infinity)
      const battery = new Uint8Array(31)
      battery[30] = 80
      peer.send(encodeFrame(1, battery, 0, 2, 1), port, '127.0.0.1')
      await Bun.sleep(20)
      expect(adapter.read()?.batteryPercent).toBe(-1)
    }
    finally { adapter?.close(); peer.close() }
  })
  test('one fresh field does not hide stale fields and a second peer is ignored', async () => {
    const peer = await bindPeer()
    let other: ReturnType<typeof createSocket> | undefined
    let adapter: Awaited<ReturnType<typeof createUdpAdapter>> | undefined
    try {
      other = await bindPeer()
      let now = 100
      adapter = await createUdpAdapter({ kind: 'sitl', listenPort: 0, now: () => now })
      const port = adapter.localPort
      for (const packet of dataFrames()) peer.send(packet, port, '127.0.0.1')
      await waitUntil(() => adapter!.read()?.receivedAtMs === 100)
      now = 2000
      peer.send(Buffer.from(fixtures.v2Heartbeat, 'hex'), port, '127.0.0.1')
      const changed = new Uint8Array(31)
      changed[30] = 20
      other.send(encodeFrame(1, changed, 0, 1, 1), port, '127.0.0.1')
      await Bun.sleep(30)
      expect(adapter.read()?.receivedAtMs).toBe(100)
      expect(adapter.read()?.batteryPercent).toBe(90)
    }
    finally { adapter?.close(); peer.close(); other?.close() }
  })
})

test('a late complete UDP burst cannot refresh the last snapshot after heartbeat expiry', async () => {
  const peer = await bindPeer()
  let now = 100
  let adapter: Awaited<ReturnType<typeof createUdpAdapter>> | undefined
  try {
    adapter = await createUdpAdapter({ kind: 'sitl', listenPort: 0, now: () => now })
    const burst = Buffer.concat(dataFrames())
    peer.send(burst, adapter.localPort, '127.0.0.1')
    await waitUntil(() => adapter!.read()?.receivedAtMs === 100)
    expect(adapter.telemetryWindow()).toMatchObject({ heartbeat: { frames: 1 }, localPosition: { frames: 1 }, systemStatus: { frames: 1 } })
    adapter.startTelemetryWindow()
    now += 1501
    peer.send(burst, adapter.localPort, '127.0.0.1')
    await waitUntil(() => !!adapter!.protocol.snapshot().fault)
    const timing = adapter.telemetryWindow()
    for (const stream of [timing.heartbeat, timing.localPosition, timing.systemStatus])
      expect(stream).toEqual({ frames: 0, hz: 0, maxGapMs: 1501 })
    expect(adapter.read()?.receivedAtMs).toBe(100)
    expect(adapter.read()?.positionHealthy).toBe(false)
    await expect(adapter.protocol.discover()).rejects.toHaveProperty('code', 'transport-lost')
  }
  finally { adapter?.close(); peer.close() }
})

test('UDP telemetry stamps the completing read before frame verification', async () => {
  const key = new Uint8Array(32).fill(7), linkId = 1
  const sender = createMavlinkSigning({ key, linkId, timestamp: () => 100n })
  const packet = encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), 1, 1, 1, sender)
  let now = 600
  const options = {
    kind: 'telemetry-only' as const, now: () => now,
    signing: { key, linkId, timestamp: () => { now = 1000; return 100n } },
  }
  const remote = await bindPeer()
  let adapter: Awaited<ReturnType<typeof createUdpAdapter>> | undefined
  try {
    adapter = await createUdpAdapter({ ...options, driver: 'px4', listenPort: 0 })
    remote.send(packet, adapter.localPort, '127.0.0.1')
    await waitUntil(() => adapter!.protocol.snapshot().lastHeartbeatAtMs !== -Infinity)
    expect(now).toBe(1000)
    expect(adapter.protocol.snapshot().lastHeartbeatAtMs).toBe(600)
    now = 2101
    adapter.protocol.tick()
    expect(adapter.protocol.heartbeatExpired).toBe(true)
  }
  finally { adapter?.close(); await remote.close() }
})
