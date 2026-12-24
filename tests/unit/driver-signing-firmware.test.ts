import { afterEach, expect, test } from 'bun:test'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createArduPilotDriver, createDriverConnection, createPx4Driver } from '../../resources/functions/drone/drivers'
import { createMavlinkSigning, signingLeadTicks } from '../../resources/functions/drone/drivers/signing'
import { createSigningStore, openSigningStore } from '../../resources/functions/drone/drivers/signing-store'
import { decodeDatagram, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import { createFirmwareSigning, createSigningFirmware } from '../fixtures/drivers/firmware-signing'

const key = Uint8Array.from({ length: 32 }, (_, i) => (i * 37 + 11) % 256), other = Uint8Array.from({ length: 32 }, (_, i) => (i * 41 + 5) % 256)
const now = () => BigInt(Date.now() - Date.UTC(2015, 0, 1)) * 100n, minute = 6_000_000n
const beat = (signing: { sign(packet: Uint8Array): Uint8Array }, system = 1) => encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3), 1, system, 1, { sign: signing.sign, verify: () => true })
const heard = (packet: Uint8Array, firmware: ReturnType<typeof createFirmwareSigning>) => decodeDatagram(packet, firmware).length === 1
const cleanups: (() => unknown)[] = []
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup() })
function signingStore(secret = key) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'drone-firmware-signing-'))), path = join(root, 'keys')
  createSigningStore(path, secret)
  const store = openSigningStore(path)
  cleanups.push(() => rmSync(root, { recursive: true, force: true }), () => store.close())
  return store
}
async function until(check: () => boolean, budgetMs = 8000) {
  const deadline = performance.now() + budgetMs
  while (!check()) { if (performance.now() > deadline) throw new Error('Signing observation timed out'); await Bun.sleep(5) }
}

test('a vehicle that restarts minutes ahead is followed instead of refused', () => {
  const local = 1_000_000_000n, driver = createMavlinkSigning({ key, linkId: 3, timestamp: () => local })
  // Four ArduPilot starts without a clock.
  const vehicle = createFirmwareSigning({ key, timestamp: local + 4n * minute })
  // Before it hears the vehicle, the driver is too old for it.
  expect(heard(beat(driver, 245), vehicle)).toBe(false)
  expect(vehicle.refused).toEqual(['old'])
  expect(decodeDatagram(beat(vehicle), driver)).toHaveLength(1)
  expect(driver.latest()).toBe(local + 4n * minute)
  expect(heard(beat(driver, 245), vehicle)).toBe(true)
  expect(vehicle.timestamp).toBe(local + 4n * minute + 1n)
})

test('a peer more than a day ahead cannot move the recorded floors', () => {
  const local = 10_000_000_000n, driver = createMavlinkSigning({ key, linkId: 3, timestamp: () => local })
  expect(decodeDatagram(beat(createFirmwareSigning({ key, timestamp: local + signingLeadTicks + 1n })), driver)).toEqual([])
  expect(driver.latest()).toBe(local)
  expect(decodeDatagram(beat(createFirmwareSigning({ key, timestamp: local + signingLeadTicks })), driver)).toHaveLength(1)
})

test('a forged packet never moves the time that later packets use', () => {
  const local = 1_000_000_000n, driver = createMavlinkSigning({ key, linkId: 3, timestamp: () => local })
  expect(decodeDatagram(beat(createFirmwareSigning({ key: other, timestamp: local + minute })), driver)).toEqual([])
  expect(driver.latest()).toBe(local)
})

test('a followed time survives a restart of this process', () => {
  const store = signingStore(), start = now(), link = store.link(3), driver = createMavlinkSigning(link)
  const vehicle = createFirmwareSigning({ key, timestamp: start + 3n * minute })
  expect(decodeDatagram(beat(vehicle), driver)).toHaveLength(1)
  expect(heard(beat(driver, 245), vehicle)).toBe(true)
  link.close()
  const again = createMavlinkSigning(store.link(3))
  expect(again.latest()).toBeGreaterThan(start + 3n * minute)
  expect(heard(beat(again, 245), vehicle)).toBe(true)
})

