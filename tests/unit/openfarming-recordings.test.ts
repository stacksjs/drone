import type { Telemetry } from '../../resources/functions/drone/types'
import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { createSocket } from 'node:dgram'
import { collectStream, reapPidGroup, waitForClose } from '../helpers/spawn-isolated'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { encodeFrame } from '../../resources/functions/drone/mavlink'
import { LocalReadError, createOpenFarmingClient, createSetupCode, droneKey } from '../../resources/functions/drone/openfarming/client'
import { recordFlight } from '../../resources/functions/drone/openfarming/record'
import { readRecording, recordedFlights, recordingLimits, startFlightRecording } from '../../resources/functions/drone/openfarming/recorder'
import { sendRecordings } from '../../resources/functions/drone/openfarming/send'

const origin = { latitudeDeg: 50, longitudeDeg: 10, ellipsoidHeightM: 0 }
const jpeg = (size = 40) => Uint8Array.from([0xFF, 0xD8, 0xFF, 0xDB, ...new Array<number>(size).fill(7), 0xFF, 0xD9])
const sample = (atMs: number, north = 0, height = 30, more: Partial<Telemetry> = {}): Telemetry => ({
  position: { north, east: 0, down: -height }, velocity: { north: 0, east: 0, down: 0 }, batteryPercent: 90,
  // What a receive-only link says about every position of a real vehicle.
  positionHealthy: false, mode: 'mission', armed: true, receivedAtMs: atMs, ...more,
})
let root: string
beforeEach(() => { root = mkdtempSync(join(tmpdir(), 'drone-recordings-')) })
afterEach(() => { rmSync(root, { recursive: true, force: true }) })

/** `seconds` of flying north at 1 m/s with a camera at two pictures a second. */
function fly(missionId: number, seconds: number, wallClock = () => new Date('2026-06-01T06:00:00.000Z')) {
  const recorder = startFlightRecording({ root, missionId, origin, nowMs: () => 1000, wallClock })
  for (let i = 0; i <= seconds * 2; i++) {
    recorder.telemetry(sample(1000 + i * 500, i / 2))
    recorder.picture(jpeg(), 1000 + i * 500)
  }
  return recorder
}

