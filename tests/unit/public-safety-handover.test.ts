import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

test('native incident coordination handover preserves atomic responsibility and bounded context', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/handover.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native recipient-bound coordination handover')
}, 180000)

test('native handover rejects stale authority, corrupted sources and conflicting decisions', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/handover-critical.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native staged source change refuses handover without authority effects')
}, 180000)

test('native handover release respects actual COMMIT expiry and historical lifecycle', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/handover-lifecycle.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS new decision withholds content after actual COMMIT crosses offer expiry; historical receipt remains available')
  expect(stdout).toContain('PASS expired pending offers expose no actionable briefing or source-bound receipt')
}, 180000)

test('native handover coordinator corruption fails closed', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/handover-coordinator-integrity.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native coordinator corruption fails closed and transfer preserves exactly one active coordinator')
}, 180000)
