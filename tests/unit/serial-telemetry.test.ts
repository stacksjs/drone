import { expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { reapPidGroup, runTestSpawnSync } from '../helpers/spawn-isolated'
import { once } from 'node:events'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import sih from '../fixtures/px4-sih-stream.json'
import { encodeFrame, encodeFrameV2 } from '../../resources/functions/drone/mavlink'
import { createMavlinkSigning } from '../../resources/functions/drone/drivers/signing'
import { createSerialStream } from '../../resources/functions/drone/drivers/serial-stream'

const heartbeat = (autopilot: number, sequence: number, system = 1) =>
  encodeFrame(0, Uint8Array.from([0, 0, 0, 0, 2, autopilot, 0, 4, 3]), sequence, system, 1)
function battery(percent: number, sequence: number) {
  const payload = new Uint8Array(31)
  new DataView(payload.buffer).setInt8(30, percent)
  return encodeFrame(1, payload, sequence, 1, 1)
}
function positionPayload(bootMs: number, north: number) {
  const payload = new Uint8Array(28), view = new DataView(payload.buffer)
  view.setUint32(0, bootMs, true)
  view.setFloat32(4, north, true)
  view.setFloat32(12, -2, true)
  return payload
}
const position = (bootMs: number, north: number, sequence: number) => encodeFrame(32, positionPayload(bootMs, north), sequence, 1, 1)
const genericPx4 = () => encodeFrameV2(0, Uint8Array.from([0, 0, 0, 0, 0, 12, 0, 4, 3]), 1, 1, 1)

test('serial evidence separates noise from silence and a non-quadrotor profile', () => {
  const noise = createSerialStream({ driver: 'px4' })
  noise.push(Uint8Array.of(1, 2, 3))
  noise.close()
  expect(noise.report().input).toMatchObject({ bytes: 3, decodedFrames: 0 })
  const stream = createSerialStream({ driver: 'px4' })
  stream.push(encodeFrame(0, Uint8Array.from([0, 0, 0, 0, 1, 12, 0, 4, 3]), 1, 1, 1))
  stream.close()
  expect(stream.report()).toMatchObject({ input: { otherVehicleHeartbeats: 1, genericVehicleHeartbeats: 0 }, heartbeat: { count: 0 } })
})

test('serial evidence separates undecodable bytes and unmatched heartbeats from accepted telemetry', () => {
  const stream = createSerialStream({ driver: 'px4' })
  const generic = genericPx4()
  const noise = Uint8Array.of(1, 2, 3)
  const unmatched = Buffer.concat([heartbeat(12, 1, 2), heartbeat(3, 2), battery(81, 3), position(120, 2, 4)])
  stream.push(noise)
  stream.push(generic.subarray(0, 7))
  stream.push(generic.subarray(7))
  stream.push(unmatched)
  stream.close()
  const report = stream.report()
  expect(report).toMatchObject({
    input: {
      bytes: noise.length + generic.length + unmatched.length, decodedFrames: 5,
      otherSourceHeartbeats: 1, otherAutopilotHeartbeats: 1, genericVehicleHeartbeats: 1, otherVehicleHeartbeats: 0,
    },
    heartbeat: { count: 0 }, sysStatus: { count: 0 }, localPositionNed: { count: 0 },
  })
  expect(stream.push(heartbeat(12, 5))).toBe(false)
  expect(stream.report()).toEqual(report)
})

test('heartbeat expiry is terminal even before the next poll and duplicates cannot extend it', () => {
  for (const delayed of [false, true]) {
    let now = 0
    const stream = createSerialStream({ driver: 'px4', now: () => now })
    expect(stream.push(heartbeat(12, 1))).toBe(true)
    now = 1500
    expect(stream.push(heartbeat(12, 1))).toBe(true)
    expect(stream.read()).toBeDefined()
    now++
    if (delayed) expect(stream.push(heartbeat(12, 2))).toBe(false)
    expect(stream.read()).toBeUndefined()
    expect(stream.push(heartbeat(12, 3))).toBe(false)
    expect(stream.counters().heartbeats).toBe(1)
    expect(stream.report().reason).toBe('heartbeat-expired')
  }
})

test('serial summary counts only accepted arrivals and freezes gaps and age on profile loss', () => {
  let now = 500
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  expect(() => stream.report()).toThrow()
  const send = (...frames: Uint8Array[]) => stream.push(Buffer.concat(frames))
  send(heartbeat(12, 0, 2), position(15, 80, 1), battery(15, 2))
  now += 100
  send(heartbeat(12, 3), battery(-1, 4), position(20, 4, 5))
  now += 200
  send(position(20, 80, 6), heartbeat(12, 3), battery(80, 4), position(30, 8, 7))
  now += 300
  send(position(29, 88, 8), position(40, 9, 9), heartbeat(12, 10))
  now += 250
  expect(send(heartbeat(3, 11))).toBe(false)
  now += 3000
  stream.close()
  const report = stream.report()
  expect(report).toMatchObject({
    durationMs: 850, reason: 'profile-changed', physicalCommands: false, positionHealthy: false,
    input: { otherSourceHeartbeats: 1, otherAutopilotHeartbeats: 1 },
    heartbeat: { count: 2, meanHz: 2, maxGapMs: 500, finalAgeMs: 250 },
    sysStatus: { count: 1, meanHz: null, maxGapMs: null, finalAgeMs: 750 },
    localPositionNed: { count: 3, firstMs: 100, lastMs: 600, meanHz: 4, maxGapMs: 300, finalAgeMs: 250 },
    positionTiming: { sourceAgeUpperBoundMs: null, maxLagGrowthMs: 480, maxCatchUpMs: 0, maxBatchSpanMs: 0 },
  })
  expect(JSON.stringify(report)).not.toMatch(/batteryPercent|north|east|velocity|device|bootMs/)
})

test('known battery timing excludes missing values and skips never refresh accepted messages', () => {
  let now = 0
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  const send = (...frames: Uint8Array[]) => stream.push(Buffer.concat(frames))
  send(heartbeat(12, 1), battery(80, 2), position(0xfffffff0, 1, 3))
  now = 100
  send(battery(-1, 4), position(20, 2, 5), heartbeat(12, 1))
  now = 200
  send(battery(77, 4), battery(-2, 6), battery(101, 7), position(20, 3, 8), position(19, 4, 9))
  send(position(0x80000014, 5, 10), position(21, NaN, 11))
  now = 400
  send(battery(75, 12), position(21, 6, 13))
  now = 500
  send(battery(-1, 14))
  stream.close()
  const report = stream.report()
  expect(report).toMatchObject({
    sysStatus: { count: 4, meanHz: 6, finalAgeMs: 0 }, unknownBatteryCount: 2,
    knownBattery: { count: 2, meanHz: 2.5, maxGapMs: 400, finalAgeMs: 100 },
    localPositionNed: { count: 3, finalAgeMs: 100 },
    skipped: {
      sameHeartbeatSequence: 1, sameBatterySequence: 1, invalidBattery: 2,
      repeatedBootTime: 1, regressedOrAmbiguousBootTime: 2, nonFinitePositionOrVelocity: 1,
    },
  })
  report.skipped.invalidBattery = 0
  expect(stream.report().skipped.invalidBattery).toBe(2)
})

test('position timing needs a pair and measures renewed lag from the lowest preceding offset', () => {
  let clock = 0
  for (const pair of [false, true]) {
    const stream = createSerialStream({ driver: 'px4', now: () => clock })
    stream.push(Buffer.concat([heartbeat(12, 1), position(100, 1, 2)]))
    if (pair) {
      stream.push(Buffer.concat([position(200, 1, 3), position(250, 1, 4), position(300, 1, 5)]))
      clock += 130
      stream.push(position(310, 1, 6))
    }
    stream.close()
    expect(stream.report().positionTiming).toEqual({
      sourceAgeUpperBoundMs: null, maxLagGrowthMs: pair ? 120 : null,
      maxCatchUpMs: pair ? 200 : null, maxBatchSpanMs: pair ? 100 : null,
    })
  }
})

test('position timing follows accepted boot advances across wrap, split frames and separate reads at one tick', () => {
  let clock = 500
  const stream = createSerialStream({ driver: 'px4', now: () => clock })
  const frame = position(4, 1, 3)
  stream.push(Buffer.concat([heartbeat(12, 1), position(0xfffffff0, 1, 2), frame.subarray(0, 7)]))
  clock += 80.5
  stream.push(Buffer.concat([frame.subarray(7), position(4, 1, 4), position(3, 1, 5), position(3000, NaN, 6), position(14, 1, 7)]))
  stream.push(position(64, 1, 8))
  clock += 110
  stream.push(position(74, 1, 9))
  stream.close('transport-ended')
  clock += 10000
  expect(stream.push(position(75, 1, 10))).toBe(false)
  expect(stream.report().positionTiming).toEqual({
    sourceAgeUpperBoundMs: null, maxLagGrowthMs: 100.5, maxCatchUpMs: 60, maxBatchSpanMs: 10,
  })
})

test('serial cadence separates queued messages from distinct completing reads even at equal times', () => {
  let now = 0
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  const split = heartbeat(12, 2)
  stream.push(Buffer.concat([heartbeat(12, 1), split.subarray(0, 6)]))
  stream.push(Buffer.concat([split.subarray(6), heartbeat(12, 3), heartbeat(12, 3), heartbeat(12, 4, 2)]))
  now = 500
  stream.push(Buffer.concat([battery(42, 4), battery(-1, 5), battery(33, 5), position(45, 2, 6), position(45, 3, 7)]))
  now = 1000
  stream.push(Buffer.concat([heartbeat(12, 5), battery(-1, 8), position(55, 4, 9), position(65, 5, 10)]))
  stream.close()
  expect(stream.report()).toMatchObject({
    heartbeat: { count: 4, reads: 3, maxPerRead: 2, meanHz: 3, meanReadHz: 2 },
    sysStatus: { count: 3, reads: 2, maxPerRead: 2, meanHz: 4, meanReadHz: 2 },
    knownBattery: { count: 1, reads: 1, maxPerRead: 1, meanReadHz: null },
    localPositionNed: { count: 3, reads: 2, maxPerRead: 2, meanHz: 4, meanReadHz: 2 },
    skipped: { sameHeartbeatSequence: 1, sameBatterySequence: 1, repeatedBootTime: 1 },
    physicalCommands: false, positionHealthy: false,
  })
})

test('an empty serial observation and batched frames have no measurable frequency', () => {
  let clock = 0
  const stream = createSerialStream({ driver: 'px4', now: () => clock++ })
  stream.push(Buffer.concat([heartbeat(12, 1), heartbeat(12, 2)]))
  stream.close()
  expect(stream.report().heartbeat).toMatchObject({ count: 2, reads: 1, maxPerRead: 2, meanReadHz: null, meanHz: null, maxGapMs: 0 })
  expect(stream.report().localPositionNed).toEqual({ count: 0, reads: 0, maxPerRead: 0, meanReadHz: null, firstMs: null, lastMs: null, meanHz: null, maxGapMs: null, finalAgeMs: null })
  expect(stream.report().positionTiming).toEqual({
    sourceAgeUpperBoundMs: null, maxLagGrowthMs: null, maxCatchUpMs: null, maxBatchSpanMs: null,
  })
})

test.skipIf(process.platform !== 'linux')('the native receiver consumes Linux tty bytes with no outbound traffic and ends on detach', async () => {
  const root = await mkdtemp(join(tmpdir(), 'drone-serial-test-'))
  let peer: ReturnType<typeof spawn> | undefined
  let peerExit: Promise<unknown[]> | undefined
  let peerLines: ReturnType<typeof createInterface> | undefined
  let deadline: ReturnType<typeof setTimeout> | undefined
  try {
    const helper = join(root, 'pty')
    const compiled = runTestSpawnSync('cc', ['-std=c17', '-Wall', '-Wextra', '-Werror', '-o', helper, 'tests/fixtures/serial-telemetry-peer.c', '-lutil'], { encoding: 'utf8', timeout: 30_000 })
    expect(compiled.stderr).toBe('')
    expect(compiled.status).toBe(0)
    peer = spawn(helper, { detached: true, stdio: ['pipe', 'pipe', 'inherit'] })
    peerExit = once(peer, 'close')
    peerLines = createInterface({ input: peer.stdout! })
    const peerOutput = peerLines[Symbol.asyncIterator]()
    deadline = setTimeout(() => reapPidGroup(peer?.pid, 'SIGKILL'), 30000)
    async function peerCommand(text: string) {
      peer!.stdin!.write(`${text}\n`)
      return (await peerOutput.next()).value
    }
    async function send(...chunks: Uint8Array[]) {
      expect(await peerCommand(`send ${Buffer.concat(chunks).toString('hex')}`)).toBe('sent')
    }
    const path = (await peerOutput.next()).value as string
    async function withReceiver(baud: number, run: (receiver: { sample: () => Promise<Record<string, unknown>>, stop: () => void, exit: () => Promise<{ code: unknown, signal: unknown, error: string }> }) => Promise<void>, summary = false) {
      const stdinArgs = ['telemetry:receive', 'px4', '--serial', path, '--baud', String(baud)]
      if (summary) stdinArgs.push('--summary')
      const command = process.env.DRONE_SERIAL_TEST_CLI
      const child = spawn(command ?? './buddy', stdinArgs, { detached: true, stdio: ['ignore', 'pipe', 'pipe'] })
      const exited = once(child, 'close')
      const lines = createInterface({ input: child.stdout })
      const output = lines[Symbol.asyncIterator]()
      let stderr = ''
      child.stderr.on('data', data => { stderr += String(data) })
      const guard = setTimeout(() => reapPidGroup(child.pid, 'SIGKILL'), 18000)
      const exit = async () => { const [code, signal] = await exited; return { code, signal, error: stderr } }
      try {
        let ready = false
        while (!ready) {
          const line = await output.next()
          if (line.done) throw new Error(`Receiver stopped before opening the tty. ${stderr}`)
          ready = summary ? line.value === JSON.stringify({ kind: 'serial-open-v1', driver: 'px4' }) : line.value === `Receive-only px4 telemetry on ${path}`
        }
        expect(await peerCommand('rate')).toBe(String(baud))
        await run({
          stop() { reapPidGroup(child.pid, 'SIGTERM') },
          exit,
          async sample() {
            const line = await output.next()
            if (line.done) throw new Error(`Receiver ended before reporting a sample. ${stderr}`)
            return JSON.parse(line.value)
          },
        })
      }
      finally {
        clearTimeout(guard)
        lines.close()
        reapPidGroup(child.pid, 'SIGKILL')
        await exited
      }
    }
    expect(path).toMatch(/^\/dev\/pts\/\d+$/)
    await withReceiver(115200, async ({ sample, stop, exit }) => {
      await send(heartbeat(3, 1), heartbeat(12, 2, 2), battery(10, 3), position(20, 100, 4))
      expect(await sample()).toMatchObject({ batteryPercent: -1, receivedAtMs: null, positionHealthy: false })
      const matched = heartbeat(12, 5)
      await send(matched.subarray(0, 7))
      await Bun.sleep(80)
      await send(matched.subarray(7), battery(86, 6), position(0xfffffff0, 12, 7))
      const initial = await sample()
      expect(initial).toMatchObject({ batteryPercent: 86, position: { north: 12, east: 0, down: -2 }, positionHealthy: false })
      await send(heartbeat(12, 8), position(16, 18, 8))
      const wrapped = await sample()
      expect(wrapped).toMatchObject({ position: { north: 18, east: 0, down: -2 }, positionHealthy: false })
      const signing = createMavlinkSigning({ key: new Uint8Array(32).fill(7), linkId: 1, timestamp: () => 10n })
      const signed = encodeFrameV2(32, positionPayload(22, 42), 9, 1, 1, signing)
      await send(heartbeat(12, 13), signed, position(16, 99, 10), position(12, 98, 11), position(20, NaN, 12), battery(2, 6))
      expect(await sample()).toMatchObject({ receivedAtMs: wrapped.receivedAtMs, position: { north: 18, east: 0, down: -2 }, batteryPercent: 86 })
      expect(await peerCommand('quiet')).toBe('quiet')
      stop()
      expect(await exit()).toEqual({ code: 0, signal: null, error: '' })
    })
    expect(await peerCommand('restored')).toBe('restored')
    await withReceiver(57600, async ({ sample, exit }) => {
      await send(heartbeat(12, 1), battery(67, 2), position(20, 3, 3))
      expect(await sample()).toMatchObject({ batteryPercent: 67, positionHealthy: false })
      await send(heartbeat(12, 1))
      expect(await exit()).toMatchObject({ code: 1, signal: null, error: expect.stringContaining('Telemetry receiver unavailable') })
    })
    expect(await peerCommand('restored')).toBe('restored')
    await withReceiver(230400, async ({ stop, sample, exit }) => {
      await send(genericPx4(), heartbeat(12, 1), battery(65, 2), position(100, 17, 3))
      await Bun.sleep(250)
      await send(heartbeat(12, 4), battery(64, 5), Buffer.from(sih.imu, 'hex'), Buffer.from(sih.position, 'hex'))
      await Bun.sleep(250)
      expect(await peerCommand('quiet')).toBe('quiet')
      stop()
      const report = await sample()
      expect(report).toMatchObject({
        kind: 'serial-receipt-v1', reason: 'stopped', settingsRestored: true, baud: 230400,
        input: { decodedFrames: 7, genericVehicleHeartbeats: 1 },
        positionTiming: { sourceAgeUpperBoundMs: null, maxCatchUpMs: expect.any(Number), maxLagGrowthMs: expect.any(Number), maxBatchSpanMs: 0 },
        jointFreshness: { windowMs: 1000, firstFreshMs: expect.any(Number), freshMs: expect.any(Number) },
        heartbeat: { count: 2, reads: 2, maxPerRead: 1, meanHz: expect.any(Number), meanReadHz: expect.any(Number) },
        sysStatus: { count: 2, reads: 2 }, localPositionNed: { count: 2, reads: 2 },
      })
      expect(JSON.stringify(report)).not.toContain(path)
      expect(await exit()).toEqual({ code: 0, signal: null, error: '' })
    }, true)
    expect(await peerCommand('restored')).toBe('restored')
    await withReceiver(115200, async ({ stop, sample, exit }) => {
      await send(genericPx4(), battery(-1, 2))
      await Bun.sleep(250)
      expect(await peerCommand('quiet')).toBe('quiet')
      stop()
      expect(await sample()).toMatchObject({
        input: { decodedFrames: 2, genericVehicleHeartbeats: 1 },
        heartbeat: { count: 0 }, sysStatus: { count: 0 }, settingsRestored: true,
      })
      expect(await exit()).toMatchObject({ code: 2, signal: null })
    }, true)
    await withReceiver(115200, async ({ stop, sample, exit }) => {
      stop()
      const report = await sample()
      expect(report).toMatchObject({
        reason: 'stopped', settingsRestored: true, heartbeat: { count: 0 }, input: { bytes: 0, decodedFrames: 0 },
        missingMs: { startup: { all: report.durationMs }, afterFirstFresh: { all: 0 } },
      })
      expect(await exit()).toMatchObject({ code: 2, signal: null })
    }, true)
    await withReceiver(115200, async ({ sample, exit }) => {
      const partial = heartbeat(12, 8)
      await send(partial.subarray(0, -1))
      await Bun.sleep(1500)
      await send(partial.subarray(-1), heartbeat(12, 9))
      const report = await sample()
      expect(report).toMatchObject({
        reason: 'frame-too-old', settingsRestored: true, positionHealthy: false, physicalCommands: false,
        heartbeat: { count: 0 }, jointFreshness: { firstFreshMs: null, freshMs: 0 },
      })
      expect(report.maxFrameSpanMs).toBeGreaterThan(1000)
      expect(await exit()).toMatchObject({ code: 1, signal: null })
      expect(await peerCommand('quiet')).toBe('quiet')
    }, true)
    expect(await peerCommand('restored')).toBe('restored')
    await withReceiver(460800, async ({ sample, exit }) => {
      await send(heartbeat(12, 1), battery(-1, 2), position(10, 3, 3))
      await Bun.sleep(500)
      await send(heartbeat(12, 1), battery(-1, 4), position(20, 4, 5))
      expect(await peerCommand('quiet')).toBe('quiet')
      expect(await sample()).toMatchObject({
        reason: 'heartbeat-expired', settingsRestored: true, positionHealthy: false, physicalCommands: false,
        heartbeat: { count: 1 }, skipped: { sameHeartbeatSequence: 1 }, localPositionNed: { count: 2 },
        jointFreshness: { firstFreshMs: null, freshMs: 0 },
        missingMs: { startup: { battery: expect.any(Number) }, afterFirstFresh: { battery: 0, all: 0 } },
        sysStatus: { count: 2 }, knownBattery: { count: 0, meanHz: null }, unknownBatteryCount: 2,
      })
      expect(await exit()).toMatchObject({ code: 1, signal: null })
    }, true)
    expect(await peerCommand('restored')).toBe('restored')
    await withReceiver(921600, async ({ sample, exit }) => {
      await send(heartbeat(12, 1), battery(80, 2), position(100, 5, 3))
      await Bun.sleep(250)
      expect(await peerCommand('quiet')).toBe('quiet')
      expect(await peerCommand('detach')).toBe('detached')
      expect(await sample()).toMatchObject({
        reason: 'transport-ended', settingsRestored: false, physicalCommands: false, positionHealthy: false,
        heartbeat: { count: 1 }, knownBattery: { count: 1 }, localPositionNed: { count: 1 },
      })
      expect(await exit()).toMatchObject({ code: 1, signal: null, error: expect.stringContaining('Telemetry receiver unavailable') })
    }, true)
  }
  finally {
    if (deadline) clearTimeout(deadline)
    peerLines?.close()
    reapPidGroup(peer?.pid, 'SIGKILL')
    if (peerExit) await peerExit
    await rm(root, { recursive: true, force: true })
  }
}, 35000)

test('joint receipt coverage measures startup, expiry, recovery, unknown battery and shutdown', () => {
  let now = 7000
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  stream.push(heartbeat(12, 1))
  now += 100
  stream.push(Buffer.concat([battery(80, 2), position(1, 1, 3)]))
  now += 800
  stream.push(Buffer.concat([heartbeat(12, 1), battery(80, 4), position(2, 1, 5)]))
  now += 350
  stream.push(heartbeat(12, 6))
  now += 200
  stream.push(battery(-1, 7))
  now += 300
  stream.push(battery(0, 8))
  now += 500
  stream.close()
  now += 1000
  expect(stream.report().missingMs).toEqual({
    startup: { heartbeat: 0, battery: 0, heartbeatAndBattery: 0, position: 0, heartbeatAndPosition: 0, batteryAndPosition: 100, all: 0 },
    afterFirstFresh: { heartbeat: 250, battery: 300, heartbeatAndBattery: 0, position: 350, heartbeatAndPosition: 0, batteryAndPosition: 0, all: 0 },
  })
  // Fresh from 100 to 1000, 1250 to 1450 and 1750 to position expiry at 1900.
  expect(stream.report().jointFreshness).toEqual({ windowMs: 1000, firstFreshMs: 100, freshMs: 1250, recoveredGaps: 2, longestRecoveredGapMs: 300, terminalGapMs: 350 })
})

test('joint receipt coverage counts only positive intervals and includes a terminal timeout', () => {
  let now = 0
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  stream.push(Buffer.concat([heartbeat(12, 1), position(1, 1, 2), battery(-1, 3)]))
  now = 1000
  stream.push(battery(75, 4))
  now = 1501
  expect(stream.active()).toBe(false)
  expect(stream.report().jointFreshness).toEqual({ windowMs: 1000, firstFreshMs: null, freshMs: 0, recoveredGaps: 0, longestRecoveredGapMs: 0, terminalGapMs: null })
})

test('a batch at the freshness boundary extends coverage without a gap', () => {
  let now = 0
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  for (const sequence of [1, 2, 3]) {
    stream.push(Buffer.concat([heartbeat(12, sequence), battery(50, sequence), position(sequence, 1, sequence)]))
    now += 1000
  }
  stream.close()
  expect(stream.report().jointFreshness).toEqual({
    windowMs: 1000, firstFreshMs: 0, freshMs: 3000, recoveredGaps: 0, longestRecoveredGapMs: 0, terminalGapMs: 0,
  })
})

test('serial summary splits one silent interval at every expiry, with no overlap or mutable counters', () => {
  let now = 8000
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  now += 20
  stream.push(heartbeat(12, 1))
  now += 40
  stream.push(battery(90, 2))
  now += 60
  stream.push(position(1, 1, 3))
  now += 1150
  stream.close()
  const report = stream.report()
  expect(report.missingMs.startup).toEqual({
    heartbeat: 0, battery: 0, heartbeatAndBattery: 0, position: 60,
    heartbeatAndPosition: 0, batteryAndPosition: 40, all: 20,
  })
  expect(report.missingMs.afterFirstFresh).toEqual({
    heartbeat: 40, battery: 0, heartbeatAndBattery: 60, position: 0,
    heartbeatAndPosition: 0, batteryAndPosition: 0, all: 150,
  })
  expect(report.jointFreshness).toMatchObject({ firstFreshMs: 120, freshMs: 900, terminalGapMs: 250 })
  report.missingMs.afterFirstFresh.all = 0
  expect(stream.report().missingMs.afterFirstFresh.all).toBe(150)
})

test('serial startup can last the whole session, including equal expiries and a missing battery', () => {
  let now = 0
  const stream = createSerialStream({ driver: 'ardupilot', now: () => now })
  stream.push(Buffer.concat([heartbeat(3, 1), position(1, 1, 2), battery(-1, 3)]))
  now = 1000
  stream.push(battery(0, 4))
  now = 1501
  expect(stream.active()).toBeFalse()
  const report = stream.report()
  expect(report.missingMs.startup).toMatchObject({ battery: 1000, heartbeatAndPosition: 501 })
  expect(Object.values(report.missingMs.afterFirstFresh).every(ms => ms === 0)).toBeTrue()
  expect(report.jointFreshness.firstFreshMs).toBeNull()
})

test('unknown battery cancels freshness, invalid replacement and repeated position cannot restore it', () => {
  let now = 0
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  stream.push(Buffer.concat([heartbeat(12, 1), position(1, 1, 2), battery(90, 3)]))
  now = 900.25
  stream.push(Buffer.concat([heartbeat(12, 4), battery(-1, 5), battery(101, 6), position(1, 1, 7)]))
  now = 1200
  stream.push(battery(0, 8))
  now = 1300
  stream.push(position(2, 1, 9))
  now = 1400
  stream.close()
  const report = stream.report()
  expect(report.missingMs.afterFirstFresh).toMatchObject({ battery: 99.75, batteryAndPosition: 200, position: 100 })
  expect(report.jointFreshness).toMatchObject({ freshMs: 1000.25, recoveredGaps: 1, longestRecoveredGapMs: 399.75 })
  expect(report.skipped).toMatchObject({ repeatedBootTime: 1, invalidBattery: 1 })
})

test('decoder work cannot renew the receipt time or extend the heartbeat deadline', () => {
  const key = new Uint8Array(32).fill(7), linkId = 1
  const sender = createMavlinkSigning({ key, linkId, timestamp: () => 100n })
  const encode = (id: number, payload: Uint8Array) => encodeFrameV2(id, payload, id, 1, 1, sender)
  const status = new Uint8Array(31)
  status[30] = 83
  const batch = Buffer.concat([
    encode(0, Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)),
    encode(1, status), encode(32, positionPayload(123, 4)),
  ])
  for (const delay of [400, 1501]) {
    let now = 500
    const stream = createSerialStream({
      driver: 'px4', now: () => now,
      signing: { key, linkId, timestamp: () => { now = 600 + delay; return 100n } },
    })
    now = 600
    expect(stream.push(batch)).toBe(delay === 400)
    if (delay === 400) {
      expect(stream.read()).toMatchObject({ receivedAtMs: 600, batteryPercent: 83, positionHealthy: false })
      now = 2100
      expect(stream.active()).toBe(true)
      now++
    }
    expect(stream.read()).toBeUndefined()
    expect(stream.report()).toMatchObject({
      reason: 'heartbeat-expired', physicalCommands: false, durationMs: 1601,
      heartbeat: { count: delay === 400 ? 1 : 0 }, positionTiming: { sourceAgeUpperBoundMs: null },
    })
  }
})