describe('flight recorder', () => {
  test('keeps one position a second and a picture every five, with where it was taken', () => {
    expect(fly(7, 20).finish()).toEqual({ points: 21, pictures: 5 })
    const flight = readRecording(join(root, 'flight-7'))
    expect(flight).toMatchObject({ missionId: 7, startedAt: '2026-06-01T06:00:00.000Z', ended: true })
    expect(flight.points[0]).toEqual([0, 50, 10, 30, null, 90])
    expect((flight.points[20]![1] - 50) * 111_229).toBeCloseTo(20, 0)
    expect(flight.pictures.map(picture => picture.offsetSeconds)).toEqual([0, 5, 10, 15, 20])
    expect(flight.pictures[2]!.latitude).toBe(flight.points[10]![1])
  })

  test('takes no picture on the ground, without a position, or that is not a JPEG of the right size', () => {
    const recorder = startFlightRecording({ root, missionId: 1, origin, nowMs: () => 0 })
    expect(recorder.picture(jpeg(), 100)).toBe(false)
    recorder.telemetry(sample(1000, 0, 0.4))
    expect(recorder.picture(jpeg(), 1000)).toBe(false)
    recorder.telemetry(sample(3000))
    expect(recorder.picture(jpeg(), 5500)).toBe(false)
    expect(recorder.picture(jpeg(recordingLimits.pictureBytes), 3000)).toBe(false)
    expect(recorder.picture(new TextEncoder().encode('<svg/>'), 3000)).toBe(false)
    recorder.telemetry(sample(2000))
    recorder.telemetry(sample(-Infinity))
    recorder.telemetry(sample(5000, Number.NaN))
    expect(recorder.picture(jpeg(), 3000)).toBe(true)
    expect(recorder.finish()).toEqual({ points: 2, pictures: 1 })
  })

  test('a long flight stays within what is accepted and covers all of itself', () => {
    const recorder = fly(3, 6000)
    expect(recorder.finish().pictures).toBeLessThan(recordingLimits.pictures)
    const { points, pictures } = readRecording(recorder.directory)
    expect([points.length, points[0]![0], points.at(-1)![0]]).toEqual([recordingLimits.points, 0, 6000])
    expect(pictures[0]!.offsetSeconds).toBe(0)
    expect(pictures.at(-1)!.offsetSeconds).toBeGreaterThan(5900)
    expect(readdirSync(recorder.directory).filter(name => name.endsWith('.jpg'))).toHaveLength(pictures.length)
  })

  test('reads a recording that a power cut left half written', () => {
    const { directory } = fly(4, 10)
    writeFileSync(join(directory, 'track.jsonl'), '[11,50,', { flag: 'a' })
    writeFileSync(join(directory, 'picture-000011000.jpg'), jpeg())
    writeFileSync(join(directory, 'picture-000012000.json'), '{"offs')
    const flight = readRecording(directory)
    expect([flight.ended, flight.points.length, flight.pictures.length]).toEqual([false, 11, 3])
  })

  test('is private, never overwrites a flight, and drops the oldest when many wait', () => {
    const { directory } = fly(1, 2)
    expect(statSync(directory).mode & 0o777).toBe(0o700)
    expect(statSync(join(directory, 'track.jsonl')).mode & 0o777).toBe(0o600)
    expect(() => fly(1, 2)).toThrow('already has a recording')
    for (let id = 2; id <= 22; id++) fly(id, 2)
    expect(recordedFlights(root)).toHaveLength(20)
    expect(existsSync(directory)).toBe(false)
  })
})

describe('recording a flight', () => {
  test('starts when the vehicle is armed, ends when it is disarmed, and closes the camera', async () => {
    let atMs = 0, closed = 0
    const result = await recordFlight({
      root, missionId: 5, origin, nowMs: () => atMs, signal: new AbortController().signal,
      read: () => sample(atMs, atMs / 1000, 30, { armed: atMs >= 3000 && atMs < 15_000 }),
      camera: ({ onFrame }) => {
        const image = `data:image/jpeg;base64,${Buffer.from(jpeg()).toString('base64')}`
        frame = () => onFrame({ sequence: 1, capturedAtMs: atMs, receivedAtMs: atMs, detections: [] }, image)
        return { close() { closed++ } }
      },
      wait: async (ms) => { atMs += ms; frame?.() },
    })
    expect(result).toMatchObject({ points: 12, camera: 'recorded', pictures: 3 })
    expect(closed).toBe(1)
  })
  let frame: (() => void) | undefined

  test('keeps the track when the camera fails, and ends when the link falls silent', async () => {
    let atMs = 0
    const result = await recordFlight({
      root, missionId: 6, origin, nowMs: () => atMs, signal: new AbortController().signal,
      read: () => atMs < 5000 ? sample(atMs) : sample(4750),
      camera: () => { throw new Error('no camera') },
      wait: async (ms) => { atMs += ms },
    })
    expect(result).toMatchObject({ points: 5, pictures: 0, camera: 'failed' })
    expect(atMs).toBeLessThan(70_000)
  })

  test('refuses a flight number that is taken before anyone takes off', async () => {
    fly(5, 2).finish()
    let reads = 0
    await expect(recordFlight({ root, missionId: 5, origin, signal: new AbortController().signal, read: () => { reads++; return undefined } })).rejects.toThrow('already has a recording')
    expect(reads).toBe(0)
  })
})

