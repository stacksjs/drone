import { afterEach, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { reapPidGroup, runTestSpawnSync, waitForClose } from '../helpers/spawn-isolated'
import { Database } from 'bun:sqlite'
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createPx4Driver } from '../../resources/functions/drone/drivers'
import { createMavlinkSigning } from '../../resources/functions/drone/drivers/signing'
import { createSigningStore, incomingLeaseTicks, openSigningStore, outgoingLeaseTicks, readSigningKey, signingFingerprint } from '../../resources/functions/drone/drivers/signing-store'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'

const heartbeat = Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)
const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256)
const start = Date.UTC(2026, 11, 23)
const ticks = (ms: number) => BigInt((ms - Date.UTC(2015, 0, 1)) * 100)
const roots: string[] = []
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true }) })
function location() {
  const root = mkdtempSync(join(tmpdir(), 'drone-signing-'))
  roots.push(root)
  return join(root, 'keys')
}
/** One controllable host clock. Monotonic time follows it unless a test steps the wall. */
function host(at = start) {
  let wall = at, monotonic = 1000
  return {
    wallMs: () => wall, monotonicMs: () => monotonic,
    advance(ms: number) { wall += ms; monotonic += ms },
    step(ms: number) { wall += ms },
    get now() { return wall },
  }
}
function stamp(packet: Uint8Array) {
  let at = 0n
  for (let i = 0; i < 6; i++) at |= BigInt(packet[packet.length - 12 + i]!) << BigInt(i * 8)
  return at
}
const send = (signing: ReturnType<typeof createMavlinkSigning>, system = 1) => encodeFrameV2(0, heartbeat, 1, system, 1, signing)
const sender = (clock: { now: number }, linkId = 1) => createMavlinkSigning({ key, linkId, timestamp: () => ticks(clock.now) })

test('a clean restart continues both timestamp directions without losing a lease', () => {
  const path = location(), clock = host()
  createSigningStore(path, key, clock)
  const peer = sender(clock)
  let store = openSigningStore(path, clock), signing = createMavlinkSigning(store.link(2))
  const first = send(signing), received = send(peer)
  expect(decodeDatagram(received, signing)).toHaveLength(1)
  store.close()

  store = openSigningStore(path, clock)
  signing = createMavlinkSigning(store.link(2))
  // The wall clock has not moved, so only stored state can order these.
  expect(stamp(send(signing))).toBe(stamp(first) + 1n)
  expect(decodeDatagram(received, signing)).toEqual([])
  expect(decodeDatagram(send(peer), signing)).toHaveLength(1)
  expect(store.status()).toMatchObject({ generation: 1, fingerprint: signingFingerprint(key), outgoingLinks: [2], incomingStreams: ['1:1:1'], retiredKeys: 0, physicalCommands: false })
  store.close()
})

test('SIGKILL leaves stricter floors than any timestamp the lost process used', async () => {
  const path = location()
  createSigningStore(path, key)
  const received = send(createMavlinkSigning({ key, linkId: 1, timestamp: () => ticks(Date.now()) }))
  const child = spawn(
    process.execPath,
    ['--no-install', '--config=bin/bunfig.toml', '--no-env-file', join(import.meta.dir, '../fixtures/drivers/signing-crash.ts'), path, received.toHex()],
    { detached: true, stdio: ['ignore', 'pipe', 'inherit'] },
  )
  const exited = waitForClose(child)
  const lines = createInterface({ input: child.stdout })
  const iterator = lines[Symbol.asyncIterator]()
  const guard = setTimeout(() => reapPidGroup(child.pid, 'SIGKILL'), 15_000)
  let output = ''
  try {
    const first = await iterator.next()
    if (first.done) throw new Error('The signing process ended before reporting')
    output = first.value
    // The live owner holds the store, so a second signer cannot duplicate it.
    expect(() => openSigningStore(path)).toThrow('Another process is using this signing store')
  }
  finally {
    clearTimeout(guard)
    lines.close()
    reapPidGroup(child.pid, 'SIGKILL')
    await exited
  }
  expect(child.signalCode).toBe('SIGKILL')
  const { last, admitted } = JSON.parse(output)
  expect(admitted).toBe(1)

  const store = openSigningStore(path)
  try {
    const signing = createMavlinkSigning(store.link(2))
    expect(decodeDatagram(received, signing)).toEqual([])
    const next = stamp(send(signing))
    expect(next).toBeGreaterThan(stamp(Uint8Array.fromHex(last)))
    // Still far inside the one-minute window a peer applies.
    expect(next - ticks(Date.now())).toBeLessThanOrEqual(BigInt(outgoingLeaseTicks))
  }
  finally { store.close() }
}, 20000)