test('a long-held serial fragment cannot establish or renew a session even with a complete fresh packet behind it', () => {
  for (const initial of [false, true]) {
    for (const packet of [heartbeat(12, 2), battery(89, 3), position(600, 1, 4)]) {
      if (!initial && packet[5] !== 0) continue
      let time = 123
      const stream = createSerialStream({ driver: 'px4', now: () => time })
      if (initial) stream.push(heartbeat(12, 1))
      stream.push(packet.subarray(0, 1))
      time += 400
      stream.push(packet.subarray(1, -1))
      time += 600.25
      expect(stream.push(Buffer.concat([packet.subarray(-1), heartbeat(12, 5)]))).toBe(false)
      expect(stream.read()).toBeUndefined()
      expect(stream.report()).toMatchObject({
        reason: 'frame-too-old', positionHealthy: false, physicalCommands: false,
        maxFrameSpanMs: 1000.25, heartbeat: { count: initial ? 1 : 0 }, sysStatus: { count: 0 }, localPositionNed: { count: 0 },
      })
    }
  }
})

test('the exact frame window is accepted, unrelated fragments do not age the selected source', () => {
  let now = 50
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  const foreign = heartbeat(12, 1, 7), local = heartbeat(12, 2)
  stream.push(foreign.subarray(0, -1))
  now += 3000
  stream.push(Buffer.concat([foreign.subarray(-1), local.subarray(0, 4)]))
  now += 1000
  expect(stream.push(Buffer.concat([local.subarray(4), battery(75, 3), position(1, 1, 4)]))).toBe(true)
  now += 10
  stream.close()
  expect(stream.report()).toMatchObject({
    reason: 'stopped', maxFrameSpanMs: 1000, input: { otherSourceHeartbeats: 1 },
    heartbeat: { firstMs: 4000 }, jointFreshness: { freshMs: 10 }, positionHealthy: false,
  })
})

