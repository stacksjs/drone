import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

// Commands intentionally excluded from the standalone compiled bin/drone.ts CLI
// (e.g. git checkout builder or ORM/SQLite-coupled Stacks server commands).
const buddyOnlyCommands = new Set([
  'FarmingVisitKit',
  'PublicSafetyAccess',
])

test('every app/Commands/*.ts command is registered in bin/drone.ts or explicitly allowlisted', () => {
  const root = resolve(import.meta.dir, '../..')
  const commands = readdirSync(join(root, 'app/Commands'))
    .filter(name => name.endsWith('.ts'))
    .map(name => name.replace(/\.ts$/, ''))
    .sort()
  const standalone = readFileSync(join(root, 'bin/drone.ts'), 'utf8')
  const unregistered = commands.filter(name => !standalone.includes(`app/Commands/${name}`) && !buddyOnlyCommands.has(name))
  expect(unregistered).toEqual([])
  for (const name of buddyOnlyCommands) {
    expect(commands).toContain(name)
  }
})

test('app/Commands never imports from scripts/', () => {
  const root = resolve(import.meta.dir, '../..')
  const offenders: string[] = []
  for (const name of readdirSync(join(root, 'app/Commands')).filter(entry => entry.endsWith('.ts'))) {
    const content = readFileSync(join(root, 'app/Commands', name), 'utf8')
    if (/from\s+['"][^'"]*scripts\//.test(content)) offenders.push(name)
  }
  expect(offenders).toEqual([])
})

test('lazy bin/drone.ts resolves commands, aliases, version, and help cleanly', () => {
  const run = (...args: string[]) => spawnSync(
    process.execPath,
    ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args],
    { encoding: 'utf8', timeout: 30000, killSignal: 'SIGKILL' },
  )
  const ver = run('--version')
  expect(ver.status).toBe(0)
  expect(ver.stdout.trim().length).toBeGreaterThan(0)

  const help = run('--help')
  expect(help.status).toBe(0)
  expect(help.stdout).toContain('x500:check')
  expect(help.stdout).toContain('antenna:bench')

  const alias = run('antenna:simulate', '--help')
  expect(alias.status).toBe(0)
  expect(alias.stdout).toContain('antenna:bench')

  const empty = run()
  expect(empty.status).toBe(0)
  expect(empty.stdout).toContain('x500:check')

  const unknownFlag = run('--not-a-real-flag')
  expect(unknownFlag.status).toBe(1)
  expect(unknownFlag.stderr).toContain('Unknown option')

  const buddyOnly = run('public-safety:access')
  expect(buddyOnly.status).toBe(1)
  expect(buddyOnly.stderr).toContain('./buddy public-safety:access')

  const badWatch = run('x500:watch', '--port', '14551', '--baud', '115200')
  expect(badWatch.status).toBe(1)
  expect(badWatch.stderr).toContain('--baud')
})