describe('sending recordings', () => {
  /** A server that keeps what it gets and fails the way `fail` says. */
  function server(fail: (path: string, count: number) => number | null = () => null) {
    const got: Array<{ path: string, body: any }> = []
    let count = 0
    const listener = Bun.serve({
      port: 0,
      hostname: '127.0.0.1',
      async fetch(request) {
        const path = new URL(request.url).pathname
        const status = request.headers.get('authorization') === `Bearer ${key}` ? fail(path, ++count) : 401
        if (status !== null) return Response.json({ message: `no ${status}` }, { status, headers: status === 429 ? { 'retry-after': '3' } : status === 302 ? { location: '/elsewhere' } : {} })
        got.push({ path, body: await request.json() })
        return Response.json({ ok: true, status: 'connected' }, { status: 201 })
      },
    })
    return { got, client: createOpenFarmingClient({ url: `http://127.0.0.1:${listener.port}`, key }), stop: () => listener.stop(true) }
  }
  const key = 'k'.repeat(48)

  test('sends the track, then every picture in order, and deletes what arrived', async () => {
    fly(7, 10).finish()
    const { got, client, stop } = server()
    try {
      expect(await sendRecordings(root, client)).toEqual({ sent: [7], waiting: [], dropped: [], pictures: 3, stopped: null })
      expect(got.map(row => row.path)).toEqual(['/api/drones/flights/7/track', ...new Array<string>(3).fill('/api/drones/flights/7/frames')])
      expect(got[0]!.body).toMatchObject({ started_at: '2026-06-01T06:00:00.000Z' })
      expect(got[0]!.body.points).toHaveLength(11)
      expect(got.slice(1).map(row => [row.body.sequence, row.body.offset_seconds])).toEqual([[1, 0], [2, 5], [3, 10]])
      expect(Buffer.from(got[1]!.body.jpeg_base64, 'base64')).toEqual(Buffer.from(jpeg()))
      expect(recordedFlights(root)).toEqual([])
    }
    finally { stop() }
  })

  test('continues where a lost connection stopped it, with the same numbers', async () => {
    fly(7, 10).finish()
    fly(8, 5).finish()
    let down = true
    const { got, client, stop } = server((_, count) => down && count > 2 ? 503 : null)
    try {
      expect(await sendRecordings(root, client)).toMatchObject({ sent: [], waiting: [7, 8], pictures: 1, stopped: 'Open Farming answered 503' })
      down = false
      expect(await sendRecordings(root, client)).toMatchObject({ sent: [7, 8], waiting: [], stopped: null })
      expect(got.filter(row => row.path.includes('/7/frames')).map(row => row.body.sequence)).toEqual([1, 2, 3])
    }
    finally { stop() }
    expect(await sendRecordings(root, client)).toMatchObject({ sent: [], stopped: null })
    fly(9, 5).finish()
    expect(await sendRecordings(root, client)).toMatchObject({ waiting: [9], stopped: 'No connection to Open Farming' })
  })

  test('waits when asked to, and tells a refused picture from a refused drone', async () => {
    fly(7, 10).finish()
    const waits: number[] = []
    const busy = server((_, count) => count === 1 ? 429 : count === 3 ? 422 : count === 4 ? 409 : null)
    try { expect(await sendRecordings(root, busy.client, { wait: async ms => waits.push(ms) })).toMatchObject({ sent: [7], pictures: 2 }) }
    finally { busy.stop() }
    expect(waits).toEqual([3000])
    fly(8, 5).finish()
    const stranger = server(() => 401)
    try { expect(await sendRecordings(root, stranger.client)).toMatchObject({ waiting: [8], stopped: 'no 401' }) }
    finally { stranger.stop() }
    const elsewhere = server(() => 302)
    try { expect((await sendRecordings(root, elsewhere.client)).stopped).toBe('No connection to Open Farming') }
    finally { elsewhere.stop() }
  })

  test('leaves a flight that is still being recorded, and gives up one the server never knew', async () => {
    const { directory } = fly(7, 10, () => new Date())
    const unknown = server(() => 404)
    try {
      expect(await sendRecordings(root, unknown.client)).toMatchObject({ waiting: [7], dropped: [] })
      const earlier = new Date(Date.now() - 300_000)
      for (const path of [join(directory, 'track.jsonl'), directory]) utimesSync(path, earlier, earlier)
      expect(await sendRecordings(root, unknown.client)).toMatchObject({ waiting: [7], dropped: [] })
      expect(await sendRecordings(root, unknown.client, { now: () => Date.now() + 8 * 86_400_000 })).toMatchObject({ waiting: [], dropped: [7] })
    }
    finally { unknown.stop() }
    expect(existsSync(directory)).toBe(false)
  })

  test('keeps a track whose metadata was lost, and a picture it cannot read just now', async () => {
    const { directory } = fly(7, 10)
    writeFileSync(join(directory, 'flight.json'), '')
    mkdirSync(join(root, 'flight-8'))
    writeFileSync(join(root, 'flight-8', 'flight.json'), '')
    const { got, client, stop } = server()
    try {
      expect(await sendRecordings(root, client, { now: () => Date.now() + 8 * 86_400_000 })).toMatchObject({ sent: [], waiting: [7], dropped: [] })
      expect(readFileSync(join(directory, 'track.jsonl'), 'utf8').split('\n')).toHaveLength(12)
      expect(existsSync(join(root, 'flight-8'))).toBe(false)
      expect(got).toEqual([])
      fly(9, 5).finish()
      const busy = { ...client, sendPicture: async () => { throw new LocalReadError('Cannot read a recorded picture (EMFILE)') } }
      const kept = await sendRecordings(root, busy)
      expect(kept).toMatchObject({ sent: [], dropped: [], stopped: 'Cannot read a recorded picture (EMFILE)' })
      expect(kept.waiting.toSorted()).toEqual([7, 9])
      expect(await sendRecordings(root, client)).toMatchObject({ sent: [9], pictures: 2 })
    }
    finally { stop() }
  })

  test('announces itself with everything the first check-in needs, and never asks for a flight', async () => {
    const { got, client, stop } = server()
    try { expect((await client.checkIn({ setupCode: 'K7M29QXD', serial: 'SN-1', model: 'Pi bench', payload: 'rgb', state: 'maintenance', batteryPercent: 80 })).body?.status).toBe('connected') }
    finally { stop() }
    expect(got).toEqual([{ path: '/api/drones/check-in', body: { setup_code: 'K7M29QXD', serial: 'SN-1', model: 'Pi bench', payload: 'rgb', state: 'maintenance', battery_percent: 80 } }])
  })

  test('makes its own private key once, and speaks only over https', () => {
    const path = join(root, 'key')
    const made = droneKey(path)
    expect(made).toMatch(/^[\w-]{48}$/)
    expect(droneKey(path)).toBe(made)
    expect(droneKey(path, { create: false })).toBe(made)
    // A mistyped path must not become a second drone, and no draft of a key stays behind.
    expect(() => droneKey(join(root, 'kye'), { create: false })).toThrow('No drone key')
    expect(readdirSync(root)).toEqual(['key'])
    expect(() => createOpenFarmingClient({ url: 'https://openfarm.ing/farm', key: made })).toThrow('path')
    expect(statSync(path).mode & 0o777).toBe(0o600)
    expect(() => createOpenFarmingClient({ url: 'http://openfarm.ing', key: made })).toThrow('https')
    expect(() => createOpenFarmingClient({ url: 'https://openfarm.ing', key: 'short' })).toThrow('Invalid drone key')
    expect(createSetupCode()).toMatch(/^[0-9A-HJKMNP-TV-Z]{8}$/)
  })
})

