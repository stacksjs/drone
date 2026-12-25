import { expect, test } from 'bun:test'
import { loadavg } from 'node:os'
import { runIsolatedBun } from '../helpers/spawn-isolated'

// Actual native loopback routes catch Auth, Gates, CSRF, bounded bodies and response release.
// Disposable SQLite does not qualify production identity providers, operators or physical outputs.
async function qualify(fixture: string, nativeRoutes: boolean, crossing?: string) {
  const started = performance.now()
  const { code, stdout, stderr, timedOut } = await runIsolatedBun({
    prefix: 'drone-incident-access-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/${fixture}.ts`,
    inheritEnv: true,
    env: {
      INCIDENT_NATIVE_ROUTES: String(nativeRoutes),
      ...(crossing ? { HANDOVER_DEADLINE_CASE: crossing } : {}),
    },
    timeoutMs: crossing ? 85_000 : 55_000,
  })
  expect(code, `${fixture}/${crossing ?? 'wire'} timedOut=${timedOut}, elapsedMs=${Math.round(performance.now() - started)}, hostLoad=${loadavg().join(',')}\n${stdout}\n${stderr}`).toBe(0)
  expect(stdout).toContain(crossing ? `PASS actual handover ${crossing} offer expiry nativeRoutes=${nativeRoutes}` : `PASS native incident handover HTTP nativeRoutes=${nativeRoutes}`)
}

for (const nativeRoutes of [false, true]) {
  test(`native incident handover HTTP with nativeRoutes=${nativeRoutes}`, () => qualify('handover-http', nativeRoutes), 60_000)
  test(`native handover offer expiry HTTP with nativeRoutes=${nativeRoutes}`, async () => {
    // Each child owns a different native database. Await every child even when
    // another case fails, so no timed qualification outlives its parent test.
    const results = await Promise.allSettled(['offer-commit', 'decision-commit', 'offer-middleware', 'decision-middleware', 'pending-middleware'].map(crossing => qualify('handover-deadline-http', nativeRoutes, crossing)))
    for (const result of results) if (result.status === 'rejected') throw result.reason
  }, 90_000)
}