test('an interrupted session refuses unrecorded peer packets until its short lease has passed', () => {
  const path = location(), clock = host()
  createSigningStore(path, key, clock)
  const peer = sender(clock), copy = location()
  const live = openSigningStore(path, clock), signing = createMavlinkSigning(live.link(2))
  expect(decodeDatagram(send(peer), signing)).toHaveLength(1)
  clock.advance(500)
  const unrecorded = send(peer)
  expect(decodeDatagram(unrecorded, signing)).toHaveLength(1)
  // The database as an interruption at this moment would leave it.
  createSigningStore(copy, key, clock)
  copyFileSync(join(path, 'signing.sqlite'), join(copy, 'signing.sqlite'))
  live.close()

  const restarted = openSigningStore(copy, clock), next = createMavlinkSigning(restarted.link(2))
  expect(decodeDatagram(unrecorded, next)).toEqual([])
  clock.advance(incomingLeaseTicks / 100)
  expect(decodeDatagram(send(peer), next)).toHaveLength(1)
  restarted.close()
})

test('a replay on another local link is refused without ending either session', () => {
  const path = location(), clock = host()
  createSigningStore(path, key, clock)
  const store = openSigningStore(path, clock), one = createMavlinkSigning(store.link(2)), two = createMavlinkSigning(store.link(3))
  const packet = send(sender(clock))
  expect(decodeDatagram(packet, one)).toHaveLength(1)
  expect(decodeDatagram(packet, two)).toEqual([])
  clock.advance(1)
  expect(decodeDatagram(send(sender(clock)), two)).toHaveLength(1)
  expect(decodeDatagram(send(sender(clock, 9)), one)).toHaveLength(1)
  expect(() => store.link(2)).toThrow('already open')
  expect(() => store.rotate()).toThrow('Close every signed session')
  store.close()
})

test('senders stay bounded across restarts and the seventeenth is refused', () => {
  const path = location(), clock = host()
  createSigningStore(path, key, clock)
  let store = openSigningStore(path, clock), signing = createMavlinkSigning(store.link(2))
  for (let system = 1; system <= 16; system++) expect(decodeDatagram(send(sender(clock), system), signing)).toHaveLength(1)
  store.close()
  store = openSigningStore(path, clock)
  signing = createMavlinkSigning(store.link(2))
  clock.advance(1)
  expect(decodeDatagram(send(sender(clock), 17), signing)).toEqual([])
  expect(decodeDatagram(send(sender(clock), 16), signing)).toHaveLength(1)
  store.close()
})

/** The smallest frame the signer accepts: an empty MAVLink 2 payload with the signed flag set. */
function unsigned() { const packet = new Uint8Array(12); packet[0] = 0xFD; packet[2] = 1; return packet }

