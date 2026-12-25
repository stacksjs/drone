import { describe, expect, test } from 'bun:test'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import type { Telemetry } from '../../resources/functions/drone/types'
import type { LiveStatus } from '../../resources/functions/drone/x500/watch'
import { explainOpenError, formatTelemetryLine } from '../../resources/functions/drone/x500/watch'
import { reapPidGroup, runBoundedProcess } from '../helpers/spawn-isolated'

function baseSample(overrides: Partial<Telemetry> = {}): Telemetry {
  return {
    armed: false,
    mode: 'manual',
    batteryPercent: 84,
    position: { north: 1.5, east: -2.25, down: -5 },
    velocity: { north: 0.3, east: 0.4, down: 0 },
    positionHealthy: true,
    receivedAtMs: 5000,
    ...overrides,
  }
}

function baseLive(overrides: Partial<LiveStatus> = {}): LiveStatus {
  return {
    bytes: 0,
    decodedFrames: 0,
    heartbeats: 0,
    genericVehicleHeartbeats: 0,
    otherVehicleHeartbeats: 0,
    otherAutopilotHeartbeats: 0,
    otherSourceHeartbeats: 0,
    batteries: 0,
    knownBatteries: 0,
    positions: 0,
    heartbeatAgeMs: null,
    batteryAgeMs: null,
    positionAgeMs: null,
    ...overrides,
  }
}

describe('x500:watch formatting and open-error explanations', () => {
  test('formatTelemetryLine covers UDP waiting, live and stale branches', () => {
    expect(formatTelemetryLine(baseSample({ receivedAtMs: Number.NaN, batteryPercent: -1 }), 5500))
      .toContain('[WAITING] DISARMED | mode=manual | batt=n/a')
    expect(formatTelemetryLine(baseSample({ armed: true, receivedAtMs: 5200 }), 5500))
      .toContain('[LIVE] ARMED | mode=manual | batt=84% | N=1.50m E=-2.25m D=-5.00m | v=0.50m/s | age=300ms')
    expect(formatTelemetryLine(baseSample({ receivedAtMs: 1000 }), 5500))
      .toContain('[STALE] DISARMED | mode=manual | batt=84%')
  })

  test('formatTelemetryLine covers all serial live-status mismatch, waiting, bench-live and stale branches', () => {
    expect(formatTelemetryLine(baseSample(), 5500, baseLive({ genericVehicleHeartbeats: 2 })))
      .toContain('[MISMATCH] generic vehicle type 0 (2x)')
    expect(formatTelemetryLine(baseSample(), 5500, baseLive({ otherAutopilotHeartbeats: 3 })))
      .toContain('[MISMATCH] other autopilot firmware (3x)')
    expect(formatTelemetryLine(baseSample(), 5500, baseLive({ otherSourceHeartbeats: 1 })))
      .toContain('[MISMATCH] other MAVLink sys/comp ID (1x)')
    expect(formatTelemetryLine(baseSample(), 5500, baseLive({ bytes: 42, decodedFrames: 0 })))
      .toContain('[WAITING] 42 bytes, 0 decoded frames')
    expect(formatTelemetryLine(baseSample(), 5500, baseLive({ bytes: 0, decodedFrames: 0 })))
      .toContain('[WAITING] 0 bytes received, 0 heartbeats')
    expect(formatTelemetryLine(baseSample({ receivedAtMs: Number.NaN }), 5500, baseLive({ heartbeats: 4, heartbeatAgeMs: 120, batteries: 1, knownBatteries: 0, positions: 0 })))
      .toContain('[BENCH LIVE] DISARMED | mode=manual | batt=n/a (USB/no pack) | pos=waiting (indoors/no EKF lock) | HB=4 (120ms)')
    expect(formatTelemetryLine(baseSample({ receivedAtMs: 5300 }), 5500, baseLive({ heartbeats: 5, heartbeatAgeMs: 90, batteries: 2, knownBatteries: 2, positions: 3 })))
      .toContain('[LIVE] DISARMED | mode=manual | batt=84% | N=1.50m E=-2.25m D=-5.00m v=0.50m/s | HB=5 (90ms)')
    expect(formatTelemetryLine(baseSample({ receivedAtMs: 1000 }), 5500, baseLive({ heartbeats: 5, heartbeatAgeMs: 2500 })))
      .toContain('[STALE] DISARMED | mode=manual | batt=waiting | pos=waiting (indoors/no EKF lock) | HB=5 (2500ms)')
  })

  test('explainOpenError maps EACCES, ENOENT, EBUSY and plain errors cleanly', () => {
    const mk = (code: string, message: string) => Object.assign(new Error(message), { code })
    expect(explainOpenError(mk('EACCES', 'open failed'))).toContain('dialout group')
    expect(explainOpenError(new Error('Permission denied on /dev/ttyACM0'))).toContain('dialout group')
    expect(explainOpenError(mk('ENOENT', 'no device'))).toContain('./buddy x500:doctor')
    expect(explainOpenError(mk('EBUSY', 'device busy'))).toContain('ModemManager')
    expect(explainOpenError(new Error('generic failure'))).toBe('generic failure')
  })
})

describe('x500:watch CLI flag validation and loopback UDP --port --json', () => {
  const cli = (args: string[]) => runBoundedProcess(
    process.execPath,
    ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'x500:watch', ...args],
    { timeoutMs: 15_000 },
  )

  test('rejects invalid driver, conflicting serial/port, invalid baud, and invalid UDP port', async () => {
    for (const [args, expected] of [
      [['--driver', 'unknown', '--port', '0'], 'Select --driver px4 or ardupilot'],
      [['--serial', '/dev/ttyACM0', '--port', '14551'], 'Select either --serial or --port, not both'],
      [['--serial', '/dev/ttyACM0', '--baud', 'fast'], 'Invalid serial baud rate'],
      [['--port', '70000'], 'Invalid loopback UDP port'],
    ] as const) {
      const res = await cli([...args])
      expect(res.timedOut).toBe(false)
      expect(res.code).toBe(1)
      expect(res.stderr).toContain(expected)
    }
  })

  test('streams JSON telemetry on loopback UDP --port 0 --json and exits cleanly on SIGTERM', async () => {
    const child = spawn(
      process.execPath,
      ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'x500:watch', '--driver', 'px4', '--port', '0', '--json'],
      { detached: true, stdio: ['ignore', 'pipe', 'pipe'] },
    )
    const lines = createInterface({ input: child.stdout })
    const iter = lines[Symbol.asyncIterator]()
    const stderrChunks: string[] = []
    child.stderr.on('data', chunk => stderrChunks.push(String(chunk)))
    const closed = new Promise<number | null>(resolve => child.once('close', code => resolve(code)))
    const timer = setTimeout(() => reapPidGroup(child.pid, 'SIGKILL'), 10_000)
    try {
      const first = await iter.next()
      expect(first.done).toBe(false)
      const parsed = JSON.parse(first.value as string) as Telemetry
      expect(parsed.armed).toBe(false)
      expect(parsed.batteryPercent).toBe(-1)
      reapPidGroup(child.pid, 'SIGTERM')
      const code = await closed
      expect(code).toBe(0)
      expect(stderrChunks.join('')).toBe('')
    }
    finally {
      clearTimeout(timer)
      lines.close()
      reapPidGroup(child.pid, 'SIGKILL')
      await closed
    }
  }, 15_000)
})
