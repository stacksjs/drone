import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createMavlinkStreamDecoder, encodeFrame, encodeFrameV2 } from '../resources/functions/drone/mavlink'
import { createMavlinkSigning } from '../resources/functions/drone/drivers/signing'
import { createDriverProtocol } from '../resources/functions/drone/drivers/protocol'
import { driverProtocolLimits } from '../resources/functions/drone/drivers/messages'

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

async function probe(mode: 'silence' | 'identity') {
  const file = join(work, mode)
  const child = spawn(process.env.QEMU ?? 'qemu-system-aarch64', [
    '-machine', 'virt,memory-backend=mem', '-cpu', 'cortex-a76,cntfrq=62500000', '-m', '128M',
    '-object', 'memory-backend-file,id=mem,size=128M,mem-path=' + file + ',share=on',
    '-display', 'none', '-monitor', 'none', '-serial', 'stdio', '-kernel', elf,
  ], { stdio: ['pipe', 'pipe', 'inherit'] })
  let output = 0, fd: number | undefined
  child.stdout.on('data', chunk => { output += chunk.length })
  const closed = once(child, 'close')
  const memory = Buffer.alloc(48)
  const field = (offset: number) => Number(memory.readBigUInt64LE(offset))
  async function wait(label: string, ready: () => boolean) {
    const until = performance.now() + 5000
    while (performance.now() < until && child.exitCode === null && !child.signalCode) {
      if (fd === undefined && existsSync(file)) fd = openSync(file, 'r')
      if (fd !== undefined && readSync(fd, memory, 0, 48, 0x1000000) === 48 && ready()) return
      await Bun.sleep(5)
    }
    throw new Error(label + ' failed, report ' + memory.toString('hex'))
  }
  const payload = Uint8Array.of(0, 0, 0, 0, 2, 12, 0, 4, 3)
  const decoder = createMavlinkStreamDecoder()
  let bytes = 0, now = 0, sequence = -1, accepted = 0
  const protocol = createDriverProtocol({ kind: 'telemetry-only', driver: 'px4', systemId: 1, componentId: 1,
    now: () => now, transmit() { throw new Error('Unexpected transmit') } })
  async function send(chunk: Uint8Array) {
    bytes += chunk.length
    child.stdin.write(chunk)
    await wait('receive ' + bytes, () => field(8) === bytes)
    now++
    for (const frame of decoder.push(chunk)) {
      if (frame.id !== 0 || frame.sequence === sequence) continue
      protocol.receive(frame)
      if (protocol.snapshot().lastHeartbeatAtMs === now) {
        sequence = frame.sequence
        accepted++
      }
    }
    assert.equal(field(32), accepted)
    assert.equal(field(24), sequence + 1)
    assert.equal(field(0), accepted ? 2 : 1)
  }
  try {
    await wait('boot', () => field(0) === 1)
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
    const last = field(16)
    assert(last > initial)
    if (mode === 'silence') {
      await Bun.sleep(300)
      await send(next)
      assert.equal(field(16), last)
      await wait('heartbeat expiry', () => field(0) === 3)
      const elapsed = (field(40) - last) / 62500
      assert(elapsed > driverProtocolLimits.heartbeatMs && elapsed < driverProtocolLimits.heartbeatMs + 100)
      now += elapsed
      protocol.tick()
      assert(protocol.faulted)
      console.log({ mode, bytes, accepted, elapsed })
    }
    else {
      const wrong = payload.slice()
      wrong[5] = 3
      child.stdin.write(encodeFrameV2(0, wrong, 1, 1, 1))
      await wait('profile change', () => field(0) === 4)
      assert.equal(field(16), last)
      assert.equal(field(32), 2)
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
  console.log('PASS QEMU virt HomeOS heartbeat fixture, zero transmitted bytes')
}
finally { rmSync(work, { recursive: true, force: true }) }