test('a clock behind the last use cannot sign, and a step during a session ends it', () => {
  const path = location(), clock = host()
  createSigningStore(path, key, clock)
  let store = openSigningStore(path, clock)
  clock.advance(60_000)
  createMavlinkSigning(store.link(2)).sign(unsigned())
  store.close()
  // A Pi without a battery-backed clock can start in the past.
  clock.step(-1)
  store = openSigningStore(path, clock)
  expect(() => store.link(2)).toThrow('behind 2026-12-23T00:01:00.000Z')
  clock.step(1)
  const signing = createMavlinkSigning(store.link(2))
  clock.step(61_000)
  const packet = unsigned()
  expect(() => signing.sign(packet)).toThrow('stepped')
  store.close()
  // The refused step was never stored as the latest use.
  clock.step(-61_000)
  store = openSigningStore(path, clock)
  expect(createMavlinkSigning(store.link(2)).sign(packet)).toHaveLength(25)
  store.close()
})

test('rotation erases the old key and timestamps, and a retired key cannot return', () => {
  const path = location(), clock = host(), file = join(path, 'signing.sqlite')
  createSigningStore(path, key, clock)
  const captured = send(sender(clock))
  const store = openSigningStore(path, clock)
  expect(decodeDatagram(captured, createMavlinkSigning(store.link(2)))).toHaveLength(1)
  store.close()
  expect(readFileSync(file).includes(key)).toBe(true)

  const rotated = openSigningStore(path, clock)
  expect(() => rotated.rotate(key)).toThrow('different key')
  rotated.rotate()
  expect(rotated.status()).toMatchObject({ generation: 2, outgoingLinks: [], incomingStreams: [], retiredKeys: 1 })
  expect(decodeDatagram(captured, createMavlinkSigning(rotated.link(2)))).toEqual([])
  rotated.close()
  // Secure deletion also removes it from freed pages.
  expect(readFileSync(file).includes(key)).toBe(false)

  const reused = openSigningStore(path, clock)
  // Its erased history would otherwise make every captured packet fresh again.
  expect(() => reused.rotate(key)).toThrow('retired signing key')
  expect(reused.status().generation).toBe(2)
  reused.retire()
  expect(reused.status()).toMatchObject({ generation: 2, fingerprint: null, createdAt: null, retiredKeys: 2 })
  expect(() => reused.link(2)).toThrow('No active signing key')
  expect(() => reused.retire()).toThrow('No active signing key')
  reused.rotate()
  expect(reused.status().generation).toBe(3)
  reused.close()
})

test('a storage failure stops signing and verification instead of continuing in memory', () => {
  const clock = host()
  let writable = false
  const recorded: bigint[] = []
  const options = {
    key, linkId: 2, timestamp: () => ticks(clock.now),
    state: {
      outgoingFloor: -1n, incomingStreams: 0, latestIncoming: -1n, lastIncoming: () => undefined,
      reserveOutgoing(at: bigint) { if (!writable) throw new Error('disk full'); recorded.push(at) },
      admitIncoming() { throw new Error('disk full') },
    },
  }
  const signing = createMavlinkSigning(options), verifying = createMavlinkSigning(options)
  const packet = send(sender(clock))
  expect(() => send(signing)).toThrow('could not be recorded')
  expect(decodeDatagram(packet, verifying)).toEqual([])
  writable = true
  // Recovered storage cannot revive a session whose history has a gap.
  expect(() => send(signing)).toThrow()
  expect(() => send(verifying)).toThrow()
  expect(recorded).toEqual([])
})

test('published, placeholder, shared and malformed keys are refused, and stores stay private', () => {
  const path = location(), file = `${path}.key`
  expect(() => createSigningStore(path, Uint8Array.from({ length: 32 }, (_, i) => i))).toThrow('published')
  expect(() => createSigningStore(path, new Uint8Array(32))).toThrow('placeholder')
  expect(() => createSigningStore(path, new Uint8Array(31))).toThrow('32 bytes')
  expect(existsSync(path)).toBe(false)
  writeFileSync(file, `${key.toHex()}\n`, { mode: 0o600 })
  expect(readSigningKey(file)).toEqual(key)
  chmodSync(file, 0o640)
  expect(() => readSigningKey(file)).toThrow('private to its owner')
  chmodSync(file, 0o600)
  writeFileSync(file, key)
  expect(readSigningKey(file)).toEqual(key)
  writeFileSync(file, key.toHex().slice(2))
  expect(() => readSigningKey(file)).toThrow('64 hexadecimal')

  createSigningStore(path, key)
  expect(() => createSigningStore(path, key)).toThrow()
  const database = join(path, 'signing.sqlite')
  expect([statSync(path).mode & 0o777, statSync(database).mode & 0o777]).toEqual([0o700, 0o600])
  chmodSync(database, 0o644)
  expect(() => openSigningStore(path)).toThrow('private to its owner')
  chmodSync(database, 0o600)
  const db = new Database(database)
  db.exec('CREATE TABLE extra (value INTEGER)')
  db.close()
  expect(() => openSigningStore(path)).toThrow('Unrecognized or damaged')
})

