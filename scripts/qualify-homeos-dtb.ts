import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildVirt, run } from './homeos-virt'

assert(process.argv[3], 'Supply the verified Pi 5 firmware directory after the HomeOS path')
const directory = resolve(process.argv[3])
run('scripts/pi/fetch-firmware-dtb.sh', '--verify', directory)
const work = mkdtempSync(join(tmpdir(), 'homeos-dtb-'))

const pi = ['Raspberry Pi 5\0', 'raspberrypi,5-model-b\0brcm,bcm2712\0'] as const
async function inspect(elf: string, bytes: Buffer, expectedProperties: readonly string[] | null, capacity = bytes.length) {
  const file = join(work, 'ram'), input = join(work, 'input')
  writeFileSync(input, bytes)
  const child = spawn(process.env.QEMU ?? 'qemu-system-aarch64', [
    '-machine', 'virt,memory-backend=mem', '-cpu', 'cortex-a76', '-m', '128M',
    '-object', 'memory-backend-file,id=mem,size=128M,mem-path=' + file + ',share=on',
    '-device', 'loader,file=' + input + ',addr=0x42000000,force-raw=on',
    '-device', 'loader,addr=0x41000000,data=' + capacity + ',data-len=8',
    '-display', 'none', '-monitor', 'none', '-serial', 'none', '-kernel', elf,
  ], { stdio: ['ignore', 'ignore', 'inherit'] })
  const closed = once(child, 'close')
  let fd: number | undefined
  try {
    const report = Buffer.alloc(40), until = performance.now() + 5000
    while (performance.now() < until && child.exitCode === null && !child.signalCode) {
      if (fd === undefined && existsSync(file)) fd = openSync(file, 'r')
      if (fd !== undefined && readSync(fd, report, 0, 40, 0x1000000) === 40 && report.readBigUInt64LE(24) === 1n) break
      await Bun.sleep(5)
    }
    assert.equal(report.readBigUInt64LE(24), 1n, 'Guest did not finish')
    assert.equal(report.readBigUInt64LE(0), BigInt(capacity))
    assert.equal(report.readBigUInt64LE(32), expectedProperties === pi ? 1n : 0n)
    for (const [index, expected] of (expectedProperties ?? pi).entries()) {
      const pointer = Number(report.readBigUInt64LE(8 + index * 8))
      if (!expectedProperties) { assert.equal(pointer, 0); continue }
      const offset = pointer - 0x42000000
      assert(offset >= 40 && offset + 8 + expected.length <= capacity)
      assert.equal(bytes.readUInt32BE(offset), expected.length)
      const data = bytes.subarray(offset + 8, offset + 8 + expected.length)
      assert.deepEqual(data, Buffer.from(expected))
    }
  }
  finally {
    if (fd !== undefined) closeSync(fd)
    child.kill('SIGKILL')
    await closed
    rmSync(file, { force: true })
  }
}

try {
  const elf = buildVirt(work, 'virt_dtb.home', 'arch/arm64/fdt_bounds.home')
  for (const name of ['bcm2712-rpi-5-b', 'bcm2712-d-rpi-5-b', 'bcm2712d0-rpi-5-b']) {
    await inspect(elf, readFileSync(join(directory, name + '.dtb')), pi)
    console.log('PASS model and compatible list', name)
  }
  const virt = join(work, 'virt.dtb')
  run(process.env.QEMU ?? 'qemu-system-aarch64', '-machine', 'virt,dumpdtb=' + virt, '-cpu', 'cortex-a76', '-m', '128M', '-display', 'none', '-monitor', 'none', '-serial', 'none')
  await inspect(elf, readFileSync(virt), ['linux,dummy-virt\0', 'linux,dummy-virt\0'])
  console.log('PASS QEMU virt identity is distinct from Pi 5')
  const original = readFileSync(join(directory, 'bcm2712-rpi-5-b.dtb'))
  for (const identity of ['raspberrypi,5-model-b', 'brcm,bcm2712']) {
    const other = Buffer.from(original)
    const offset = other.indexOf(identity)
    assert(offset > 0)
    other[offset + identity.length - 1] = 88
    await inspect(elf, other, [pi[0], pi[1].replace(identity, identity.slice(0, -1) + 'X')])
  }
  console.log('PASS different board and SoC with unchanged model text')
  await inspect(elf, original, null, 39)
  await inspect(elf, original, null, original.length - 1)
  const tree = original.readUInt32BE(8), end = tree + original.readUInt32BE(36)
  for (const [offset, value] of [
    [0, 0], [8, tree + 1], [12, tree], [16, tree], [20, 16], [32, 0xffffffff],
    [tree, 2], [tree + 12, 0xffffffff], [tree + 16, 0xffffffff], [end - 8, 4], [end - 4, 0],
  ] as const) {
    const damaged = Buffer.from(original)
    damaged.writeUInt32BE(value, offset)
    await inspect(elf, damaged, null)
  }
  console.log('PASS truncated buffers, invalid blocks, offsets, lengths and trailing tokens')
}
finally { rmSync(work, { recursive: true, force: true }) }