test('the command records a flight from a loopback link without sending the vehicle anything', async () => {
  const peer = createSocket('udp4')
  await new Promise<void>(resolve => peer.bind(0, '127.0.0.1', resolve))
  let replies = 0
  peer.on('message', () => replies++)
  const child = spawn('./buddy', ['openfarming:record', '12', root, '--port', '0', '--origin=50,10', '--no-camera'], { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
  const exited = waitForClose(child)
  const stderrPromise = collectStream(child.stderr)
  let childExited = false
  let timedOut = false
  let stdoutOverflow = false
  void exited.then(() => { childExited = true })
  const guard = setTimeout(() => { timedOut = true; reapPidGroup(child.pid, 'SIGKILL') }, 40_000)
  let stdout = ''
  let stdoutBytes = 0
  const maxStdoutBytes = 1024 * 1024
  let port = 0
  let resolveBound!: (boundPort: number) => void
  const boundPort = new Promise<number>(resolve => { resolveBound = resolve })
  child.stdout.on('data', (chunk: Buffer) => {
    if (stdoutOverflow) return
    stdoutBytes += chunk.byteLength
    if (stdoutBytes > maxStdoutBytes) {
      stdoutOverflow = true
      reapPidGroup(child.pid, 'SIGKILL')
      return
    }
    stdout += chunk.toString('utf8')
    if (port === 0) {
      const match = /Receive-only px4 telemetry on 127\.0\.0\.1:(\d+)/.exec(stdout)
      if (match) {
        port = Number(match[1])
        resolveBound(port)
      }
    }
  })
  let sequence = 0, bootMs = 1000
  const send = (armed: boolean) => {
    const battery = new Uint8Array(31), position = new Uint8Array(28)
    new DataView(battery.buffer).setInt8(30, 80)
    const view = new DataView(position.buffer)
    view.setUint32(0, bootMs += 250, true)
    view.setFloat32(4, bootMs / 1000, true)
    view.setFloat32(12, -25, true)
    const heartbeat = new Uint8Array([0, 0, 0, 0, 2, 12, armed ? 0x80 : 0, 4, 3])
    const frames = [[0, heartbeat], [1, battery], [32, position]] as const
    peer.send(Buffer.concat(frames.map(([id, payload]) => encodeFrame(id, payload, sequence++ % 256, 1, 1))), port, '127.0.0.1')
  }
  try {
    port = await Promise.race([
      boundPort,
      exited.then(async () => { throw new Error(`openfarming:record exited before binding: ${await stderrPromise}`) }),
    ])
    const startDeadline = performance.now() + 20_000
    while (!existsSync(join(root, 'flight-12', 'track.jsonl'))) {
      if (childExited || timedOut || stdoutOverflow) throw new Error(`openfarming:record exited early: ${await stderrPromise}`)
      if (performance.now() >= startDeadline) throw new Error(`Timed out waiting for track.jsonl: ${await stderrPromise}`)
      send(true)
      await Bun.sleep(250)
    }
    for (let i = 0; i < 10; i++) { send(true); await Bun.sleep(250) }
    const stopDeadline = performance.now() + 20_000
    while (!childExited) {
      if (timedOut || stdoutOverflow || performance.now() >= stopDeadline) throw new Error(`Timed out waiting for openfarming:record exit: ${await stderrPromise}`)
      send(false)
      await Bun.sleep(250)
    }
    const [stderrText, exitCode] = await Promise.all([stderrPromise, exited])
    expect(timedOut).toBe(false)
    expect(stdoutOverflow).toBe(false)
    expect(exitCode, stderrText).toBe(0)
    expect(JSON.parse(stdout.trim().split('\n').at(-1)!)).toMatchObject({ camera: 'none', pictures: 0 })
    const flight = readRecording(join(root, 'flight-12'))
    expect(flight.ended).toBe(true)
    expect(flight.points.length).toBeGreaterThanOrEqual(3)
    expect(flight.points[0]).toMatchObject([expect.any(Number), expect.any(Number), 10, 25, null, 80])
    expect(replies).toBe(0)
  }
  finally {
    clearTimeout(guard)
    reapPidGroup(child.pid, 'SIGKILL')
    await exited
    peer.close()
  }
}, 45_000)
