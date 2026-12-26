import assert from 'node:assert/strict'
import { runSpawnSyncBuffer as spawnSync } from './lib/bounded-spawn'
import { readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const compiler = process.env.HOME_COMPILER, zig = process.env.ZIG ?? 'zig'
assert(compiler && process.argv[2] && process.argv.length >= 3 && process.argv.length <= 4, 'Set HOME_COMPILER and supply the HomeOS checkout')
const os = resolve(process.argv[2])

export function run(tool: string, ...args: string[]) {
  const child = spawnSync(tool, args, { cwd: os, timeout: 60000, stdio: 'inherit' })
  if (child.error) throw child.error
  assert.equal(child.status, 0, tool)
}
export function buildVirt(work: string, entry: string, ...modules: string[]) {
  const elf = join(work, 'kernel.elf')
  const objects: string[] = []
  for (const relative of ['arch/arm64/boot.s', entry, ...modules, 'arch/arm64/arm64.home']) {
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
  return elf
}