test('skipped unsupported PX4 frames advance the 8-bit sequence count without dropping wrapped heartbeats', () => {
  let now = 100
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  // MAVLink v2 frame with unsupported ID 30 (ATTITUDE) from vehicle 1/1.
  const unknownV2 = (sequence: number) => {
    const frame = new Uint8Array(12 + 4)
    frame[0] = 0xFD
    frame[1] = 4
    frame[4] = sequence & 0xFF
    frame[5] = 1
    frame[6] = 1
    frame[7] = 30
    return frame
  }
  expect(stream.push(heartbeat(12, 10))).toBe(true)
  now += 500
  // Send 255 unsupported frames (sequences 11..255, 0..9) followed by heartbeat wrapping back to seq 10.
  const burst: Uint8Array[] = []
  for (let i = 1; i <= 255; i++) burst.push(unknownV2((10 + i) & 0xFF))
  burst.push(heartbeat(12, 10))
  expect(stream.push(Buffer.concat(burst))).toBe(true)
  now += 100
  stream.close()
  expect(stream.report()).toMatchObject({
    reason: 'stopped',
    heartbeat: { count: 2 },
    skipped: { sameHeartbeatSequence: 0 },
  })
})

test('unknown signed MAVLink v2 envelopes never yield nested unsigned frames during noise recovery', () => {
  let now = 10
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  const nested = heartbeat(12, 7)
  // Build an unknown signed MAVLink 2 frame (ID 30, incompat flag 1) whose payload contains a valid unsigned heartbeat.
  const signedUnknown = new Uint8Array(10 + nested.length + 2 + 13)
  signedUnknown[0] = 0xFD
  signedUnknown[1] = nested.length
  signedUnknown[2] = 1 // signed flag
  signedUnknown[4] = 1
  signedUnknown[5] = 1
  signedUnknown[6] = 1
  signedUnknown[7] = 30
  signedUnknown.set(nested, 10)
  // Prefix with noise bytes to force unsynced/recovery mode.
  const noisy = Buffer.concat([new Uint8Array([0x00, 0xAA, 0x55]), signedUnknown])
  expect(stream.push(noisy)).toBe(true)
  now += 10
  stream.close()
  expect(stream.report()).toMatchObject({
    reason: 'stopped',
    heartbeat: { count: 0 },
  })
})
