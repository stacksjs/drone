import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ISOLATED_BUNFIG, runBoundedProcess, runIsolatedBun } from '../helpers/spawn-isolated'

// Actual archived C acceptance, native generated migration and awaited Job are the agreed seam.
// This does not qualify physical media erasure, power-loss recovery or managed-file namespace deletion.
test('a genuine accepted C purge survives the native handover audit migration unchanged', async () => {
  const root = await mkdtemp(join(tmpdir(), 'drone-incident-access-handover-upgrade-'))
  try {
    const config = join(root, 'bunfig.toml')
    await writeFile(config, ISOLATED_BUNFIG)
    const env: NodeJS.ProcessEnv = {
      APP_ENV: 'test',
      APP_DEBUG: 'false',
      DEBUG: 'false',
      NODE_ENV: 'test',
      DB_CONNECTION: 'sqlite',
      DB_DATABASE_PATH: join(root, 'access.sqlite'),
    }
    for (const phase of ['stage', 'seed', 'upgrade']) {
      const result = await runBoundedProcess(
        process.execPath,
        ['--no-install', `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/handover-migration.ts`, phase],
        { cwd: root, env, timeoutMs: 60_000 },
      )
      expect(result.timedOut).toBe(false)
      expect(result.code, `${phase}\n${result.stdout}\n${result.stderr}`).toBe(0)
      if (phase === 'upgrade') {
        expect(result.stdout).toContain('PASS actual archived accepted C purge survives native handover migration')
        expect(result.stdout).toContain('PASS resumed awaited native purge Job removes accepted DB payload')
      }
    }
  }
  finally {
    await rm(root, { recursive: true, force: true })
  }
}, 180000)

test('accepted v1 purge removes real new handover protocol rows without per-offer copies', async () => {
  const result = await runIsolatedBun({
    prefix: 'drone-incident-access-handover-purge-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/handover-purge.ts`,
    timeoutMs: 60_000,
  })
  expect(result.timedOut).toBe(false)
  expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.stdout).toContain('PASS native offer and recipient acceptance enter fixed v1 audit inventory')
  expect(result.stdout).toContain('PASS DB-only handover purge makes no positive registered-filesystem or media-erasure claim')
}, 90000)
