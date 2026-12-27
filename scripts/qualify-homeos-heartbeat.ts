import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdtempSync, openSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { readMissionFile } from '../resources/functions/drone/missions/files'
import { decodeDatagram, encodeFrame, encodeFrameV2 } from '../resources/functions/drone/mavlink'
import { createMavlinkSigning } from '../resources/functions/drone/drivers/signing'
import { createSerialStream } from '../resources/functions/drone/drivers/serial-stream'
import { modelSerialBudget } from '../resources/functions/drone/drivers/serial-budget'
import { driverProtocolLimits } from '../resources/functions/drone/drivers/messages'
import { defaultLimits } from '../resources/functions/drone/safety'
import { buildVirt, run } from './homeos-virt'
import { waitForClose } from './lib/bounded-spawn'
import { reapProcessGroup } from './reap-process'

assert(process.argv.length >= 3 && process.argv.length <= 4, 'Usage: bun scripts/qualify-homeos-heartbeat.ts <homeos-dir> [capture.jsonl]')
let work = ''

// Keep the one-tick differences exact even beyond Number.MAX_SAFE_INTEGER.
const highBit = 1n << 63n
const lastTick = (1n << 64n) - 1n
const maxHz = (1n << 32n) - 1n

// Link, state, current tick, frequency, three receipt ticks, percent, expected word.
const cases = [
  [1, 2, 2000, 1000, 1000, 1000, 1000, 0, 0x01020000],
  [1, 2, 2000, 1000, 2000, 2000, 2000, 100, 0x01020064],
  [1, 2, 2000, 1000, 999, 1000, 1000, 54, 0x010201FF],
  [1, 2, 2000, 1000, 1000, 999, 1000, 54, 0x010202FF],
  [1, 2, 2000, 1000, 1000, 1000, 999, 54, 0x010204FF],
  [1, 2, 2000, 1000, 2001, 2001, 2001, 54, 0x010207FF],
  [1, 2, 10, 1000, 0, 0, 0, 54, 0x010207FF],
  [1, 2, 10, 1000, 1, 2, 3, 101, 0x010202FF],
  [1, 2, 10, 1000, 1, 2, 3, 255, 0x010202FF],
  [1, 2, 10, 999, 1, 2, 3, 54, 0],
  [1, 2, 10, 4294967296, 1, 2, 3, 54, 0],
  [2, 2, 10, 1000, 1, 2, 3, 54, 0],
  [1, 0, 10, 1000, 1, 2, 3, 54, 0],
  [1, 7, 10, 1000, 1, 2, 3, 54, 0],
  [1, 5, 10, 1000, 1, 2, 3, 54, 0x010507FF],
  // Cross the signed boundary at exactly one second and one tick past.
  [1, 2, highBit, 1000, highBit - 1000n, highBit, highBit, 54, 0x01020036],
  [1, 2, highBit, 1000, highBit - 1001n, highBit, highBit, 54, 0x010201FF],
  [1, 2, highBit - 1n, 1000, highBit - 1n, highBit, highBit - 1n, 54, 0x010202FF],
  // A future receipt across wrap and a very old receipt must both fail.
  [1, 2, 1, 1000, 1, 1, lastTick, 54, 0x010204FF],
  [1, 2, lastTick, maxHz, 1, 1, 1, 54, 0x010207FF],
  [1, 2, lastTick, maxHz, lastTick, lastTick, lastTick - maxHz, 54, 0x01020036],
  [1, 2, lastTick, maxHz, lastTick, lastTick, lastTick - maxHz - 1n, 54, 0x010204FF],
  [1, 2, 10, 1000, 1, 2, 3, highBit + 54n, 0x010202FF],
  [highBit + 1n, 2, 10, 1000, 1, 2, 3, 54, 0],
] as const

async function readReplay(path: string) {
  let now = 0
  // Private simulator recording. Preserve packet order, unknown traffic
  // and interarrival times. Never open a network or physical serial port.
  const data = await readMissionFile(path, { maxBytes: 1048576 })
  const packets: unknown = JSON.parse(data)
  assert(Array.isArray(packets) && packets.length > 0 && packets.length <= 12000)
  let supported = 0
  const replay = packets.map((row) => {
    assert(Array.isArray(row) && row.length === 2)
    const [at, encoded] = row
    assert(typeof at === 'number' && at >= now && at <= 30000 && typeof encoded === 'string')
    now = at
    const packet = Buffer.from(encoded, 'base64')
    assert.equal(packet.toString('base64'), encoded)
    assert(packet.length >= 13 && packet[0] === 253 && packet[2] === 0 && packet.length === packet[1]! + 12)
    if ([0, 1, 32].includes(packet.readUIntLE(7, 3))) {
      assert.equal(decodeDatagram(packet).length, 1)
      supported++
    }
    return { at, packet }
  })
  return { replay, supported }
}

