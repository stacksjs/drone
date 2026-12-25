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
