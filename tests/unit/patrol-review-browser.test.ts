import { expect, test } from 'bun:test'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { collectWebStream, ISOLATED_BUNFIG } from '../helpers/spawn-isolated'
import { spawnWorkspaceFixture } from '../helpers/workspace-process'

// Opt-in because a host may have no Chromium. CI runs it in the workspace-browser job.
test.skipIf(process.env.WORKSPACE_BROWSER_QA !== 'true')('patrol reviews are created, decided and resolved in a real browser with native accounts', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'drone-patrol-review-'))
  let owned: ReturnType<typeof spawnWorkspaceFixture> | undefined
  try {
    const config = join(directory, 'bunfig.toml')
    await writeFile(config, ISOLATED_BUNFIG)
    owned = spawnWorkspaceFixture([process.execPath, `--config=${config}`, '--no-env-file', `${import.meta.dir}/../fixtures/patrol-review/browser.ts`], directory, { ...process.env, APP_ENV: 'test', APP_DEBUG: 'false', DEBUG: 'false', NODE_ENV: 'test', DB_CONNECTION: 'sqlite', DB_DATABASE_PATH: join(directory, 'review.sqlite'), STX_DIR: join(directory, 'stx') })
    const current = owned, timeout = setTimeout(() => { void current.stop().catch(() => {}) }, 85000)
    const onOverflow = () => { void current.stop().catch(() => {}) }
    try {
      const [code, stdout, stderr] = await Promise.all([
        current.child.exited,
        collectWebStream(current.child.stdout as ReadableStream<Uint8Array>, undefined, onOverflow),
        collectWebStream(current.child.stderr as ReadableStream<Uint8Array>, undefined, onOverflow),
      ])
      expect(code, `${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain('PASS patrol review browser')
      expect(stdout).toContain('PASS stored patrol decisions match the page')
    }
    finally { clearTimeout(timeout) }
  }
  finally {
    await owned?.stop()
    await rm(directory, { recursive: true, force: true })
  }
}, 95000)
