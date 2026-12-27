import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { closeSync, existsSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildVirt, run } from './homeos-virt'
import { waitForClose } from './lib/bounded-spawn'
import { reapProcessGroup } from './reap-process'

assert(process.argv.length === 4 && process.argv[3], 'Usage: bun scripts/qualify-homeos-boot.ts <homeos-dir> <pi5-firmware-dir>')
const directory = resolve(process.argv[3])
run('scripts/pi/fetch-firmware-dtb.sh', '--verify', directory)
const work = mkdtempSync(join(tmpdir(), 'homeos-boot-'))
const virtBase = 0x40000000
const mib = 1024 * 1024

// Let QEMU pass the tree through the raw Image ABI. No loader, prefilled
// report, injected x0 or fallback DTB address is involved.
async function inspect(kernel: string, ram: 96 | 128 | 192, virtualization: boolean, tree?: string) {
  const file = join(work, 'ram')
  const raw = kernel.endsWith('.img')
  const args = 'homeos.trial=' + randomUUID()
  const child = spawn(process.env.QEMU ?? 'qemu-system-aarch64', [
    '-machine', 'virt,memory-backend=mem,virtualization=' + (virtualization ? 'on' : 'off'),
    '-cpu', 'cortex-a76', '-m', ram + 'M',
    '-object', 'memory-backend-file,id=mem,size=' + ram + 'M,mem-path=' + file + ',share=on',
    '-display', 'none', '-monitor', 'none', '-serial', 'none', '-kernel', kernel,
    ...(raw ? ['-append', args] : []), ...(tree ? ['-dtb', join(directory, tree)] : []),
  ], { stdio: ['ignore', 'ignore', 'inherit'], detached: true })
  const closed = waitForClose(child)
  let timedOut = false
  const watchdog = setTimeout(() => {
    timedOut = true
    reapProcessGroup(child, 'SIGKILL')
  }, 15_000)
  let fd: number | undefined
  try {
    const report = Buffer.alloc(72), until = performance.now() + 5000
    while (performance.now() < until && child.exitCode === null && !child.signalCode) {
      if (fd === undefined && existsSync(file)) fd = openSync(file, 'r')
      if (fd !== undefined && readSync(fd, report, 0, report.length, 16 * mib) === report.length && report.readBigUInt64LE(64) === 1n) break
      await Bun.sleep(5)
    }
    assert(!timedOut, 'QEMU guest watchdog expired')
    assert(fd !== undefined && report.readBigUInt64LE(64) === 1n, 'Guest did not finish')
    const pointer = Number(report.readBigUInt64LE(0))
    assert.equal(pointer, raw ? virtBase + ram * mib / 2 : 0)
    if (!raw || ram === 192) {
      assert.deepEqual(report.subarray(8, 64), Buffer.alloc(56))
      return
    }
    assert.equal(report.readBigUInt64LE(8), BigInt(2 * mib))
    const bytes = Buffer.alloc(2 * mib)
    assert.equal(readSync(fd, bytes, 0, bytes.length, pointer - virtBase), bytes.length)
    assert.equal(bytes.readUInt32BE(), 0xd00dfeed)
    const size = bytes.readUInt32BE(4)
    assert(size >= 40 && size <= bytes.length)
    const memory = Buffer.alloc(16)
    memory.writeBigUInt64BE(BigInt(virtBase))
    memory.writeBigUInt64BE(BigInt(ram * mib), 8)
    const expected = [
      tree ? 'Raspberry Pi 5\0' : 'linux,dummy-virt\0',
      tree ? 'raspberrypi,5-model-b\0brcm,bcm2712\0' : 'linux,dummy-virt\0',
      args + '\0', memory,
    ]
    const names = bytes.readUInt32BE(12)
    const end = names + bytes.readUInt32BE(32)
    assert(end <= size)
    const keys = ['model', 'compatible', 'bootargs', 'reg']
    for (const [i, value] of expected.entries()) {
      const offset = Number(report.readBigUInt64LE(16 + 8 * i)) - pointer
      assert(offset >= 44 && offset + 8 + value.length <= size, 'Property outside boot tree: ' + i)
      assert.equal(bytes.readUInt32BE(offset - 4), 3)
      const name = names + bytes.readUInt32BE(offset + 4)
      const key = Buffer.from(keys[i]! + '\0')
      assert(name + key.length <= end)
      assert.deepEqual(bytes.subarray(name, name + key.length), key)
      assert.equal(bytes.readUInt32BE(offset), value.length)
      assert.deepEqual(bytes.subarray(offset + 8, offset + 8 + value.length), Buffer.from(value))
    }
    assert.equal(report.readBigUInt64LE(48), tree ? 1n : 0n)
    assert.equal(report.readBigUInt64LE(56), tree ? 0x107d001000n : 0n)
  }
  finally {
    clearTimeout(watchdog)
    if (fd !== undefined) closeSync(fd)
    reapProcessGroup(child, 'SIGKILL')
    await closed
    rmSync(file, { force: true })
  }
}

try {
  const elf = buildVirt(work, 'virt_boot_tree.home', 'arch/arm64/fdt_bounds.home')
  const image = join(work, 'kernel.img')
  run(process.env.ZIG ?? 'zig', 'objcopy', '-O', 'binary', elf, image)
  for (const virtualization of [false, true]) {
    await inspect(elf, 128, virtualization)
    await inspect(image, 192, virtualization)
    for (const ram of [96, 128] as const) {
      await inspect(image, ram, virtualization)
      for (const name of ['bcm2712-rpi-5-b', 'bcm2712-d-rpi-5-b', 'bcm2712d0-rpi-5-b'])
        await inspect(image, ram, virtualization, name + '.dtb')
    }
    console.log('PASS raw boot tree, live arguments, RAM and console declarations, null and outside window. Virtualization', virtualization)
  }
}
finally { rmSync(work, { recursive: true, force: true }) }
