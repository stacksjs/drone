import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { encodeFrame, encodeFrameV2 } from '../resources/functions/drone/mavlink'
import { createMavlinkSigning } from '../resources/functions/drone/drivers/signing'
import { createSerialStream } from '../resources/functions/drone/drivers/serial-stream'
import { driverProtocolLimits } from '../resources/functions/drone/drivers/messages'
import { defaultLimits } from '../resources/functions/drone/safety'

const compiler = process.env.HOME_COMPILER, zig = process.env.ZIG ?? 'zig'
assert(compiler && process.argv[2], 'Set HOME_COMPILER and supply the HomeOS checkout')
const os = resolve(process.argv[2])
const work = mkdtempSync(join(tmpdir(), 'homeos-heartbeat-'))
const elf = join(work, 'kernel.elf')

function run(tool: string, ...args: string[]) {
  const child = spawnSync(tool, args, { cwd: os, timeout: 60000, stdio: 'inherit' })
  if (child.error) throw child.error
  assert.equal(child.status, 0, tool)
}
function build() {
  const objects: string[] = []
  for (const relative of ['arch/arm64/boot.s', 'virt_heartbeat.home', 'arch/arm64/arm64.home']) {
    let source = join(os, 'kernel/src', relative)
    const object = join(work, objects.length + '.o')
    if (relative.endsWith('.home')) {
      const assembly = object + '.s'
      run(compiler!, 'build', source, '--kernel', '--target=aarch64-freestanding', '-o', assembly)
      assert.doesNotMatch(readFileSync(assembly, 'utf8'), /# (ERROR|unsupported)/)
      source = assembly
    }
    run(zig, 'cc', '-c', '-x', 'assembler', '-target', 'aarch64-freestanding', source, '-o', object)
    objects.push(object)
  }
  run(zig, 'ld.lld', '-T', 'kernel/linker-virt.ld', '-o', elf, ...objects)
}

async function probe(mode: 'silence' | 'identity' | 'partial') {
  const file = join(work, mode)
  const child = spawn(process.env.QEMU ?? 'qemu-system-aarch64', [
    '-machine', 'virt,memory-backend=mem', '-cpu', 'cortex-a76,cntfrq=62500000', '-m', '128M',
    '-object', 'memory-backend-file,id=mem,size=128M,mem-path=' + file + ',share=on',
    '-display', 'none', '-monitor', 'none', '-serial', 'stdio', '-kernel', elf,
  ], { stdio: ['pipe', 'pipe', 'inherit'] })
  let output = 0, fd: number | undefined
  child.stdout.on('data', chunk => { output += chunk.length })
  const closed = once(child, 'close')
  const memory = Buffer.alloc(152)
  const field = (offset: number) => Number(memory.readBigUInt64LE(offset))
  async function wait(label: string, ready: () => boolean) {
    const until = performance.now() + 5000
    while (performance.now() < until && child.exitCode === null && !child.signalCode) {
      if (fd === undefined && existsSync(file)) fd = openSync(file, 'r')
      if (fd !== undefined && readSync(fd, memory, 0, memory.length, 0x1000000) === memory.length && ready()) return
      await Bun.sleep(5)
    }
    throw new Error(label + ' failed, report ' + memory.toString('hex'))
  }
  const payload = Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)
  let bytes = 0, now = 0, accepted = 0
  const sampleTicks = new Map<number, number>()
  const stream = createSerialStream({ driver: 'px4', now: () => now })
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
  async function send(chunk: Uint8Array) {
    bytes += chunk.length
    child.stdin.write(chunk)
    await wait('receive ' + bytes, () => field(8) === bytes)
    now++
    const previous = stream.counters()
    assert(stream.push(chunk))
    const counts = stream.counters(), sample = stream.read()!
    if (counts.heartbeats !== previous.heartbeats) sampleTicks.set(now, field(16))
    if (counts.batteries !== previous.batteries) sampleTicks.set(now, field(64))
    if (counts.positions !== previous.positions) sampleTicks.set(now, field(88))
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
  }
  try {
    await wait('boot', () => field(0) === 1)
    assert.equal(field(136), 0)
    await send(Uint8Array.of(0, 27, 41))
    await send(encodeFrame(0, payload, 1, 2, 1))
    await send(encodeFrameV2(0, payload, 2, 1, 2))
    const broken = encodeFrame(0, payload, 3, 1, 1)
    broken[8] = 1
    await send(broken)
    const signing = createMavlinkSigning({ key: new Uint8Array(32), linkId: 1, timestamp: () => 100n })
    await send(encodeFrameV2(0, payload, 4, 1, 1, signing))
    const nested = new Uint8Array(31)
    nested.set(encodeFrame(0, payload, 7, 1, 1))
    await send(encodeFrameV2(1, nested, 5, 1, 1, signing))
    const maximum = new Uint8Array(280)
    maximum.set([0xFD, 255, 1])
    maximum.set(encodeFrame(0, payload, 8, 1, 1), 20)
    await send(maximum)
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
        const age = (field(144) - field(offset)) / 62500
        assert(age > defaultLimits.maxTelemetryAgeMs && age < defaultLimits.maxTelemetryAgeMs + 100)
        assert.equal(field(0), 2)
        assert.equal(field(128), field(offset))
        ages.push(age)
      }
      await Bun.sleep(500)
      await send(encodeFrameV2(0, payload, 29, 1, 1))
      await send(battery(72, 30))
      await stale(3, 88)
      await send(position(16, 31, [999]))
      assert.equal(field(136), 3)
      await send(position(17, 32, vector))
      assert.equal(field(136), 7)
      await send(encodeFrameV2(0, payload, 33, 1, 1))
      await stale(5, 64)
      await send(battery(90, 30))
      assert.equal(field(136), 5)
      await send(battery(71, 34))
      assert.equal(field(136), 7)
      await send(battery(-1, 35))
      assert.equal(field(136), 5)
      await send(battery(0, 36))
      await send(encodeFrameV2(0, payload, 37, 1, 1))
      await send(position(18, 38, vector))
      await Bun.sleep(500)
      await send(battery(70, 39))
      await send(position(19, 40, vector))
      await stale(6, 16)
      await wait('expiry despite fresh battery and position', () => field(0) === 3)
      assert.equal(field(136), 0)
      assert.equal(field(128), 0)
      console.log({ mode, ages })
      return
    }
    if (mode === 'silence') {
      await Bun.sleep(300)
      await send(refresh)
      assert.equal(field(16), last)
      await wait('heartbeat expiry', () => field(0) === 3)
      assert.equal(field(136), 0)
      assert.equal(field(128), 0)
      const elapsed = (field(40) - last) / 62500
      assert(elapsed > driverProtocolLimits.heartbeatMs && elapsed < driverProtocolLimits.heartbeatMs + 100)
      now += elapsed
      assert.equal(stream.read(), undefined)
      console.log({ mode, bytes, ...stream.counters(), elapsed })
    }
    else {
      const wrong = payload.slice()
      wrong[5] = 3
      const changed = encodeFrameV2(0, wrong, 1, 1, 1)
      child.stdin.write(changed)
      assert.equal(stream.push(changed), false)
      await wait('profile change', () => field(0) === 4)
      assert.equal(field(136), 0)
      assert.equal(field(16), last)
      assert.equal(field(32), 3)
      assert.equal(field(128), 0)
      console.log({ mode, accepted })
    }
  }
  finally {
    if (fd !== undefined) closeSync(fd)
    child.kill('SIGKILL')
    await closed
    assert.equal(output, 0, 'Guest must never transmit')
  }
}
try {
  build()
  await probe('silence')
  await probe('identity')
  await probe('partial')
  console.log('PASS QEMU virt HomeOS heartbeat fixture, zero transmitted bytes')
}
finally { rmSync(work, { recursive: true, force: true }) }
