import assert from 'node:assert/strict'
import { createSocket } from 'node:dgram'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import type { AutopilotDriverOptions, DriverConnection } from '../resources/functions/drone/drivers'
import type { DetachedProcess } from './lib/bounded-spawn'
import type { AutopilotDriverId } from '../resources/functions/drone/drivers/profiles'
import type { MavlinkFrame } from '../resources/functions/drone/mavlink'
import type { SigningStore } from '../resources/functions/drone/drivers/signing-store'
import { createArduPilotDriver, createDriverConnection, createPx4Driver } from '../resources/functions/drone/drivers'
import { commandPayload, messageView, readParameterPayload, setParameterPayload } from '../resources/functions/drone/drivers/messages'
import { DriverProtocolError } from '../resources/functions/drone/drivers/protocol'
import { createMavlinkSigning } from '../resources/functions/drone/drivers/signing'
import { createSigningStore, openSigningStore } from '../resources/functions/drone/drivers/signing-store'
import { createMavlinkStreamDecoder, encodeFrameV2 } from '../resources/functions/drone/mavlink'
import { reapProcessGroup } from './reap-process'

export interface RecoveryReference {
  driver: AutopilotDriverId
  /** A private folder for signing stores. It must not be one the simulator writes to. */
  root: string
  options: { transport: 'tcp', port: number } | { transport: 'udp', listenPort: number, sitlPort: number }
  /** Starts the same installation again, with whatever the last process saved. */
  start: () => Pick<DetachedProcess, 'pid' | 'exitCode' | 'exited' | 'kill'>
  /** A float parameter that is safe to change while disarmed. */
  parameter: string
}
type Link = ReturnType<SigningStore['link']>

async function until(check: () => boolean, ms: number, reason: () => string) {
  const deadline = performance.now() + ms
  while (!check()) {
    if (performance.now() >= deadline) throw new Error(reason())
    await Bun.sleep(25)
  }
}

/** A client that sends exactly the bytes it is given, for packets the driver would never produce. */
async function openRaw(options: RecoveryReference['options'], link: Link) {
  const signing = createMavlinkSigning(link), decoder = createMavlinkStreamDecoder(signing), frames: MavlinkFrame[] = []
  const receive = (bytes: Uint8Array) => { frames.push(...decoder.push(bytes)) }
  if (options.transport === 'udp') {
    const socket = createSocket('udp4')
    socket.on('message', receive)
    try {
      await new Promise<void>((resolve, reject) => {
        const onError = (error: Error) => reject(error)
        socket.once('error', onError)
        socket.bind(options.listenPort, '127.0.0.1', () => {
          socket.off('error', onError)
          resolve()
        })
      })
    }
    catch (error) {
      try { socket.close() }
      catch { /* already closed */ }
      throw error
    }
    socket.on('error', () => { /* expected transient socket errors when peer is SIGKILLed */ })
    let closing: Promise<void> | undefined
    return {
      signing,
      frames,
      send: (bytes: Uint8Array) => { socket.send(bytes, options.sitlPort, '127.0.0.1') },
      close: () => (closing ??= new Promise<void>(resolve => {
        try { socket.close(() => resolve()) }
        catch { resolve() }
      })),
    }
  }
  const socket = createConnection({ host: '127.0.0.1', port: options.port })
  // Closing happens once, so a second call has to find the first one's result.
  const closed = new Promise<void>(resolve => { socket.once('close', () => resolve()) })
  socket.on('data', data => receive(typeof data === 'string' ? Buffer.from(data) : data))
  try {
    await new Promise<void>((resolve, reject) => {
      const onError = (error: Error) => { socket.off('connect', onConnect); reject(error) }
      const onConnect = () => { socket.off('error', onError); resolve() }
      socket.once('error', onError)
      socket.once('connect', onConnect)
    })
  }
  catch (error) {
    socket.destroy()
    throw error
  }
  socket.on('error', () => { /* expected ECONNRESET/EPIPE when peer is SIGKILLed */ })
  return { signing, frames, send: (bytes: Uint8Array) => { socket.write(bytes) }, close: () => { socket.destroy(); return closed } }
}

/**
 * Kills and restarts one real firmware process under the reconnecting driver, first without signing
 * and then with it. Everything stays on loopback and disarmed.
 */