test('a stored key signs a live PX4 driver session and survives its reconnection', async () => {
  const path = location()
  createSigningStore(path, key)
  const peer = await Bun.udpSocket({ hostname: '127.0.0.1', port: 0 })
  const signing = createMavlinkSigning({ key, linkId: 1, timestamp: () => ticks(Date.now()) })
  const captured: Uint8Array[] = []
  try {
    for (let session = 0; session < 2; session++) {
      const store = openSigningStore(path)
      const driver = await createPx4Driver({ kind: 'telemetry-only', listenPort: 0, sitlPort: peer.port, signing: store.link(2) })
      try {
        // A recorded first session replayed into the second refreshes nothing.
        for (const packet of captured) peer.send(packet, driver.localPort, '127.0.0.1')
        await Bun.sleep(50)
        expect(driver.protocol.snapshot().lastHeartbeatAtMs).toBe(-Infinity)
        const packet = send(signing)
        captured.push(packet)
        peer.send(packet, driver.localPort, '127.0.0.1')
        const deadline = performance.now() + 1000
        while (!Number.isFinite(driver.protocol.snapshot().lastHeartbeatAtMs)) {
          if (performance.now() > deadline) throw new Error('No signed heartbeat was admitted')
          await Bun.sleep(5)
        }
      }
      finally { driver.close(); store.close() }
    }
  }
  finally { peer.close() }
})

test('the signing command manages a private store without printing the key', () => {
  const path = location(), exported = `${path}.export`
  const run = (...args: string[]) => {
    const child = runTestSpawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'drivers:signing', ...args], { cwd: join(import.meta.dir, '../..'), encoding: 'utf8', timeout: 30000 })
    return { code: child.status, text: (child.stdout ?? '') + (child.stderr ?? '') }
  }
  const created = run('create', path)
  expect(created.code).toBe(0)
  expect(run('export', path, '--output', exported).code).toBe(0)
  expect(statSync(exported).mode & 0o777).toBe(0o600)
  const secret = readFileSync(exported, 'utf8').trim()
  expect(created.text).toContain(signingFingerprint(Uint8Array.fromHex(secret)))
  expect(created.text).not.toContain(secret)
  const rotated = run('rotate', path)
  expect(rotated.code).toBe(0)
  expect(rotated.text).toContain('"generation": 2')
  const refused = run('rotate', path, '--key', exported)
  expect(refused.code).toBe(1)
  expect(refused.text).toContain('retired signing key')
  expect(refused.text).not.toContain(secret)
  expect(run('export', path).code).toBe(1)
  expect(run('erase', path).code).toBe(1)
}, 60000)

test('48-bit signing timestamp exhaustion latches fault and rejects subsequent verification', () => {
  const signer = createMavlinkSigning({ key, linkId: 2, timestamp: () => 0xFFFFFFFFFFFFn })
  const first = signer.sign(unsigned())
  expect(first).toHaveLength(25)
  expect(signer.fault).toBeNull()
  expect(() => signer.sign(unsigned())).toThrow('Signing timestamp exhausted')
  expect(signer.fault).toBe('Signing timestamp exhausted')
  expect(signer.verify(first)).toBe(false)
})
