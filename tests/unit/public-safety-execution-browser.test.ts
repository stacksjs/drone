import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectWebStream, ISOLATED_BUNFIG, runIsolatedBun } from '../helpers/spawn-isolated'
import { spawnWorkspaceFixture } from '../helpers/workspace-process'

test.skipIf(process.env.EXECUTION_BROWSER_QA !== 'true')('compiled execution panel uses real native routes and a genuine Worker', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'drone-incident-access-'))
  let owned: ReturnType<typeof spawnWorkspaceFixture> | undefined
  let passed = false
  try {
    const config = join(directory, 'bunfig.toml'); await writeFile(config, ISOLATED_BUNFIG)
    owned = spawnWorkspaceFixture([process.execPath, `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/public-safety-access/execution-browser.ts`], directory, { ...process.env, APP_ENV: 'test', APP_DEBUG: 'false', DEBUG: 'false', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(directory, 'access.sqlite'), STX_DIR: join(directory, 'stx') })
    const child = owned.child, current = owned
    const timeout = setTimeout(() => { void current.stop().catch(() => {}) }, 100000)
    const onOverflow = () => { void current.stop().catch(() => {}) }
    try {
      const [code, stdout, stderr] = await Promise.all([
        child.exited,
        collectWebStream(child.stdout as ReadableStream<Uint8Array>, undefined, onOverflow),
        collectWebStream(child.stderr as ReadableStream<Uint8Array>, undefined, onOverflow),
      ])
      expect(code, `${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain('PASS actual execution browser: native live-before-return')
      passed = true
    }
    finally { clearTimeout(timeout) }
  }
  finally {
    await owned?.stop()
    if (passed) await rm(directory, { recursive: true, force: true })
    else console.log(JSON.stringify({ evidence: 'retained-private-browser-fixture', directory }))
  }
}, 110000)

test('execution browser fixture refuses an unguarded directory before database or application writes', async () => {
  const { code, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-execution-browser-guard-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/execution-browser.ts`,
    inheritEnv: true,
    timeoutMs: 15_000,
    async verify(_result, directory) {
      expect(await Bun.file(join(directory, 'access.sqlite')).exists()).toBe(false)
      expect(await Bun.file(join(directory, 'app/Models/User.ts')).exists()).toBe(false)
    },
  })
  expect(timedOut).toBe(false)
  expect(code).not.toBe(0)
  expect(stderr).toContain('AssertionError')
})
