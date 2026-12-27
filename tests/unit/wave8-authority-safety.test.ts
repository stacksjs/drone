import { describe, expect, test } from 'bun:test'
import sensorFixture from '../fixtures/sensors/bench-v1.json'
import { createOutputWatchdogKernel } from '../../resources/functions/drone/authority/watchdog-core'
import { createCarrierTraffic } from '../../resources/functions/drone/cargo/traffic'
import { terrainGridHighestDown } from '../../resources/functions/drone/navigation/terrain'
import { commandFrame, encodeRuntimeFrame } from '../../resources/functions/drone/runtime/protocol'
import { decide, defaultLimits } from '../../resources/functions/drone/safety'
import { inspectSensorCapture } from '../../resources/functions/drone/sensors/capture'
import { decodeSensorFrame } from '../../resources/functions/drone/sensors/protocol'
import { parseSensorDataset } from '../../resources/functions/drone/sensors/replay'
import { createVehicleMeasurementQualifier } from '../../resources/functions/drone/vehicles/measurements'

describe('Wave 8 Chunk 1 authority, safety, measurements and runtime guards', () => {
  test('output watchdog revoke advances minimum accepted epoch and rejects same-epoch frames', () => {
    const base = { version: 1 as const, bootId: 55n, sessionId: 123n, epoch: 2, issuedAtMs: 100, expiresAtMs: 160, values: [5, 5] }
    const watchdog = createOutputWatchdogKernel<typeof base & { sequence: number }>({
      bootId: 55n,
      sessionId: 123n,
      neutral: [0, 0],
      valid: () => true,
      values: f => f.values,
    })
    expect(watchdog.accept({ ...base, sequence: 1 }, 100)).toBe(true)
    expect(watchdog.snapshot().values).toEqual([5, 5])
    watchdog.revoke()
    expect(watchdog.snapshot().values).toEqual([0, 0])
    expect(watchdog.accept({ ...base, sequence: 2, issuedAtMs: 120, expiresAtMs: 180 }, 120)).toBe(false)
    expect(watchdog.snapshot().fault).toBe('invalid-output-frame')
    expect(watchdog.snapshot().values).toEqual([0, 0])
  })

  test('vehicle measurement qualifier rejects in-place mutation of previously returned measurement', () => {
    const qualifier = createVehicleMeasurementQualifier('vtol')
    const sample = {
      version: 1 as const,
      evidence: 'modeled-vehicle-sensors' as const,
      vehicle: 'vtol' as const,
      sequence: 1,
      reference: '55:0,0,0,0,0',
      capturedAtMs: 100,
      receivedAtMs: 140,
      values: { onSurface: true, stopped: true },
    }
    const first = qualifier.qualify(sample, 160, '55:0,0,0,0,0')!
    first.values.onSurface = false
    expect(() => qualifier.qualify({ ...sample, values: { onSurface: false, stopped: true } }, 160, '55:0,0,0,0,0')).toThrow('Replayed vehicle measurement')
    expect(qualifier.qualify(sample, 160, '55:0,0,0,0,0')!.values.onSurface).toBe(true)
  })

  test('safety decide enforces target accuracyMeters margin on separation checks', () => {
    const telemetry = {
      position: { north: -7, east: 0, down: -12 },
      velocity: { north: 0, east: 0, down: 0 },
      mode: 'guided' as const,
      armed: true,
      positionHealthy: true,
      batteryPercent: 90,
      receivedAtMs: 1000,
    }
    const target = {
      id: 'pilot',
      position: { north: 0, east: 0, down: 0 },
      headingRadians: 0,
      confidence: 1,
      accuracyMeters: 3,
      receivedAtMs: 1000,
    }
    const result = decide({
      telemetry,
      target,
      targetId: 'pilot',
      enabled: true,
      nowMs: 1000,
      limits: defaultLimits,
      behavior: { name: 'stay', velocity: () => ({ north: 0, east: 0, down: 0 }) },
    })
    expect(result).toEqual({ kind: 'hold', reason: 'Minimum target separation reached' })
  })

  test('terrainGridHighestDown validates grid and query point', () => {
    expect(() => terrainGridHighestDown({ kind: 'grid', originM: [0, 0], cellM: 0, rows: 2, columns: 2, downM: [0, 0, 0, 0] }, [0, 0], 1)).toThrow(RangeError)
    expect(() => terrainGridHighestDown({ kind: 'grid', originM: [0, 0], cellM: 1, rows: 2, columns: 2, downM: [0, 0, 0, 0] }, [Number.NaN, 0], 0.5)).toThrow(RangeError)
  })

  test('inspectSensorCapture rejects non-status DR command frames when counting runtimeFrames', () => {
    const dataset = parseSensorDataset(sensorFixture)
    const imuRecord = dataset.records.find(r => decodeSensorFrame(Uint8Array.fromHex(r.hex)).kind === 'imu')!
    const badRuntime = encodeRuntimeFrame(commandFrame('hello', 1, 0n, 42n))
    const goodSensor = Uint8Array.fromHex(imuRecord.hex)
    const combined = new Uint8Array(badRuntime.length + goodSensor.length)
    combined.set(badRuntime, 0)
    combined.set(goodSensor, badRuntime.length)
    const report = inspectSensorCapture(combined)
    expect(report.runtimeFrames).toBe(0)
    expect(report.counts.imu).toBe(1)
  })

  test('held carrier does not resume into a conflicting leg whose target remains inside the path', () => {
    const traffic = createCarrierTraffic({ ownId: 'b', otherId: 'a', protectedM: 1.5 })
    expect(traffic.decide({ nowMs: 1000, positionM: [0, -5, -1], velocityMps: [0, 0, 0], targetM: [0, 5, -1], positionSigmaM: 0, missionState: 'running', enRoute: true })).toBe('pause')
    // Other carrier shifts its leg to overlap both own position [0, -5] and own target [0, 5].
    traffic.ingest({ version: 1, evidence: 'modeled-carrier-report-v1', carrierId: 'a', reference: '1:0', sequence: 1, capturedAtMs: 1040, positionM: [0, -6, -1], velocityMps: [0, 1, 0], targetM: [0, 6, -1], positionSigmaM: 0, finished: false }, 1040)
    expect(traffic.decide({ nowMs: 1040, positionM: [0, -5, -1], velocityMps: [0, 0, 0], targetM: [0, 5, -1], positionSigmaM: 0, missionState: 'paused', enRoute: true })).toBeUndefined()
  })
})
