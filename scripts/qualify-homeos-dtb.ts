import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { closeSync, existsSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { buildVirt, run } from './homeos-virt'
import { waitForClose } from './lib/bounded-spawn'
import { reapProcessGroup } from './reap-process'

assert(process.argv.length === 4 && process.argv[3], 'Usage: bun scripts/qualify-homeos-dtb.ts <homeos-dir> <pi5-firmware-dir>')
const directory = resolve(process.argv[3])
run('scripts/pi/fetch-firmware-dtb.sh', '--verify', directory)
const work = mkdtempSync(join(tmpdir(), 'homeos-dtb-'))

const pi = ['Raspberry Pi 5\0', 'raspberrypi,5-model-b\0brcm,bcm2712\0'] as const
const piBank = '00000000000000000000000028000000'
const piAtf = '00000000000000000000000000080000'
const piConsole = ['serial10:115200n8\0', '/soc@107c000000/serial@7d001000\0'] as const
type Property = string | Buffer | null
const piNodes: Property[] = [Buffer.from(piBank, 'hex'), null, Buffer.from(piAtf, 'hex'), null, ...piConsole]
async function inspect(elf: string, bytes: Buffer, expectedProperties: readonly string[] | null, capacity = bytes.length,
  nodes: Property[] = expectedProperties ? piNodes : Array(6).fill(null),
  consoleAddress = expectedProperties === pi && nodes[4] === piConsole[0] && nodes[5] === piConsole[1] ? 0x107d001000n : 0n) {
  const file = join(work, 'ram'), input = join(work, 'input')
  writeFileSync(input, bytes)
  const child = spawn(process.env.QEMU ?? 'qemu-system-aarch64', [
    '-machine', 'virt,memory-backend=mem', '-cpu', 'cortex-a76', '-m', '128M',
    '-object', 'memory-backend-file,id=mem,size=128M,mem-path=' + file + ',share=on',
    '-device', 'loader,file=' + input + ',addr=0x42000000,force-raw=on',
    '-device', 'loader,addr=0x41000000,data=' + capacity + ',data-len=8',
    '-display', 'none', '-monitor', 'none', '-serial', 'none', '-kernel', elf,
  ], { stdio: ['ignore', 'ignore', 'inherit'], detached: true })
  const closed = waitForClose(child)
  let timedOut = false
  const watchdog = setTimeout(() => {
    timedOut = true
    reapProcessGroup(child, 'SIGKILL')
  }, 15_000)
  let fd: number | undefined
  try {
    const report = Buffer.alloc(96), until = performance.now() + 5000
    while (performance.now() < until && child.exitCode === null && !child.signalCode) {
      if (fd === undefined && existsSync(file)) fd = openSync(file, 'r')
      if (fd !== undefined && readSync(fd, report, 0, report.length, 0x1000000) === report.length && report.readBigUInt64LE(24) === 1n) break
      await Bun.sleep(5)
    }
    assert(!timedOut, 'QEMU guest watchdog expired')
    assert.equal(report.readBigUInt64LE(24), 1n, 'Guest did not finish')
    assert.equal(report.readBigUInt64LE(0), BigInt(capacity))
    assert.equal(report.readBigUInt64LE(32), expectedProperties === pi ? 1n : 0n)
    assert.equal(report.readBigUInt64LE(88), consoleAddress)
    assert.equal(nodes.length, 6)
    const pointers: number[] = []
    for (const [index, expected] of [...(expectedProperties ?? [null, null]), ...nodes].entries()) {
      const pointer = Number(report.readBigUInt64LE((index < 2 ? 8 : 24) + index * 8))
      if (expected === null) { assert.equal(pointer, 0); pointers.push(0); continue }
      const offset = pointer - 0x42000000
      pointers.push(offset)
      assert(offset >= 40 && offset + 8 + expected.length <= capacity)
      assert.equal(bytes.readUInt32BE(offset), expected.length)
      const data = bytes.subarray(offset + 8, offset + 8 + expected.length)
      assert.deepEqual(data, Buffer.from(expected))
    }
    return pointers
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
  const elf = buildVirt(work, 'virt_dtb.home', 'arch/arm64/fdt_bounds.home')
  for (const name of ['bcm2712-rpi-5-b', 'bcm2712-d-rpi-5-b', 'bcm2712d0-rpi-5-b']) {
    await inspect(elf, readFileSync(join(directory, name + '.dtb')), pi)
    console.log('PASS model and compatible list', name)
  }
  const virt = join(work, 'virt.dtb')
  run(process.env.QEMU ?? 'qemu-system-aarch64', '-machine', 'virt,dumpdtb=' + virt, '-cpu', 'cortex-a76', '-m', '128M', '-display', 'none', '-monitor', 'none', '-serial', 'none')
  const machine = readFileSync(virt)
  await inspect(elf, machine, ['linux,dummy-virt\0', 'linux,dummy-virt\0'], machine.length,
    [null, Buffer.from('00000000400000000000000008000000', 'hex'), null, null, '/pl011@9000000\0', null])
  console.log('PASS QEMU virt identity is distinct from Pi 5')
  const original = readFileSync(join(directory, 'bcm2712-rpi-5-b.dtb'))
  const offsets = await inspect(elf, original, pi)
  for (const index of [2, 4]) {
    const offset = offsets[index]! + 8
    for (const [start, length] of [[0n, 0n], [0xfffffffffffffff0n, 16n], [0x100000000n, 0x200000001n]] as const) {
      const changed = Buffer.from(original)
      changed.writeBigUInt64BE(start, offset)
      changed.writeBigUInt64BE(length, offset + 8)
      const expected = start === 0x100000000n ? changed.subarray(offset, offset + 16) : null
      await inspect(elf, changed, pi, changed.length, piNodes.with(index - 2, expected))
    }
  }
  console.log('PASS memory and reservation declarations, zero sizes, 64-bit ranges and wrap rejection')
  // Offsets below are specific to the pinned bcm2712-rpi-5-b fixture.
  // Preserve block lengths so a bad declaration cannot hide behind a broken tree.
  for (const [offset, before, after, address] of [
    [4720, 0, 0x7c000000, 0x1001001000n], [4724, 0x10, 0x11, 0x117d001000n],
    [4732, 0x80000000, 0x7d001200, 0x107d001000n], [4732, 0x80000000, 0x7d0011ff, 0n],
    [4720, 0, 0x7d001001, 0n], [4720, 0, 0x80000001, 0n],
    [4748, 1, 2, 0n], [4764, 1, 2, 0n], [4712, 16, 15, 0n],
    [5816, 8, 7, 0n], [5824, 0x7d001000, 0x7d002000, 0n], [5828, 512, 0, 0n],
    [5936, 0x6f6b6179, 0x6661696c, 0n],
  ] as const) {
    const changed = Buffer.from(original)
    assert.equal(changed.readUInt32BE(offset), before)
    changed.writeUInt32BE(after, offset)
    await inspect(elf, changed, pi, changed.length, piNodes, address)
  }
  const wrapping = Buffer.from(original)
  wrapping.writeBigUInt64BE(0xfffffffffffff000n, 4724)
  await inspect(elf, wrapping, pi, wrapping.length, piNodes, 0n)
  for (const offset of [4696, 5772, 5786, 5796]) {
    const changed = Buffer.from(original)
    changed[offset] = 88
    await inspect(elf, changed, pi, changed.length, piNodes, 0n)
  }
  for (const index of [0, 1] as const) {
    const changed = Buffer.from(original)
    const replacement = piConsole[index].replace('10', '11')
    changed.write(replacement, offsets[6 + index]! + 8)
    await inspect(elf, changed, pi, changed.length, piNodes.with(4 + index, replacement), 0n)
  }
  console.log('PASS console alias, PL011 binding, bus translation, range limits and overflow rejection')
  for (const [offset, before, after, unavailable] of [
    [124, 2, 1, [0, 2]], [140, 2, 1, [0, 2]],
    [4064, 2, 1, [2]], [4080, 2, 1, [2]],
    [47128, 0x6d656d6f, 0x4d656d6f, [0]],
    [47148 - 8, 16, 15, [0]], [4124 - 8, 16, 15, [2]],
  ] as const) {
    const changed = Buffer.from(original)
    assert.equal(changed.readUInt32BE(offset), before)
    changed.writeUInt32BE(after, offset)
    const expected = piNodes.slice()
    for (const index of unavailable) expected[index] = null
    await inspect(elf, changed, pi, changed.length, expected, offset === 124 || offset === 140 ? 0n : undefined)
  }
  for (const [offset, before, after, unavailable] of [
    [4292, 'nvram@0', 'atf@0', [2]], [49140, 'aliases', 'chosen', [4, 5]],
    [47104, 'memory@0', 'memory@1', [0]],
  ] as const) {
    const changed = Buffer.from(original)
    assert.equal(changed.toString('ascii', offset, offset + before.length), before)
    changed.fill(0, offset, offset + before.length)
    changed.write(after, offset)
    const expected = piNodes.slice()
    for (const index of unavailable) expected[index] = null
    await inspect(elf, changed, pi, changed.length, expected)
  }
  console.log('PASS unsupported cell widths, bad memory type, short tuples, duplicate and missing paths')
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