async function probe(elf: string, mode: 'timing' | 'sih' | 'abi' | 'silence' | 'identity' | 'partial' | 'invalid-clock' | 'cadence' | 'recover-v1' | 'recover-v2' | 'break' | 'gaps' | 'late-heartbeat' | 'late-battery' | 'late-position', hz: number, capture?: Awaited<ReturnType<typeof readReplay>>) {
  const file = join(work, mode + '-' + hz)
  const loader: string[] = []
  if (mode === 'abi') {
    assert(cases.length <= 24, 'Native monitor fixture capacity')
    const input = join(work, 'arguments')
    const data = Buffer.alloc(8 + cases.length * 64)
    data.writeBigUInt64LE(BigInt(cases.length))
    cases.forEach((row, i) => row.slice(0, 8).forEach((value, j) =>
      data.writeBigUInt64LE(BigInt(value), 8 + i * 64 + j * 8)))
    writeFileSync(input, data)
    loader.push('-device', 'loader,file=' + input + ',addr=0x42000000,force-raw=on')
  }
  // Only the break test needs QEMU's Ctrl-A escape channel.
  const serial = mode === 'break'
    ? ['-chardev', 'stdio,id=wire,mux=on,signal=off', '-serial', 'chardev:wire']
    : ['-serial', 'stdio']
  const child = spawn(process.env.QEMU ?? 'qemu-system-aarch64', [
    '-machine', 'virt,memory-backend=mem', '-cpu', 'cortex-a76,cntfrq=' + hz, '-m', '128M',
    '-object', 'memory-backend-file,id=mem,size=128M,mem-path=' + file + ',share=on',
    ...loader, '-display', 'none', '-monitor', 'none', ...serial, '-kernel', elf,
  ], { stdio: ['pipe', 'pipe', 'inherit'], detached: true })
  let output = 0, fd: number | undefined
  child.stdout.on('data', chunk => { output += chunk.length })
  const closed = waitForClose(child)
  let timedOut = false
  const probeTimeout = setTimeout(() => { timedOut = true; reapProcessGroup(child, 'SIGKILL') }, 120_000)
  const memory = Buffer.alloc(424)
  const field = (offset: number) => Number(memory.readBigUInt64LE(offset))
  // Read only after termination. Every tick since first full coverage
  // belongs to a fresh interval, recovered gap or terminal gap.
  function coverage() {
    const first = field(208), fresh = field(216), recovered = field(248)
    const gaps = field(224), longest = field(232), terminal = field(144) - field(240)
    assert(first > 0 && fresh > 0 && field(240) >= first && terminal >= 0)
    assert.equal(fresh + recovered + terminal, field(144) - first)
    assert(longest <= recovered && recovered <= longest * gaps)
    const ms = (ticks: number) => 1000 * ticks / hz
    function missing(base: number, expected: number) {
      const ticks = {
        heartbeat: field(base), battery: field(base + 8), heartbeatAndBattery: field(base + 16),
        position: field(base + 24), heartbeatAndPosition: field(base + 32),
        batteryAndPosition: field(base + 40), all: field(base + 48),
      }
      assert.equal(Object.values(ticks).reduce((a, b) => a + b, 0), expected, 'Missing ticks must partition the gap')
      return Object.fromEntries(Object.entries(ticks).map(([key, value]) => [key, ms(value)]))
    }
    const missingMs = { recovered: missing(296, recovered), terminal: missing(352, terminal) }
    return { gaps, freshMs: ms(fresh), longestMs: ms(longest), recoveredMs: ms(recovered), terminalMs: ms(terminal), missingMs }
  }
  function checkMonitor() {
    const state = field(0), missing = state === 2 ? 7 ^ field(136) : 7
    if (state !== 5) assert(field(408) === 0, 'Unexpected serial fault outside receiver failure')
    const percent = missing === 0 ? field(56) : 255
    assert.equal(field(200), 0x01000000 + state * 65536 + missing * 256 + percent, 'Native observer status')
  }
  async function wait(label: string, ready: () => boolean) {
    const until = performance.now() + 5000
    while (performance.now() < until && child.exitCode === null && !child.signalCode) {
      if (fd === undefined && existsSync(file)) fd = openSync(file, 'r')
      if (fd !== undefined && readSync(fd, memory, 0, memory.length, 0x1000000) === memory.length && ready()) return
      await Bun.sleep(5)
    }
    throw new Error(label + ' failed, report ' + memory.subarray(0, 408).toString('hex'))
  }
  const payload = Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)
  let bytes = 0, now = 0, accepted = 0
  const sampleTicks = new Map<number, number>()
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  function input() {
    return {
      bytes: field(8), decodedFrames: field(160), otherSourceHeartbeats: field(168),
      otherAutopilotHeartbeats: field(176), genericVehicleHeartbeats: field(184), otherVehicleHeartbeats: field(192),
    }
  }
  const battery = (value: number, sequence: number) => {
    const data = Buffer.alloc(31)
    data.writeInt8(value, 30)
    return encodeFrameV2(1, data, sequence, 1, 1)
  }
  const position = (boot: number, sequence: number, vector: number[], version = 2) => {
    const data = Buffer.alloc(28)
    data.writeUInt32LE(boot)
    vector.forEach((value, i) => data.writeFloatLE(value, 4 + 4 * i))
    return (version === 2 ? encodeFrameV2 : encodeFrame)(32, data, sequence, 1, 1)
  }
  // Compare every ordered pair of accepted fixes in the small stepwise probes.
  // Use the guest's actual receipts, not host write times or the mock serial clock.
  const offsets: bigint[] = []
  let elapsedBoot = 0n, growth = 0n, catchUp = 0n
  function checkTiming(advance?: number) {
    if (advance !== undefined) {
      elapsedBoot += BigInt(advance)
      const offset = memory.readBigUInt64LE(88) * 1000n - elapsedBoot * BigInt(hz)
      for (const earlier of offsets) {
        if (offset - earlier > growth) growth = offset - earlier
        if (earlier - offset > catchUp) catchUp = earlier - offset
      }
      offsets.push(offset)
    }
    assert.equal(offsets.length, field(96))
    const limit = 1n << 63n
    const overflow = growth >= limit || catchUp >= limit
    assert.equal(field(256), overflow ? 2 : offsets.length < 2 ? 0 : 1, 'position timing status')
    if (!overflow) {
      const current = offsets.at(-1) ?? 0n
      const low = offsets.reduce((a, b) => a < b ? a : b, current)
      const high = offsets.reduce((a, b) => a > b ? a : b, current)
      assert.equal(memory.readBigUInt64LE(264), current - low)
      assert.equal(memory.readBigUInt64LE(272), high - current)
      assert.equal(memory.readBigUInt64LE(280), growth)
      assert.equal(memory.readBigUInt64LE(288), catchUp)
    }
  }
  async function send(chunk: Uint8Array) {
    bytes += chunk.length
    // Double literal Ctrl-A bytes so a frame cannot issue a mux command.
    child.stdin.write(mode === 'break' ? Buffer.from(Array.from(chunk).flatMap(b => b === 1 ? [1, 1] : [b])) : chunk)
    await wait('receive ' + bytes, () => field(8) === bytes)
    now++
    const previous = stream.counters()
    assert(stream.push(chunk))
    const counts = stream.counters(), sample = stream.read()!
    if (counts.heartbeats !== previous.heartbeats) sampleTicks.set(now, field(16))
    if (counts.batteries !== previous.batteries) sampleTicks.set(now, field(64))
    if (counts.positions !== previous.positions) {
      sampleTicks.set(now, field(88))
      checkTiming(previous.positions ? (counts.lastFix! - previous.lastFix!) >>> 0 : 0)
    }
    else checkTiming()
    assert.equal(field(128), Number.isFinite(sample.receivedAtMs) ? sampleTicks.get(sample.receivedAtMs) : 0)
    assert.equal(sample.positionHealthy, false)
    accepted = counts.heartbeats
    assert.equal(field(48), (counts.batterySequence ?? -1) + 1)
    assert.equal(field(72), counts.batteries)
    if (counts.batteries) assert.equal(memory.readInt8(56), sample.batteryPercent)
    assert.equal(field(96), counts.positions)
    if (counts.positions) {
      assert.equal(field(80), counts.lastFix)
      const { position: p, velocity: v } = sample
      assert.deepEqual(Array.from({ length: 6 }, (_, i) => memory.readFloatLE(104 + 4 * i)),
        [p.north, p.east, p.down, v.north, v.east, v.down])
    }
    assert.equal(field(32), accepted)
    assert.equal(field(24), (counts.heartbeatSequence ?? -1) + 1)
    assert.equal(field(0), accepted ? 2 : 1)
    checkMonitor()
  }
  try {
    if (mode === 'abi') {
      await wait('observer ABI', () => field(0) === cases.length)
      cases.forEach((row, i) => assert.equal(memory.readBigUInt64LE(8 + i * 8), BigInt(row[8]), 'Observer case ' + i))
      console.log('PASS native observer ABI', cases.length)
    }
    else {
      await wait('boot', () => field(0) !== 0)
      checkMonitor()
      assert.equal(field(152), hz, 'Guest counter frequency')
      if (mode === 'invalid-clock') {
        assert.equal(field(0), 6)
        child.stdin.write(encodeFrame(0, payload, 1, 1, 1))
        await Bun.sleep(100)
        await wait('clock refusal', () => field(0) === 6)
        assert.equal(field(8), 0)
        checkMonitor()
        assert.equal(field(136), 0)
        console.log({ mode, hz })
      }
      else {
        assert.equal(field(0), 1)
        assert.equal(field(136), 0)
        assert.equal(input().bytes, 0)
        if (mode === 'late-heartbeat' || mode === 'late-battery' || mode === 'late-position') {
          if (mode !== 'late-heartbeat') {
            await send(encodeFrame(0, payload, 1, 1, 1))
            await send(battery(86, 2))
            await send(position(100, 3, [12, -3, -2]))
            assert.equal(field(136), 7)
          }
          const packet = mode === 'late-heartbeat' ? encodeFrameV2(0, payload, 4, 1, 1)
            : mode === 'late-position' ? position(150, 4, [13, -3, -2]) : battery(50, 4)
          await send(packet.subarray(0, 1))
          const before = stream.counters()
          await Bun.sleep(1100)
          const rest = packet.subarray(1)
          child.stdin.write(Buffer.concat([rest, encodeFrame(0, payload, 5, 1, 1)]))
          await wait(mode, () => field(0) > 2 || field(8) > bytes + rest.length)
          assert.equal(field(0), 5, mode + ' must end the session')
          assert.equal(field(8), bytes + rest.length)
          assert.equal(field(408), 0)
          const span = field(416)
          assert(span > hz)
          now += span * 1000 / hz
          assert.equal(stream.push(rest), false)
          assert.equal(stream.report().reason, 'frame-too-old')
          assert.equal(field(32), before.heartbeats)
          assert.equal(field(72), before.batteries)
          assert.equal(field(96), before.positions)
          assert.equal(field(128), 0)
          assert.equal(field(136), 0)
          checkMonitor()
          console.log({ mode, hz, span, bytes: field(8) })
        }
        else if (mode === 'gaps') {
          // Each transition must close exactly one interval, even when the
          // last missing reading causes the open counters to move to recovered.
          const ticks = () => Array.from({ length: 7 }, (_, i) => field(296 + 8 * i) + field(352 + 8 * i))
          async function transition(missing: number, packet: Uint8Array, next: number) {
            assert.equal(field(136), 7 ^ missing)
            const before = ticks(), start = field(144)
            await send(packet)
            assert.equal(field(136), 7 ^ next)
            const elapsed = field(144) - start
            assert(elapsed > 0)
            assert.deepEqual(ticks(), before.map((value, i) => i + 1 === missing ? value + elapsed : value))
          }
          await send(encodeFrame(0, payload, 1, 1, 1))
          await send(battery(86, 2))
          await send(position(100, 3, [12]))
          assert.equal(field(136), 7)
          await wait('all readings stale', () => field(136) === 0)
          await transition(7, battery(85, 4), 5)
          await transition(5, battery(-1, 5), 7)
          await transition(7, position(1100, 6, [13]), 3)
          await transition(3, battery(84, 7), 1)
          await transition(1, encodeFrame(0, payload, 8, 1, 1), 0)
          assert.equal(field(224), 1)
          await wait('all readings stale again', () => field(136) === 0)
          await transition(7, encodeFrame(0, payload, 9, 1, 1), 6)
          await transition(6, battery(83, 10), 4)
          await transition(4, position(2100, 11, [14]), 0)
          await send(battery(-1, 12))
          await transition(2, battery(82, 13), 0)
          await wait('end after recovery', () => field(0) === 3)
          const summary = coverage()
          assert.equal(summary.gaps, 3)
          assert(Object.values(summary.missingMs.recovered).every(value => value > 0))
          console.log({ mode, hz, ...summary })
        }
        else if (mode === 'break') {
          await send(encodeFrame(0, payload, 1, 1, 1))
          await send(battery(86, 2))
          await send(position(100, 3, [12, -3, -2]))
          await send(encodeFrameV2(0, payload, 4, 1, 1).subarray(0, 8))
          assert.equal(field(136), 7)
          assert(field(128) > 0)
          const before = input()
          child.stdin.write(Uint8Array.of(1, 98))
          await wait('PL011 break', () => field(0) === 5)
          const fault = field(408)
          assert(fault === 0x14 || fault === 0x34, 'Expected PL011 break in data or raw status')
          console.log('PASS PL011 break from', fault === 0x14 ? 'data register' : 'raw status')
          assert.deepEqual(input(), before)
          assert.equal(field(128), 0)
          assert.equal(field(136), 0)
          assert.equal(field(32), 1)
          checkMonitor()
          assert.equal(coverage().terminalMs, 0)
          console.log({ mode, bytes, accepted })
        }
        else if (mode === 'timing') {
          await send(encodeFrame(0, payload, 1, 1, 1))
          await send(position(0xfffffffe, 2, [1]))
          await Bun.sleep(150)
          await send(position(1, 3, [2]))
          await send(position(1001, 4, [3]))
          assert(growth > BigInt(hz) * 100n && catchUp > BigInt(hz) * 500n)
          // Exercise exact arithmetic beyond Number precision, then exhaust the
          // diagnostic range. Valid positions must still reach the receiver.
          let boot = 1001
          for (let i = 0; i < 5; i++) {
            boot = (boot + 0x7fffffff) >>> 0
            await send(position(boot, 5 + i, [i]))
          }
          assert.equal(field(256), 2)
          await send(position(boot + 1, 10, [10]))
          assert.equal(field(96), 9)
          await wait('expiry after timing overflow', () => field(0) === 3)
          checkTiming()
          checkMonitor()
          console.log('PASS guest lag growth, catch-up and diagnostic overflow', hz)
        }
        else if (mode === 'sih') {
          assert(capture)
          const { replay, supported } = capture
          const heartbeats: { endByte: number, scheduledMs: number, submittedMs: number | null }[] = []
          for (const { at, packet } of replay) {
            now = at
            assert(stream.push(packet))
            bytes += packet.length
            // Track only heartbeats actually accepted by the reference reader.
            if (stream.counters().heartbeats > heartbeats.length)
              heartbeats.push({ endByte: bytes, scheduledMs: at, submittedMs: null })
          }
          const sample = stream.read()!
          stream.close()
          const reference = stream.report()
          const firstComplete = reference.jointFreshness.firstFreshMs, lastHeartbeat = reference.heartbeat.lastMs
          assert(firstComplete !== null && lastHeartbeat !== null && lastHeartbeat > firstComplete)
          const counts = stream.counters()
          assert(counts.positions && counts.heartbeats && counts.batteries)
          const started = performance.now()
          let maxLateMs = 0, queued = 0, nextCheck = 0, peakPending = 0
          let submitted = 0
          function snapshot() {
            if (fd === undefined || readSync(fd, memory, 0, memory.length, 0x1000000) !== memory.length) return false
            peakPending = Math.max(peakPending, queued - field(8))
            return {
              hostMs: performance.now() - started, queued, consumed: field(8), state: field(0),
              accepted: field(32), lastHeartbeatTick: field(16), expiryTick: field(40),
            }
          }
          const recent: Exclude<ReturnType<typeof snapshot>, false>[] = []
          try {
            for (const { at, packet } of replay) {
              const delay = started + at - performance.now()
              if (delay >= 1) await Bun.sleep(Math.floor(delay))
              maxLateMs = Math.max(maxLateMs, performance.now() - started - at)
              if (at >= nextCheck) {
                const observation = snapshot()
                assert(observation)
                if (recent.length === 12) recent.shift()
                recent.push(observation)
                assert(field(0) <= 2, 'Guest stopped before replay completed')
                nextCheck = at + 50
              }
              const writable = child.stdin.write(packet)
              queued += packet.length
              const heartbeat = heartbeats[submitted]
              if (heartbeat?.endByte === queued) {
                heartbeat.submittedMs = performance.now() - started
                submitted++
              }
              if (!writable) await once(child.stdin, 'drain', { signal: AbortSignal.timeout(1500) })
            }
            await wait('mixed simulator traffic', () => field(8) === bytes || field(0) > 2)
            assert.equal(field(0), 2)
            assert.deepEqual(input(), { ...reference.input, decodedFrames: supported })
            assert.deepEqual([field(32), field(72), field(96)], [counts.heartbeats, counts.batteries, counts.positions])
            assert.equal(field(80), counts.lastFix)
            assert.equal(memory.readInt8(56), sample.batteryPercent)
            const { position: p, velocity: v } = sample
            assert.deepEqual(Array.from({ length: 6 }, (_, i) => memory.readFloatLE(104 + 4 * i)),
              [p.north, p.east, p.down, v.north, v.east, v.down])
            await wait('mixed simulator loss', () => field(0) === 3)
            checkMonitor()
            assert.equal(field(136), 0)
            assert.equal(field(128), 0)
            const recordedSpanMs = lastHeartbeat - firstComplete
            assert(field(16) > field(208))
            const guestSpanMs = 1000 * (field(16) - field(208)) / hz
            assert.equal(field(256), counts.positions >= 2 ? 1 : 0)
            const positionTiming = {
              maxLagGrowthMs: counts.positions >= 2 ? field(280) / hz : null,
              maxCatchUpMs: counts.positions >= 2 ? field(288) / hz : null,
              sourceAgeUpperBoundMs: null,
            }
            assert(field(416) <= hz)
            const maxFrameSpanMs = 1000 * field(416) / hz
            console.log({ mode, hz, maxFrameSpanMs, maxLateMs, peakPending, packets: replay.length, ...input(), ...counts, positionTiming,
              recordedSpanMs, guestSpanMs, ...coverage() })
          }
          catch (error) {
            const last = snapshot()
            console.error(JSON.stringify({
              mode, hz, maxLateMs, peakPending, submitted, recent, last, outboundBytes: output,
              nextHeartbeat: last ? heartbeats[last.accepted] ?? null : null,
            }))
            throw error
          }
        }
        else if (mode === 'recover-v1' || mode === 'recover-v2') {
          const encode = mode === 'recover-v1' ? encodeFrame : encodeFrameV2
          const damaged = encode(0, payload, 11, 1, 1)
          // A previous stale, truncated frame must not age the new start byte
          // recovered from its failed checksum.
          await send(damaged.subarray(0, -1))
          await Bun.sleep(1100)
          now += 1100
          await send(encode(0, payload, 10, 1, 1))
          assert.equal(accepted, 1)
          assert(field(416) <= hz)
          const following = encode(0, payload, 12, 1, 1)
          // The first byte of the next frame completes a failed checksum.
          await send(damaged.subarray(0, -1))
          await send(following.subarray(0, 1))
          assert.equal(accepted, 1)
          await send(following.subarray(1))
          assert.equal(accepted, 2)
          const changed = payload.slice()
          changed[5] = 3
          const mismatch = encode(0, changed, 13, 1, 1)
          // No checksum definition exists for this opaque outer message.
          const opaque = Buffer.alloc(12 + mismatch.length)
          opaque.set([0xFD, mismatch.length, 0, 0, 1, 1, 1, 255, 255, 255])
          opaque.set(mismatch, 10)
          await send(opaque)
          assert.equal(accepted, 2)
          const last = field(16)
          damaged[1] = damaged[1]! + 1
          const batch = Buffer.concat([damaged, mismatch])
          bytes += batch.length
          child.stdin.write(batch)
          assert.equal(stream.push(batch), false)
          await wait('recovered profile change', () => field(0) === 4 && field(8) === bytes)
          assert(memory.subarray(208, 416).every(byte => byte === 0), 'No full sample before termination')
          assert.deepEqual(input(), stream.report().input)
          assert.equal(field(16), last)
          assert.equal(field(32), 2)
          checkMonitor()
          assert.equal(field(136), 0)
          assert.equal(field(128), 0)
          console.log({ mode, bytes, accepted })
        }
        else if (mode === 'cadence') {
          // Synthetic PX4 onboard stream targets. No per-frame acknowledgement
          // or pacing feedback from the guest. The sequence wraps on this run.
          const started = performance.now()
          let sequence = 0
          const next = () => sequence++ % 256
          for (let i = 0; i < 300; i++) {
            const ms = Math.round(i * 1000 / 30)
            await Bun.sleep(Math.max(0, started + ms - performance.now()))
            const frames = []
            if (i % 30 === 0) frames.push(encodeFrameV2(0, payload, next(), 1, 1))
            if (i % 6 === 0) frames.push(battery(100 - i / 6, next()))
            frames.push(position(1000 + ms, next(), [i / 4, -3, -2, 7.5, 0, 0]))
            const batch = Buffer.concat(frames)
            bytes += batch.length
            now = performance.now() - started
            assert(stream.push(batch))
            child.stdin.write(batch)
          }
          await wait('paced stream', () => field(8) === bytes)
          const counts = stream.counters()
          assert.deepEqual([field(32), field(72), field(96)], [10, 50, 300])
          assert.deepEqual([field(32), field(72), field(96)], [counts.heartbeats, counts.batteries, counts.positions])
          assert.equal(field(80), counts.lastFix)
          checkMonitor()
          assert.equal(field(56), stream.read()!.batteryPercent)
          assert.equal(memory.readFloatLE(104), stream.read()!.position.north)
          assert.equal(field(128), field(16))
          const gap = (field(88) - field(16)) * 1000 / hz
          assert(gap > 800 && gap < driverProtocolLimits.heartbeatMs)
          await wait('loss after paced stream', () => field(0) === 3)
          const expiry = (field(40) - field(16)) * 1000 / hz
          assert(expiry > driverProtocolLimits.heartbeatMs && expiry < driverProtocolLimits.heartbeatMs + 100)
          checkMonitor()
          assert.equal(field(136), 0)
          assert.equal(field(128), 0)
          now += driverProtocolLimits.heartbeatMs + 1
          assert.equal(stream.read(), undefined)
          assert.deepEqual(input(), stream.report().input)
          assert.equal(input().decodedFrames, 360)
          console.log({ mode, hz, ...input(), ...counts, gap, expiry })
        }
        else {
          await send(Uint8Array.of(0, 27, 41))
          assert.equal(input().decodedFrames, 0)
          await send(encodeFrame(0, payload, 1, 2, 1))
          await send(encodeFrameV2(0, payload, 2, 1, 2))
          const broken = encodeFrame(0, payload, 3, 1, 1)
          broken[8] = 1
          await send(broken)
          const damagedSource = encodeFrameV2(0, payload, 4, 2, 1)
          damagedSource[6] = 2
          await send(damagedSource)
          const signing = createMavlinkSigning({ key: new Uint8Array(32), linkId: 1, timestamp: () => 100n })
          await send(encodeFrameV2(0, payload, 4, 1, 1, signing))
          const nested = new Uint8Array(31)
          nested.set(encodeFrame(0, payload, 7, 1, 1))
          await send(encodeFrameV2(1, nested, 5, 1, 1, signing))
          const maximum = new Uint8Array(280)
          maximum.set([0xFD, 255, 1])
          maximum.set(encodeFrame(0, payload, 8, 1, 1), 20)
          await send(maximum)
          assert.deepEqual(input(), { bytes, decodedFrames: 2, otherSourceHeartbeats: 2,
            otherAutopilotHeartbeats: 0, genericVehicleHeartbeats: 0, otherVehicleHeartbeats: 0 })
          const generic = payload.slice()
          generic[4] = 0
          const split = encodeFrameV2(0, generic, 3, 1, 1)
          await send(split.subarray(0, 8))
          assert.equal(input().genericVehicleHeartbeats, 0)
          await send(split.subarray(8))
          const fixedWing = payload.slice()
          fixedWing[4] = 1
          await send(encodeFrame(0, fixedWing, 4, 1, 1))
          generic[5] = 3
          await send(encodeFrameV2(0, generic, 5, 1, 1))
          assert.deepEqual(input(), { bytes, decodedFrames: 5, otherSourceHeartbeats: 2,
            otherAutopilotHeartbeats: 1, genericVehicleHeartbeats: 1, otherVehicleHeartbeats: 1 })
          const vector = [12.5, -3, -2, 0.125, -0.5, 0.25]
          await send(battery(90, 9))
          await send(position(2, 10, vector))
          assert.equal(field(96) + field(72), 0)
          assert.equal(accepted, 0)
          const first = encodeFrame(0, payload, 255, 1, 1)
          await send(first.subarray(0, 6))
          await send(first.subarray(6))
          assert.equal(accepted, 1)
          const initial = field(16)
          assert(initial > 0)
          await send(encodeFrameV2(0, generic, 7, 1, 2))
          assert.equal(input().otherSourceHeartbeats, 3)
          assert.equal(input().otherAutopilotHeartbeats, 1)
          assert.equal(field(16), initial)
          await send(first)
          assert.equal(field(16), initial)
          const next = encodeFrameV2(0, payload, 0, 1, 1)
          await send(next)
          assert.equal(accepted, 2)
          const second = field(16)
          assert(second > initial)
          await send(battery(86, 11))
          const batteryAt = field(64)
          assert(batteryAt > second)
          await send(battery(2, 11))
          await send(battery(101, 12))
          await send(battery(-2, 13))
          assert.equal(field(64), batteryAt)
          await send(battery(-1, 14))
          assert.equal(field(136), 1)
          await send(battery(0, 15))
          assert.equal(field(136), 3)
          assert.equal(field(72), 3)
          assert.equal(field(56), 0)
          const firstFix = position(0xfffffff0, 16, vector, 1)
          await send(firstFix.subarray(0, 13))
          await send(firstFix.subarray(13))
          const fixAt = field(88)
          assert.equal(field(208), fixAt)
          assert(fixAt > field(64))
          await send(position(0xfffffff0, 17, [99]))
          await send(position(0xffffffef, 18, [99]))
          await send(position(0x7ffffff0, 19, [99]))
          for (let i = 0; i < 6; i++) {
            const invalid = vector.slice()
            invalid[i] = i % 2 ? NaN : Infinity
            await send(position(10, 20 + i, invalid))
          }
          assert.equal(field(88), fixAt)
          await send(position(16, 26, [18, 0, -2]))
          assert.equal(field(96), 2)
          assert(field(88) > fixAt)
          assert.equal(field(128), second)
          const refresh = encodeFrameV2(0, payload, 27, 1, 1)
          await send(refresh)
          const last = field(16)
          assert.equal(field(128), field(64))
          await send(battery(73, 28))
          assert.equal(field(128), field(88))
          assert.equal(field(136), 7)
          if (mode === 'partial') {
            const ages: number[] = []
            async function stale(mask: number, offset: number) {
              await wait('stale stream ' + offset, () => field(136) === mask)
              checkMonitor()
              const age = (field(144) - field(offset)) * 1000 / hz
              assert(age > defaultLimits.maxTelemetryAgeMs && age < defaultLimits.maxTelemetryAgeMs + 100)
              assert.equal(field(0), 2)
              assert.equal(field(128), field(offset))
              ages.push(age)
            }
            await Bun.sleep(500)
            await send(encodeFrameV2(0, payload, 29, 1, 1))
            await send(battery(72, 30))
            await stale(3, 88)
            const positionLost = field(144)
            await send(position(16, 31, [999]))
            assert.equal(field(136), 3)
            await send(position(17, 32, vector))
            assert.equal(field(136), 7)
            const positionGap = field(88) - positionLost
            assert.equal(field(320), positionGap)
            await send(encodeFrameV2(0, payload, 33, 1, 1))
            await stale(5, 64)
            const batteryLost = field(144)
            await send(battery(90, 30))
            assert.equal(field(136), 5)
            await send(battery(71, 34))
            assert.equal(field(136), 7)
            const batteryGap = field(64) - batteryLost
            assert.equal(field(304), batteryGap)
            await send(battery(-1, 35))
            assert.equal(field(136), 5)
            const missingAt = field(240), previousLoss = field(248)
            assert.equal(missingAt, field(64))
            assert.equal(field(224), 2)
            await send(battery(0, 36))
            assert.equal(field(240), 0)
            assert.equal(field(248) - previousLoss, field(64) - missingAt)
            assert.equal(field(304), batteryGap + (field(64) - missingAt))
            assert.equal(field(248), positionGap + field(304))
            assert(memory.subarray(352, 416).every(byte => byte === 0))
            await send(encodeFrameV2(0, payload, 37, 1, 1))
            await send(position(18, 38, vector))
            await Bun.sleep(500)
            await send(battery(70, 39))
            await send(position(19, 40, vector))
            await stale(6, 16)
            await wait('expiry despite fresh battery and position', () => field(0) === 3)
            checkMonitor()
            assert.equal(field(136), 0)
            assert.equal(field(128), 0)
            const summary = coverage()
            assert.equal(summary.gaps, 3)
            assert.equal(summary.missingMs.terminal.heartbeat, summary.terminalMs)
            assert(summary.longestMs > 0 && summary.terminalMs > 400)
            console.log({ mode, hz, ages, ...summary })
          }
          else if (mode === 'silence') {
            await Bun.sleep(300)
            await send(refresh)
            assert.equal(field(16), last)
            await wait('heartbeat expiry', () => field(0) === 3)
            checkMonitor()
            assert.equal(field(136), 0)
            assert.equal(field(128), 0)
            const elapsed = (field(40) - last) * 1000 / hz
            assert(elapsed > driverProtocolLimits.heartbeatMs && elapsed < driverProtocolLimits.heartbeatMs + 100)
            now += elapsed
            assert.equal(stream.read(), undefined)
            assert.deepEqual(input(), stream.report().input)
            const summary = coverage()
            assert.equal(summary.gaps, 0)
            assert.equal(summary.recoveredMs, 0)
            assert(field(400) > 0, 'All three readings became stale during silence')
            assert(summary.terminalMs > 400)
            console.log({ mode, hz, bytes, ...stream.counters(), elapsed, ...summary })
          }
          else {
            const wrong = payload.slice()
            wrong[5] = 3
            const changed = encodeFrameV2(0, wrong, 1, 1, 1)
            child.stdin.write(changed)
            assert.equal(stream.push(changed), false)
            await wait('profile change', () => field(0) === 4)
            assert.deepEqual(input(), stream.report().input)
            checkMonitor()
            assert.equal(field(136), 0)
            assert.equal(field(16), last)
            assert.equal(field(32), 3)
            assert.equal(field(128), 0)
            assert.equal(coverage().terminalMs, 0)
            assert.equal(field(224), 0)
            console.log({ mode, accepted })
          }
        }
      }
    }
    assert.equal(output, 0, 'Guest must never transmit')
  }
  finally {
    clearTimeout(probeTimeout)
    if (fd !== undefined) closeSync(fd)
    reapProcessGroup(child, 'SIGKILL')
    await closed
    rmSync(file, { force: true })
  }
  if (timedOut) throw new Error(`HomeOS QEMU probe timed out after 120000ms (${mode} @ ${hz} Hz)`)
}
try {
  work = mkdtempSync(join(tmpdir(), 'homeos-heartbeat-'))
  const app = '../../apps/telemetry_monitor.home'
  await probe(buildVirt(work, 'virt_monitor.home', app), 'abi', 62500000)
  const elf = buildVirt(work, 'virt_heartbeat.home', app, 'drivers/serial/pl011_rx.home')
  // Inject exact counter steps in the linked guest. Wall-clock QEMU pacing
  // cannot place a pause inside one data-register read to single-tick accuracy.
  if (process.env.HOMEOS_TEST_PYTHON)
    run(process.env.HOMEOS_TEST_PYTHON, '-B', 'scripts/pi/test-virt-receipts.py', elf)
  await probe(elf, 'late-heartbeat', 54000000)
  await probe(elf, 'late-battery', 62500000)
  await probe(elf, 'late-position', 1000000000)
  await probe(elf, 'break', 54000000)
  await probe(elf, 'gaps', 62500000)
  // Nonintegral ticks per millisecond expose per-fix rounding.
  await probe(elf, 'timing', 1000000001)
  if (process.argv[3]) {
    const capture = await readReplay(process.argv[3])
    console.log(JSON.stringify({ mode: 'model-8n1', rates: modelSerialBudget(capture.replay) }))
    // Nominal v6C UART5 TX capacity. Only the model drops packets. Both
    // QEMU runs below must still consume every byte of the original capture.
    console.log(JSON.stringify({ mode: 'model-8n1-limited', rates: modelSerialBudget(capture.replay, 3000) }))
    const failures: unknown[] = []
    for (const hz of [54000000, 62500000]) {
      try { await probe(elf, 'sih', hz, capture) }
      catch (error) { failures.push(error) }
    }
    if (failures.length) throw new AggregateError(failures, 'Mixed simulator replay failed')
  }
  await probe(elf, 'recover-v1', 62500000)
  await probe(elf, 'recover-v2', 62500000)
  await probe(elf, 'invalid-clock', 999)
  await probe(elf, 'identity', 62500000)
  await probe(elf, 'cadence', 54000000)
  for (const hz of [54000000, 62500000, 1000000000]) {
    await probe(elf, 'silence', hz)
    await probe(elf, 'partial', hz)
  }
  console.log('PASS QEMU virt HomeOS heartbeat fixture, zero transmitted bytes')
}
finally { rmSync(work, { recursive: true, force: true }) }
