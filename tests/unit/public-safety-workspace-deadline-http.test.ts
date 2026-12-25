import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

for (const nativeRoutes of [false, true]) {
  for (const crossing of ['snapshot-commit', 'snapshot-middleware', 'stream-pull', 'mutation-commit']) {
    test(`actual workspace ${crossing} expiry nativeRoutes=${nativeRoutes}`, async () => {
      const { code, stdout, stderr } = await runIsolatedBun({
        prefix: 'drone-incident-access-',
        script: `${import.meta.dir}/../fixtures/public-safety-access/workspace-deadline-http.ts`,
        inheritEnv: true,
        env: {
          INCIDENT_NATIVE_ROUTES: String(nativeRoutes),
          WORKSPACE_DEADLINE_CASE: crossing,
        },
        timeoutMs: 30_000,
      })
      expect(code, `${stdout}\n${stderr}`).toBe(0)
      expect(stdout).toContain(`PASS actual workspace ${crossing} expiry nativeRoutes=${nativeRoutes}`)
    }, 35_000)
  }
}
