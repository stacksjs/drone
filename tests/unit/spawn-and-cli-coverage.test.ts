import { describe, expect, test } from 'bun:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { validateRoadmap } from '../../scripts/check-roadmap'
import { runDetachedCommand, spawnDetached } from '../../scripts/lib/bounded-spawn'
import { runBoundedBinary, runBoundedProcess } from '../helpers/spawn-isolated'

const MISSING_BIN = '/nonexistent/stacks-drone-missing-binary-w4'

function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  }
  catch {
    return false
  }
}

describe('bounded spawn helpers handle ENOENT, timeouts and grandchildren cleanly', () => {
  test('runBoundedProcess and runBoundedBinary settle immediately on ENOENT without hanging past timeoutMs', async () => {
    const start = performance.now()
    const [textResult, binResult] = await Promise.all([
      runBoundedProcess(MISSING_BIN, [], { timeoutMs: 15_000 }),
      runBoundedBinary(MISSING_BIN, [], { timeoutMs: 15_000 }),
    ])
    expect(performance.now() - start).toBeLessThan(5000)
    expect(textResult.timedOut).toBe(false)
    expect(textResult.code).toBeNull()
    expect(textResult.error?.code).toBe('ENOENT')
    expect(binResult.timedOut).toBe(false)
    expect(binResult.code).toBeNull()
    expect(binResult.error?.code).toBe('ENOENT')
  })

  test('spawnDetached throws cleanly on ENOENT without unhandled error events', async () => {
    expect(() => spawnDetached(MISSING_BIN, [])).toThrow(/Failed to spawn detached process/)
    // Give Node/Bun event loop a turn to confirm no uncaught async 'error' event crashes the runner.
    await Bun.sleep(25)
  })

  test('runDetachedCommand reaps detached grandchildren even when the direct child exits 0', async () => {
    const root = await mkdtemp(join(tmpdir(), 'drone-reap-grandchild-'))
    const pidFile = join(root, 'grandchild.pid')
    try {
      const result = await runDetachedCommand('sh', ['-c', `sleep 30 >/dev/null 2>&1 & echo $! > ${JSON.stringify(pidFile)}`], {
        captureStdout: true,
        timeoutMs: 10_000,
      })
      expect(result.timedOut).toBe(false)
      expect(result.exitCode).toBe(0)
      const grandchildPid = Number((await readFile(pidFile, 'utf8')).trim())
      expect(Number.isInteger(grandchildPid) && grandchildPid > 0).toBe(true)
      await Bun.sleep(50)
      expect(isAlive(grandchildPid)).toBe(false)
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  test('runBoundedProcess enforces timeoutMs and reaps timed-out process groups', async () => {
    const result = await runBoundedProcess('sh', ['-c', 'sleep 30'], { timeoutMs: 250 })
    expect(result.timedOut).toBe(true)
    expect(result.signal).toBe('SIGKILL')
  })
})

describe('CLI coverage for drone:simulate, diagnostics:record, farming:visit-kit and updates:recover', () => {
  const runCli = (args: string[], timeoutMs = 45_000) =>
    runBoundedProcess(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args], {
      cwd: process.cwd(),
      timeoutMs,
    })

  test('drone:simulate outputs a deterministic 30-second follow snapshot with physical flight disabled', async () => {
    const { createSimulator } = await import('../../resources/functions/drone/simulator')
    const result = await runCli(['drone:simulate'])
    expect(result.timedOut).toBe(false)
    expect(result.code).toBe(0)
    expect(result.stderr).toBe('')
    const snapshot = JSON.parse(result.stdout)
    expect(snapshot.running).toBe(true)
    expect(snapshot.nowMs).toBe(30000)
    expect(snapshot.trail).toHaveLength(120)
    expect(snapshot.decision.kind).toBe('velocity')
    expect(snapshot.telemetry).toBeDefined()

    const expected = createSimulator()
    expected.command('start')
    for (let i = 0; i < 150; i++) expected.step(200)
    expect(snapshot).toEqual(expected.snapshot())
  }, 60_000)

  test('diagnostics:record rejects missing --output cleanly', async () => {
    const result = await runCli(['diagnostics:record'])
    expect(result.timedOut).toBe(false)
    expect(result.code).toBe(1)
    expect(result.stderr).toContain('--output')
  }, 45_000)

  test('farming:visit-kit --verify fails closed on a missing folder and bad digest', async () => {
    const root = await mkdtemp(join(tmpdir(), 'drone-visit-kit-verify-'))
    try {
      const result = await runBoundedProcess('./buddy', ['farming:visit-kit', join(root, 'missing'), '--verify', '0'.repeat(64)], {
        cwd: process.cwd(),
        timeoutMs: 45_000,
      })
      expect(result.timedOut).toBe(false)
      expect(result.code).toBe(1)
      expect(result.stderr).toContain('Visit check failed')
    }
    finally {
      await rm(root, { recursive: true, force: true })
    }
  }, 45_000)

  test('updates:recover fails closed on missing store flags without leaking internals', async () => {
    const result = await runCli(['updates:recover', '/nonexistent/store'])
    expect(result.timedOut).toBe(false)
    expect(result.code).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('Runtime update store unavailable')
  }, 45_000)
})

describe('validateRoadmap negative-path checks', () => {
  const validSha = 'a'.repeat(40)
  const validIssues = [
    { key: 'a', url: 'https://example.test/issues/1', blockedBy: [] },
    { key: 'b', url: 'https://example.test/issues/2', blockedBy: ['a'] },
  ]
  const validInventory = {
    upstreams: [{
      revision: validSha,
      entries: [{
        roadmapKey: 'a',
        issue: 'https://example.test/issues/1',
        path: 'src/a.ts',
        source: `https://example.test/blob/${validSha}/src/a.ts`,
        treeSha: validSha,
      }],
    }],
  }

  test('accepts a valid acyclic roadmap and pinned inventory', () => {
    expect(validateRoadmap(validInventory, validIssues, 1)).toEqual({ count: 1, issues: 2 })
  })

  test('rejects duplicate roadmap keys, dependency cycles, missing blockers and unpinned revisions', () => {
    expect(() => validateRoadmap(validInventory, [...validIssues, validIssues[0]!], 1)).toThrow('Duplicate roadmap keys')
    expect(() => validateRoadmap(validInventory, [
      { key: 'a', url: 'https://example.test/issues/1', blockedBy: ['b'] },
      { key: 'b', url: 'https://example.test/issues/2', blockedBy: ['a'] },
    ], 1)).toThrow('Roadmap dependency cycle')
    expect(() => validateRoadmap(validInventory, [
      { key: 'a', url: 'https://example.test/issues/1', blockedBy: ['missing'] },
    ], 1)).toThrow('Missing work item')
    expect(() => validateRoadmap({
      upstreams: [{ revision: 'not-a-sha', entries: validInventory.upstreams[0]!.entries }],
    }, validIssues, 1)).toThrow('Unpinned upstream revision')
    expect(() => validateRoadmap(validInventory, validIssues, 2)).toThrow('documented inventory scope')
  })
})
