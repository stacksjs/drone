import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Public workspace reads use genuine native Auth/Gates and disposable file SQLite.
// They do not qualify wire streaming, browser rendering or physical observation.
test('native workspace composes one current bounded incident view under real authority', async () => {
  const result = await runIsolatedBun({
    prefix: 'drone-incident-access-workspace-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/workspace.ts`,
    timeoutMs: 90_000,
  })
  expect(result.timedOut).toBe(false)
  expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0)
  expect(result.stdout).toContain('PASS native workspace coherent bounded selected-source and viewer projection')
}, 120000)

for (const [fixture, title, marker] of [
  ['workspace-context', 'native workspace preserves independent sources, cutoffs, roster and current staging authority', 'PASS native workspace context, source staging, authority and byte bounds'],
  ['workspace-updates', 'native workspace refresh hints follow actual commit and never rollback or replay', 'PASS native workspace after-COMMIT hints, rollback, exact replay and replay-buffer refusal'],
  ['workspace-deadline', 'native workspace checks actual post-COMMIT token, incident and pending-offer deadlines', 'PASS native workspace actual token, incident and offer COMMIT expiry'],
] as const) {
  test(title, async () => {
    const result = await runIsolatedBun({
      prefix: 'drone-incident-access-workspace-',
      script: `${import.meta.dir}/../fixtures/public-safety-access/${fixture}.ts`,
      timeoutMs: 90_000,
    })
    expect(result.timedOut).toBe(false)
    expect(result.code, `${result.stdout}\n${result.stderr}`).toBe(0)
    expect(result.stdout).toContain(marker)
  }, 120000)
}