for (const driver of ['ardupilot', 'px4'] as const) {
  test(`a restarted ${driver} vehicle answers the same signed connection again`, async () => {
    // PX4 keeps the time its key was set, here an hour ago.
    const vehicle = await createSigningFirmware(driver, { key, timestamp: driver === 'px4' ? now() - 60n * minute : now() + minute })
    cleanups.push(() => vehicle.close())
    const link = signingStore().link(4)
    const connection = createDriverConnection(driver, { transport: 'tcp', kind: 'sitl', port: vehicle.port, signing: link })
    cleanups.push(() => connection.close())
    for (let session = 1; session <= 3; session++) {
      await until(() => connection.snapshot().session === session && connection.current() !== null)
      await connection.current()!.protocol.setMessageRate(32, 5)
      if (session < 3) vehicle.restart()
    }
  }, 20_000)

  test(`${driver} takes a first key and then a replacement only while the driver confirms it`, async () => {
    const vehicle = await createSigningFirmware(driver)
    cleanups.push(() => vehicle.close())
    const create = driver === 'px4' ? createPx4Driver : createArduPilotDriver
    const open = async (signing?: ReturnType<ReturnType<typeof openSigningStore>['link']>) => {
      const adapter = await create({ transport: 'tcp', kind: 'sitl', port: vehicle.port, signing })
      cleanups.push(() => adapter.close())
      await until(() => Number.isFinite(adapter.protocol.snapshot().lastHeartbeatAtMs))
      await adapter.protocol.discover()
      return adapter
    }
    const first = signingStore().link(4), second = signingStore(other).link(4)
    const plain = await open()
    await plain.protocol.provisionSigning(first)
    expect(vehicle.signed).toBe(true)
    // The unsigned session cannot read the vehicle any more.
    expect(plain.protocol.snapshot().fault).toBe('Autopilot heartbeat expired')
    plain.close()
    const signed = await open(first)
    await signed.protocol.setMessageRate(32, 5)
    const before = vehicle.timestamp
    await signed.protocol.provisionSigning(second)
    expect(vehicle.timestamp).toBeGreaterThan(before)
    signed.close()
    await (await open(second)).protocol.setMessageRate(32, 5)
  }, 20_000)
}

test('a vehicle that ignores the key is reported, and an armed or physical one is never sent a key', async () => {
  const setups: number[] = []
  let armed = false
  const peer = await Bun.udpSocket({ hostname: '127.0.0.1', port: 0, socket: { data(socket, bytes, port) {
    for (const frame of decodeDatagram(bytes)) {
      if (frame.id === 256) setups.push(frame.id)
      if (frame.id === 76) {
        const version = new Uint8Array(78); new DataView(version.buffer).setBigUint64(0, 8196n, true)
        socket.send(encodeFrameV2(77, Uint8Array.of(0, 2, 0, 0, 0, 0, 0, 0, 245, 191), 1, 1, 1), port, '127.0.0.1')
        socket.send(encodeFrameV2(148, version, 2, 1, 1), port, '127.0.0.1')
      }
    }
  } } })
  cleanups.push(() => peer.close())
  const adapter = await createPx4Driver({ kind: 'sitl', listenPort: 0, sitlPort: peer.port })
  const observer = await createPx4Driver({ kind: 'telemetry-only', listenPort: 0, sitlPort: peer.port })
  cleanups.push(() => adapter.close(), () => observer.close())
  const timer = setInterval(() => {
    const packet = encodeFrameV2(0, Uint8Array.of(0, 0, 0, 0, 2, 12, armed ? 128 : 0, 4, 3), 1, 1, 1)
    for (const { localPort } of [adapter, observer]) peer.send(packet, localPort, '127.0.0.1')
  }, 100)
  cleanups.push(() => clearInterval(timer))
  await until(() => [adapter, observer].every(item => Number.isFinite(item.protocol.snapshot().lastHeartbeatAtMs)))
  await adapter.protocol.discover()
  const link = signingStore().link(4)
  await expect(adapter.protocol.provisionSigning(link)).rejects.toThrow('did not start using the new signing key')
  expect(setups).toEqual([256])
  await expect(observer.protocol.provisionSigning(link)).rejects.toHaveProperty('code', 'read-only')
  armed = true
  await until(() => adapter.read()?.armed === true)
  await expect(adapter.protocol.provisionSigning(link)).rejects.toHaveProperty('code', 'unavailable')
  expect(setups).toEqual([256])
}, 15_000)
