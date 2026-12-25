import { describe, expect, test } from 'bun:test'
import { runBoundedProcess } from '../helpers/spawn-isolated'

const runCli = (args: string[]) => runBoundedProcess(
  process.execPath,
  ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args],
  { timeoutMs: 25_000 },
)

describe('CLI command seams for previously uncovered app/Commands', () => {
  test('cargo:crossing executes nominal crossing summary and rejects unknown scenario', async () => {
    const ok = await runCli(['cargo:crossing', '--scenario', 'nominal'])
    expect(ok.timedOut).toBe(false)
    expect(ok.code).toBe(0)
    expect(JSON.parse(ok.stdout).physicalFlightEnabled).toBe(false)

    const bad = await runCli(['cargo:crossing', '--scenario', 'not-a-real-scenario'])
    expect(bad.timedOut).toBe(false)
    expect(bad.code).toBe(1)
    expect(bad.stderr.length).toBeGreaterThan(0)
  }, 45_000)

  test('runtime:build and farming:workspace reject invalid option combinations cleanly', async () => {
    const badTarget = await runCli(['runtime:build', '--target', 'mars'])
    expect(badTarget.timedOut).toBe(false)
    expect(badTarget.code).toBe(1)
    expect(badTarget.stderr).toContain('Target must be host or pico2')

    const badWorkspace = await runCli(['farming:workspace', '--demo', '--observer'])
    expect(badWorkspace.timedOut).toBe(false)
    expect(badWorkspace.code).toBe(1)
    expect(badWorkspace.stderr).toContain('Choose either --demo or --observer.')
  }, 45_000)

  test('openfarming:connect and openfarming:send validate flags and missing key files cleanly', async () => {
    const badSerial = await runCli(['openfarming:connect', '/nonexistent/key', '--serial', 'bad serial!', '--model', 'X500', '--battery', '80'])
    expect(badSerial.code).toBe(1)
    expect(badSerial.stderr).toContain('--serial')

    const badBattery = await runCli(['openfarming:connect', '/nonexistent/key', '--serial', 'x500-1', '--model', 'X500', '--battery', '150'])
    expect(badBattery.code).toBe(1)
    expect(badBattery.stderr).toContain('--battery')

    const badSend = await runCli(['openfarming:send', '/nonexistent/key', '/nonexistent/recordings'])
    expect(badSend.code).toBe(1)
    expect(badSend.stderr.length).toBeGreaterThan(0)
  }, 45_000)

  test('runtime:inspect and sensors:inspect reject missing capture files with exit code 1', async () => {
    for (const args of [
      ['runtime:inspect', '/nonexistent/runtime-capture.bin'],
      ['sensors:inspect', '/nonexistent/sensors-capture.bin'],
    ]) {
      const res = await runCli(args)
      expect(res.timedOut).toBe(false)
      expect(res.code).toBe(1)
      expect(res.stderr.length).toBeGreaterThan(0)
    }
  }, 45_000)

  test('farming and mapping CLI commands fail closed on invalid arguments or missing files', async () => {
    const cases: string[][] = [
      ['farming:fence-photos', '/nonexistent/route', '/nonexistent/campaign', 'not-a-timestamp', '/nonexistent/out'],
      ['farming:partner-summary', '/nonexistent/debriefs'],
      ['farming:roots', '/nonexistent/plan.json', '/nonexistent/out'],
      ['mapping:archive-visit', '/nonexistent/visit', '/nonexistent/out'],
      ['mapping:bench-survey', '/nonexistent/schedule.json', '0'.repeat(64), '/nonexistent/out'],
      ['mapping:capture-slot', '/nonexistent/schedule.json', '0'.repeat(64), '1', '1'],
      ['mapping:prepare-captures', '/nonexistent/lens.json', '1', '2', '/nonexistent/out'],
      ['mapping:prepare-survey', '/nonexistent/settings.json', '/nonexistent/field.geojson', '/nonexistent/lens.json', '/nonexistent/out'],
      ['mapping:verify-bench', '/nonexistent/schedule.json', '0'.repeat(64), '/nonexistent/dir', '0'.repeat(64)],
      ['mapping:verify-visit', '/nonexistent/dir', '0'.repeat(64), '--schedule', '/nonexistent/schedule.json'],
    ]
    for (const args of cases) {
      const res = await runCli(args)
      expect(res.timedOut).toBe(false)
      expect(res.code, args.join(' ')).toBe(1)
      expect(res.stderr.length, args.join(' ')).toBeGreaterThan(0)
    }
  }, 90_000)
})
