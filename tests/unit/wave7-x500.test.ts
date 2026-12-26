import { describe, expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runX500BenchCheck } from '../../resources/functions/drone/x500/bench-check'
import { estimateX500Budget } from '../../resources/functions/drone/x500/budget'
import { runX500Doctor } from '../../resources/functions/drone/x500/doctor'
import { resetX500ReadinessCache, x500ReadinessAsyncResponse } from '../../resources/functions/drone/x500/http'
import { formatPiSystemdUnit, formatX500UdevRules } from '../../resources/functions/drone/x500/px4-profile'
import { reviewSerialReceipt } from '../../resources/functions/drone/x500/receipt-review'
import { formatTelemetryLine } from '../../resources/functions/drone/x500/watch'

describe('Wave 7 Chunk 4 X500 readiness, udev, systemd, bench-check and budget hardening', () => {
  test('formatPiSystemdUnit doubles literal $ in bunPath and formatX500UdevRules includes USB-level ignore rules', () => {
    const unit = formatPiSystemdUnit({ bunPath: '/opt/my$dir/bin/bun' })
    expect(unit).toContain('/opt/my$$dir/bin/bun')
    const rules = formatX500UdevRules()
    expect(rules).toContain('SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="3185", ENV{ID_MM_DEVICE_IGNORE}="1"')
    expect(rules).toContain('SUBSYSTEM=="tty", ATTRS{idVendor}=="3185"')
  })

  test('runX500Doctor catches envInspection errors instead of throwing', () => {
    const report = runX500Doctor({
      probes: {
        platform: 'linux',
        arch: 'arm64',
        kernel: '6.12.0',
        bunVersion: '1.4.4',
        uid: 1000,
        hostname: 'pi5',
        groups: () => ['dialout', 'video'],
        readText: () => null,
        readBytes: () => null,
        fileExists: () => false,
        freeBytes: () => 20 * 1024 ** 3,
        runCommand: () => ({ ok: false, stdout: '', stderr: '' }),
        cameraPython: '/usr/bin/python3',
        cameraPythonError: null,
        envInspection: () => { throw new Error('.env must not be a symbolic link') },
        usbDiscovery: () => ({
          kind: 'x500-usb-discovery-v1',
          platform: 'linux',
          supported: true,
          devices: [],
          controllers: [],
          usbUartAdapters: [],
          uniqueController: null,
          ambiguous: false,
          duplicateSerialZero: false,
          modemManagerActive: false,
          dialoutMember: true,
          warnings: [],
        }),
      },
    })
    const envCheck = report.checks.find(c => c.id === 'env-file')
    expect(envCheck?.status).toBe('fail')
    expect(envCheck?.summary).toContain('symbolic link')
  })

  test('x500ReadinessAsyncResponse isolates generation across resetCache and options.fresh', async () => {
    const prevToken = process.env.DRONE_CAMERA_TOKEN
    const token = 'wave7-x500-readiness-race-token-1234567890abcdef'
    process.env.DRONE_CAMERA_TOKEN = token
    const makeReport = (overall: 'ready' | 'action-required') => ({
      kind: 'x500-doctor-v1' as const,
      overall,
      host: { platform: 'linux', arch: 'arm64', kernel: '6.6.0', bunVersion: '1.4.4', isPi5: true, boardModel: 'Raspberry Pi 5' },
      counts: { pass: overall === 'ready' ? 1 : 0, warn: 0, fail: overall === 'ready' ? 0 : 1, skip: 0 },
      checks: [],
      nextSteps: [],
      usb: { kind: 'x500-usb-discovery-v1' as const, platform: 'linux', supported: true, devices: [], controllers: [], usbUartAdapters: [], uniqueController: null, ambiguous: false, duplicateSerialZero: false, modemManagerActive: false, dialoutMember: true, warnings: [] },
      physicalFlightEnabled: false as const,
    })
    try {
      let releaseFirst!: () => void
      const req = () => new Request('http://localhost/api/x500/readiness', { headers: { Authorization: `Bearer ${token}` } })
      const p1 = x500ReadinessAsyncResponse(req(), {
        resetCache: true,
        now: () => 1000,
        probe: () => new Promise(resolve => { releaseFirst = () => resolve(makeReport('action-required')) }),
      })
      const r2 = await x500ReadinessAsyncResponse(req(), {
        fresh: true,
        now: () => 1010,
        probe: async () => makeReport('ready'),
      })
      expect((await r2.json() as { overall: string }).overall).toBe('ready')
      // Settling older probe p1 must not overwrite the newer cached 'ready' payload.
      releaseFirst()
      await p1
      const r3 = await x500ReadinessAsyncResponse(req(), {
        now: () => 1020,
        probe: async () => { throw new Error('should use cache') },
      })
      expect((await r3.json() as { overall: string }).overall).toBe('ready')
    }
    finally {
      resetX500ReadinessCache()
      if (prevToken === undefined) delete process.env.DRONE_CAMERA_TOKEN
      else process.env.DRONE_CAMERA_TOKEN = prevToken
    }
  })

  test('runX500BenchCheck flags standalone GPS CSV cleanly instead of misrouting to .params', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'drone-x500-gps-'))
    try {
      const gpsFile = join(dir, 'log1_vehicle_gps_position_0.csv')
      writeFileSync(gpsFile, 'timestamp,lat,lon\n1000,0,0\n')
      const report = await runX500BenchCheck(gpsFile)
      expect(report.mode).toBe('single-file')
      expect(report.overall).toBe('review')
      expect(report.items[0]?.title).toContain('Unpaired GPS')
    }
    finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('reviewSerialReceipt and formatTelemetryLine surface otherVehicleHeartbeats', () => {
    const reviewed = reviewSerialReceipt({
      kind: 'serial-receipt-v1',
      driver: 'px4',
      baud: 115200,
      durationMs: 2000,
      reason: 'stopped',
      settingsRestored: true,
      input: { bytes: 500, decodedFrames: 10, otherVehicleHeartbeats: 5 },
      heartbeat: { count: 0 },
      sysStatus: { count: 0 },
      knownBattery: { count: 0 },
      localPositionNed: { count: 0 },
      unknownBatteryCount: 0,
      jointFreshness: { firstFreshMs: null, freshMs: 0, recoveredGaps: 0, longestRecoveredGapMs: 0 },
      positionTiming: { maxLagGrowthMs: 0 },
    })
    expect(reviewed.findings.some(f => f.message.includes('non-quadrotor MAV_TYPE'))).toBe(true)
    const line = formatTelemetryLine(
      { armed: false, mode: 'unknown', batteryPercent: -1, positionHealthy: false, position: { north: 0, east: 0, down: 0 }, velocity: { north: 0, east: 0, down: 0 }, receivedAtMs: Number.NaN },
      1000,
      { heartbeats: 0, batteries: 0, knownBatteries: 0, positions: 0, bytes: 200, decodedFrames: 4, genericVehicleHeartbeats: 0, otherVehicleHeartbeats: 3, otherAutopilotHeartbeats: 0, otherSourceHeartbeats: 0, heartbeatAgeMs: null },
    )
    expect(line).toContain('non-quadrotor MAV_TYPE')
  })

  test('estimateX500Budget scales maximum static thrust down on 2S packs', () => {
    const b4s = estimateX500Budget({ batteryCells: 4 })
    const b2s = estimateX500Budget({ batteryCells: 2 })
    expect(b2s.propulsion.maxTotalThrustGrams).toBeLessThan(b4s.propulsion.maxTotalThrustGrams * 0.4)
    expect(b2s.propulsion.thrustToWeight).toBeLessThan(b4s.propulsion.thrustToWeight)
  })
})
