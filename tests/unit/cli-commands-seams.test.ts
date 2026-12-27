import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { startFlightRecording } from '../../resources/functions/drone/openfarming/recorder'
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

  test('W9-14.11: openfarming:connect and openfarming:send exercise real loopback HTTP responses', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cli-openfarming-loopback-'))
    let checkIns = 0
    let tracksPosted = 0
    const server = Bun.serve({
      hostname: '127.0.0.1',
      port: 0,
      fetch(req) {
        const url = new URL(req.url)
        if (req.method === 'POST' && url.pathname === '/api/drones/check-in') {
          checkIns++
          return Response.json({ status: checkIns === 1 ? 'pending' : 'connected' })
        }
        if (req.method === 'POST' && url.pathname === '/api/drones/flights/42/track') {
          tracksPosted++
          return Response.json({ ok: true })
        }
        return new Response('Not found', { status: 404 })
      },
    })
    try {
      const keyPath = join(dir, 'drone.key')
      const recordingsDir = join(dir, 'recordings')
      let nowMs = 1000
      const recorder = startFlightRecording({
        root: recordingsDir,
        missionId: 42,
        origin: { latitudeDeg: 37.5, longitudeDeg: -122.1, ellipsoidHeightM: 0 },
        nowMs: () => nowMs,
      })
      recorder.telemetry({
        position: { north: 10, east: 5, down: -25 },
        velocity: { north: 0, east: 0, down: 0 },
        batteryPercent: 85,
        armed: true,
        mode: 'auto',
        receivedAtMs: nowMs,
        positionHealthy: false,
      })
      nowMs = 2500
      recorder.telemetry({
        position: { north: 12, east: 6, down: -25 },
        velocity: { north: 0, east: 0, down: 0 },
        batteryPercent: 84,
        armed: true,
        mode: 'auto',
        receivedAtMs: nowMs,
        positionHealthy: false,
      })
      recorder.finish()
      const baseUrl = `http://127.0.0.1:${server.port}`

      // First connect returns pending -> exit code 2 with setup code guidance
      const pending = await runCli([
        'openfarming:connect', keyPath,
        '--serial', 'x500-loopback',
        '--model', 'X500',
        '--battery', '85',
        '--code', 'ABCDEFGH',
        '--url', baseUrl,
      ])
      expect(pending.timedOut).toBe(false)
      expect(pending.code, pending.stderr).toBe(2)
      expect(pending.stdout).toContain('ABCDEFGH')

      // Second connect returns connected -> exit code 0
      const connected = await runCli([
        'openfarming:connect', keyPath,
        '--serial', 'x500-loopback',
        '--model', 'X500',
        '--battery', '85',
        '--code', 'ABCDEFGH',
        '--url', baseUrl,
      ])
      expect(connected.timedOut).toBe(false)
      expect(connected.code, connected.stderr).toBe(0)
      expect(connected.stdout.trim()).toBe('Connected')

      // openfarming:send posts the finished flight track to the loopback server and deletes it on 200 OK
      const sent = await runCli(['openfarming:send', keyPath, recordingsDir, '--url', baseUrl])
      expect(sent.timedOut).toBe(false)
      expect(sent.code, sent.stderr).toBe(0)
      expect(tracksPosted).toBe(1)
      expect(JSON.parse(sent.stdout)).toMatchObject({ sent: [42], waiting: [], dropped: [], stopped: null })
    }
    finally {
      server.stop(true)
      rmSync(dir, { recursive: true, force: true })
    }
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
