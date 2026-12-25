import { expect, test } from 'bun:test'
import { runIsolatedBun } from '../helpers/spawn-isolated'

async function runFixture(name: 'content-deadline' | 'content-deadline-http', nativeRoutes = false): Promise<string> {
  const { code, stdout, stderr } = await runIsolatedBun({
    prefix: 'drone-incident-access-content-deadline-',
    script: `${import.meta.dir}/../fixtures/public-safety-access/${name}.ts`,
    inheritEnv: true,
    env: { INCIDENT_NATIVE_ROUTES: String(nativeRoutes) },
    timeoutMs: 165_000,
  })
  expect(code, `${stdout}\n${stderr}`).toBe(0)
  return stdout
}

test('incident content does not escape its deadline through actual native COMMIT release', async () => {
  expect(await runFixture('content-deadline')).toContain('PASS actual incident content refuses release after native COMMIT crosses retention')
}, 180_000)

for (const nativeRoutes of [false, true]) {
  test(`incident content does not escape through late HTTP middleware nativeRoutes=${nativeRoutes}`, async () => {
    expect(await runFixture('content-deadline-http', nativeRoutes)).toContain(`PASS actual9 content HTTP middleware deadline crossings nativeRoutes=${nativeRoutes}`)
  }, 180_000)
}
