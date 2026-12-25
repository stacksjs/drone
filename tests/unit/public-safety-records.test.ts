import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Exported domain functions, actual native Auth/Gate and file SQLite. No physical measurement qualification.
test('native incident source, observation and review records persist atomically under current access', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/records.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native persisted source, explicit observation and append-only review lifecycle')
}, 180000)

test('native observation migrations preserve existing incident data and constraints', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/records-migration.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native access data survives generated observation schema upgrade')
}, 180000)

// One byte-bound stress case exercises the canonical source interface without repeating maximum replay work.
test('canonical source encoding accepts exactly 16 MiB and refuses one additional UTF-8 byte', async () => {
  const { publicSafetyRecordingData } = await import('../../resources/functions/drone/public-safety/evidence')
  // 4093 strings of length4096 plus a final5-byte string encode to exactly16777216 bytes.
  const input = [...Array.from({ length: 4093 }, () => 'a'.repeat(4096)), 'aaaaa']
  expect(new TextEncoder().encode(publicSafetyRecordingData(input)).length).toBe(16777216)
  input[input.length - 1] += 'a'
  expect(() => publicSafetyRecordingData(input)).toThrow('source exceeds 16 MiB')
})

// Query lifecycle instrumentation coordinates real persisted changes after staging, before TX.
test('native staged source and observation checks survive interleavings and shared version races', async () => {
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/records-critical.ts`,
    inheritEnv: true,
    timeoutMs: 165_000,
  })
  expect(timedOut).toBe(false)
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain('PASS native staged-record interleavings and homogeneous mixed mutation races')
}, 180000)