export async function checkDriverRecovery({ driver, root, options, start, parameter }: RecoveryReference) {
  const base: AutopilotDriverOptions = { ...options, kind: 'sitl' }, create = driver === 'px4' ? createPx4Driver : createArduPilotDriver
  const encoding = driver === 'px4' ? 'bytewise' : 'c-cast', cleanups: (() => unknown)[] = []
  let sim = start()
  const kill = async () => { reapProcessGroup(sim, 'SIGKILL'); await sim.exited }
  // UDP shows a fast restart only by a boot clock that steps back, so the vehicle needs some uptime first.
  const killAfterUptime = async () => { await Bun.sleep(5000); await kill() }
  const connect = (signing?: Link) => {
    const connection = createDriverConnection(driver, { ...base, signing, onChange: snapshot => console.error('SITL connection', JSON.stringify(snapshot)) })
    cleanups.push(() => connection.close())
    return connection
  }
  // A slow runner can cost a session of its own, so this waits for a later one instead of a number.
  const ready = async (connection: DriverConnection, after = 0) => {
    await until(() => connection.snapshot().session > after && connection.current() !== null, 60_000, () => `No session after ${after}: ${JSON.stringify(connection.snapshot())}`)
    const adapter = connection.current()!
    assert.equal(adapter.read()?.armed, false)
    return adapter
  }
  const open = async (signing?: Link) => {
    const adapter = await create({ ...base, signing } as AutopilotDriverOptions)
    cleanups.push(() => adapter.close())
    try {
      await until(() => Number.isFinite(adapter.protocol.snapshot().lastHeartbeatAtMs), 5000, () => 'No heartbeat')
      await adapter.protocol.discover()
      return adapter
    }
    catch (error) { adapter.close(); throw error }
  }
  const store = (name: string) => {
    createSigningStore(join(root, name))
    const opened = openSigningStore(join(root, name))
    cleanups.push(() => opened.close())
    return opened.link(4)
  }
  /** How far the vehicle's signing time runs ahead of this clock. */
  const leadSeconds = (link: Link) => Number(link.state!.latestIncoming - link.timestamp()) / 100_000
  try {
    const plain = connect(), first = await ready(plain), before = plain.snapshot().session
    const original = await first.protocol.readParameter(parameter)
    assert.equal(original.type, 9)
    // Freeze the process so its answer is lost, then kill it: the outcome is unknown for certain.
    process.kill(sim.pid, 'SIGSTOP')
    const lost = first.protocol.setMessageRate(32, 5).then(() => 'answered', (error: unknown) => error)
    await Bun.sleep(100)
    await kill()
    const failure = await lost
    assert(failure instanceof DriverProtocolError && ['transport-lost', 'timeout'].includes(failure.code), String(failure))
    const stoppedAt = performance.now()
    sim = start()
    const second = await ready(plain, before), restart = { reconnectedAfterMs: Math.round(performance.now() - stoppedAt), ...plain.snapshot() }
    assert.notEqual(second, first)
    assert.deepEqual(restart.uncertain, ['command:511'])
    await assert.rejects(second.protocol.setMessageRate(32, 5), (error: unknown) => error instanceof DriverProtocolError && error.code === 'ambiguous')
    // The restarted vehicle tells us its real state, and only then is the request repeated.
    const interval = await second.protocol.readMessageInterval(32)
    plain.reconcile('command:511')
    await second.protocol.setMessageRate(32, 5)
    assert.equal((await second.protocol.readMessageInterval(32)).intervalUs, 200_000)
    plain.close()

    const link = store('first'), unsigned = await open()
    await unsigned.protocol.provisionSigning(link)
    unsigned.close()
    const provisionedAt = performance.now(), signedAdapter = await open(link)
    await signedAdapter.protocol.writeParameter(parameter, 0.25, 9)
    const provisioned = { leadSeconds: leadSeconds(link) }
    signedAdapter.close()

    const raw = await openRaw(options, link), values = () => raw.frames.filter(frame => frame.id === 22).map(frame => new DataView(frame.payload.buffer, frame.payload.byteOffset).getFloat32(0, true))
    cleanups.push(() => raw.close())
    const forger = createMavlinkSigning({ key: crypto.getRandomValues(new Uint8Array(32)), linkId: 4, timestamp: () => raw.signing.latest() })
    let sequence = 0
    const set = (value: number, signing?: typeof forger) => encodeFrameV2(23, setParameterPayload(parameter, value, 9, encoding, 1, 1), sequence++ % 256, 245, 191, signing)
    const read = async (signing: typeof forger) => {
      raw.frames.length = 0
      raw.send(encodeFrameV2(20, readParameterPayload(parameter, 1, 1), sequence++ % 256, 245, 191, signing))
      const deadline = performance.now() + 1500
      while (!values().length && performance.now() < deadline) await Bun.sleep(25)
      return values().at(-1) ?? null
    }
    /**
     * Ask for the version message and return the vehicle's result, or null if it never answers. A
     * parameter value proves nothing here: PX4 repeats every unsaved one whenever any parameter
     * changes. It acknowledges a command only when it has accepted that command.
     */
    const request = async (signing?: typeof forger) => {
      const answers = () => raw.frames.filter(frame => frame.id === 77 && messageView(frame).getUint16(0, true) === 512)
      raw.frames.length = 0
      raw.send(encodeFrameV2(76, commandPayload(512, [148], 1, 1), sequence++ % 256, 245, 191, signing))
      const deadline = performance.now() + 1500
      while (!answers().length && performance.now() < deadline) await Bun.sleep(25)
      const answer = answers().at(-1)
      return answer ? messageView(answer).getUint8(2) : null
    }
    // The vehicle's time may be ahead, and it refuses a new session until that time is known.
    await until(() => raw.frames.some(frame => frame.id === 0), 5000, () => 'No signed heartbeat')
    const recorded = set(0.5, raw.signing)
    raw.send(recorded)
    assert.equal(await read(raw.signing), 0.5)
    raw.send(set(0.25, raw.signing))
    assert.equal(await read(raw.signing), 0.25)
    raw.send(recorded)
    raw.send(set(3))
    raw.send(set(4, forger))
    await Bun.sleep(1000)
    const refused = { unsignedRequest: await request(), forgedRequest: await request(forger), signedRequest: await request(raw.signing), afterReplayUnsignedAndForged: await read(raw.signing) }
    assert.deepEqual(refused, { unsignedRequest: null, forgedRequest: null, signedRequest: 0, afterReplayUnsignedAndForged: 0.25 })
    await raw.close()

    const signed = connect(link)
    await ready(signed)
    // PX4 comes back with the time its key was set. Wait until that is too old to accept.
    await Bun.sleep(Math.max(0, 65_000 - (performance.now() - provisionedAt)))
    const signedRestarts = []
    for (let round = 0; round < 3; round++) {
      const { session } = signed.snapshot()
      await killAfterUptime()
      const at = performance.now()
      sim = start()
      const adapter = await ready(signed, session)
      await adapter.protocol.setMessageRate(32, 5)
      const reconnectedAfterMs = Math.round(performance.now() - at), kept = (await adapter.protocol.readParameter(parameter)).value
      // Written more than a minute before the process was killed.
      assert.equal(kept, 0.25)
      signedRestarts.push({ reconnectedAfterMs, leadSeconds: leadSeconds(link), parameterKept: kept })
    }

    const replacement = store('second')
    await (await ready(signed)).protocol.provisionSigning(replacement)
    signed.close()
    await assert.rejects(open(link), /No heartbeat|heartbeat deadline|fresh matching heartbeat/i, 'The replaced key still works')
    const rotated = connect(replacement)
    await (await ready(rotated)).protocol.setMessageRate(32, 5)
    const { session } = rotated.snapshot()
    await killAfterUptime()
    sim = start()
    const last = await ready(rotated, session)
    await last.protocol.writeParameter(parameter, original.value, 9)
    return { restart: { ...restart, interval }, signing: { provisioned, refused, restarts: signedRestarts, rotation: { oldKeyRefused: true, leadSeconds: leadSeconds(replacement) } } }
  }
  finally {
    for (const cleanup of cleanups.reverse()) {
      try { await cleanup() }
      catch {}
    }
    await kill()
  }
}
