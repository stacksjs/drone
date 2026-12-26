import { describe, expect, test } from 'bun:test'
import { createOutputWatchdogKernel } from '../../resources/functions/drone/authority/watchdog-core'
import { createSimulatedMultirotorController } from '../../resources/functions/drone/controls/controller'
import { createGnssFaultIsolator } from '../../resources/functions/drone/estimation/gnss-isolation'
import { createDelayedInertialFusion } from '../../resources/functions/drone/estimation/inertial-delayed'
import { createInertialEkf } from '../../resources/functions/drone/estimation/inertial-ekf'
import { initialContactVerification } from '../../resources/functions/drone/navigation/contact'
import { terrainGridHighestDown } from '../../resources/functions/drone/navigation/terrain'
import { createVehicleControllerClock } from '../../resources/functions/drone/vehicles/clock'
import { createAckermannSteering } from '../../resources/functions/drone/vehicles/ground/ackermann'
import { createSubseaController } from '../../resources/functions/drone/vehicles/subsea/controller'

describe('Chunk 2 autonomy safety and math regressions', () => {
  test('Ackermann pure pursuit avoids 0/0 NaN on coincident waypoints at exact lookahead distance', () => {
    const steering = createAckermannSteering()
    const command = steering.step(
      { healthy: true, reason: 'ok', positionM: [0, 0, 0], yawRad: 0, speedMps: 0.5, wheelSpeedMps: 0.5, yawRateRadS: 0, rollRad: 0, pitchRad: 0, onGround: true, slipRatio: 0, wheelSteerRad: 0, reference: '1:0,0,0,0,0', capturedAtMs: 0 } as unknown as Parameters<typeof steering.step>[0],
      0,
      { pathM: [[1.6, 0, 0], [1.6, 0, 0], [5, 0, 0]], stopAtEnd: true },
    )
    expect(Number.isFinite(command.steering)).toBe(true)
    expect(Number.isFinite(command.drive)).toBe(true)
    expect(Number.isFinite(command.brake)).toBe(true)
  })

  test('createSubseaController fails closed without throwing on malformed estimate', () => {
    const controller = createSubseaController()
    const malformed = { nowMs: 1000, enabled: false, estimate: null, measurement: null, mission: { targetM: null, state: 'ready' } } as never
    const out = controller.step(malformed)
    expect(out.inhibited).toBe(true)
    expect(out.actuators).toEqual([0, 0, 0, 0, 0, 0, 0, 0])
  })

  test('createVehicleControllerClock rejects reversed/NaN timestamps without corrupting clock, returns dtS=0 on duplicates, and ignores disabled gaps', () => {
    const clock = createVehicleControllerClock(60)
    expect(clock.step(1000, false)).toEqual({ ok: true, dtS: 0 })
    // Large disabled gap must not trip schedule-gap fault.
    expect(clock.step(5000, false).ok).toBe(true)
    // Duplicate timestamp returns dtS = 0 (no fabricated 1 ms integration).
    expect(clock.step(5000, true)).toEqual({ ok: true, dtS: 0 })
    // Reversed timestamp and NaN must be rejected without overwriting lastNow.
    expect(clock.step(4990, true).ok).toBe(false)
    expect(clock.step(Number.NaN, true).ok).toBe(false)
    // Next normal tick after 5000 still succeeds with exact 20 ms dt.
    expect(clock.step(5020, true)).toEqual({ ok: true, dtS: 0.02 })
    // The first enabled step after a pause integrates one normal tick, not the time spent disabled.
    expect(clock.step(5040, false)).toEqual({ ok: true, dtS: 0 })
    expect(clock.step(9000, true)).toEqual({ ok: true, dtS: 0.02 })
  })

  test('createOutputWatchdogKernel enforces consistent half-open expiry at nowMs === expiresAtMs', () => {
    const kernel = createOutputWatchdogKernel({
      bootId: 1n,
      sessionId: 1n,
      neutral: [0, 0, 0, 0],
      valid: () => true,
      values: () => [1, 1, 1, 1],
    })
    expect(kernel.accept({ version: 1, bootId: 1n, sessionId: 1n, epoch: 0, sequence: 1, issuedAtMs: 100, expiresAtMs: 140 }, 100)).toBe(true)
    // Accepting at exact expiry (140 === expiresAtMs) must trip output-lease-expired just like tick(140).
    expect(kernel.accept({ version: 1, bootId: 1n, sessionId: 1n, epoch: 0, sequence: 2, issuedAtMs: 140, expiresAtMs: 180 }, 140)).toBe(false)
    expect(kernel.snapshot().fault).toBe('output-lease-expired')
  })

  test('createSimulatedMultirotorController rejects non-default rateGainScale on LQR and MPC', () => {
    expect(() => createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', attitudeControl: 'lqr-v1', rateGainScale: 1.5 })).toThrow(RangeError)
    expect(() => createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', attitudeControl: 'mpc-v1', rateGainScale: [1, 1.2, 1] })).toThrow(RangeError)
  })

  const ekfNoise = { gyroDensity: 0.005, accelDensity: 0.05, gyroBiasWalk: 1e-4, accelBiasWalk: 1e-3 }

  test('InertialEkf.predictDelta rejects implied rate/force outside restore() bounds', () => {
    const ekf = createInertialEkf(ekfNoise, {
      atUs: 0,
      positionM: [0, 0, 0],
      velocityMps: [0, 0, 0],
      quaternionWxyz: [1, 0, 0, 0],
      sigma: { positionM: 1, velocityMps: 1, attitudeRad: [0.1, 0.1, 0.1], gyroBiasRadS: 0.01, accelBiasMps2: 0.1 },
    })
    // 1 rad in 1 ms => 1000 rad/s >> 35 rad/s limit.
    const bad = ekf.predictDelta({
      fromUs: 0,
      atUs: 1000,
      increments: 1,
      deltaAngleRad: [1, 0, 0],
      deltaVelocityMps: [0, 0, -0.0098],
      coningRad: 0,
      rotationAndScullingMps: 0,
    })
    expect(bad.accepted).toBe(false)
    expect(bad.reason).toBe('invalid-imu')
  })

  test('GNSS fault isolator requires quaternionWxyz for non-zero lever arm and applies lever arm to consensus', () => {
    const isolator = createGnssFaultIsolator(['r1', 'r2'])
    const sampleA = { positionM: [10, 1, 0] as [number, number, number], velocityMps: [0, 0, 0] as [number, number, number], positionVariance: [0.25, 0.25, 0.25] as [number, number, number], velocityVariance: [0.1, 0.1, 0.1] as [number, number, number], antennaBodyM: [1, 0, 0] as [number, number, number] }
    const sampleB = { positionM: [10, 1, 0] as [number, number, number], velocityMps: [0, 0, 0] as [number, number, number], positionVariance: [0.25, 0.25, 0.25] as [number, number, number], velocityVariance: [0.1, 0.1, 0.1] as [number, number, number], antennaBodyM: [1, 0, 0] as [number, number, number] }
    const failTest = () => ({ accepted: false as const, reason: 'innovation-gate' as const, nis: 99, dof: 6 })
    expect(() => isolator.decide([{ receiverId: 'r1', sample: sampleA }, { receiverId: 'r2', sample: sampleB }], failTest)).toThrow(TypeError)
    // 90 deg yaw: body +x points east (+y in NED), so antenna at [10, 1, 0] corresponds to IMU at [10, 0, 0].
    const yaw90: [number, number, number, number] = [Math.SQRT1_2, 0, 0, Math.SQRT1_2]
    expect(() => isolator.decide([{ receiverId: 'r1', sample: sampleA }, { receiverId: 'r2', sample: sampleB }], failTest, { quaternionWxyz: yaw90 })).toThrow(TypeError)
    let decision = isolator.decide([{ receiverId: 'r1', sample: sampleA }, { receiverId: 'r2', sample: sampleB }], failTest, { quaternionWxyz: yaw90, angularRateRadS: [0, 0, 0] })
    for (let i = 0; i < 4; i++) decision = isolator.decide([{ receiverId: 'r1', sample: sampleA }, { receiverId: 'r2', sample: sampleB }], failTest, { quaternionWxyz: yaw90, angularRateRadS: [0, 0, 0] })
    expect(decision.action).toBe('reinitialize')
    expect(decision.consensus!.positionM[0]).toBeCloseTo(10, 6)
    expect(decision.consensus!.positionM[1]).toBeCloseTo(0, 6)
  })

  test('createDelayedInertialFusion does not inflate EKF prediction/update counters on replay', () => {
    const ekf = createInertialEkf(ekfNoise, {
      atUs: 0,
      positionM: [0, 0, 0],
      velocityMps: [0, 0, 0],
      quaternionWxyz: [1, 0, 0, 0],
      sigma: { positionM: 1, velocityMps: 1, attitudeRad: [0.1, 0.1, 0.1], gyroBiasRadS: 0.01, accelBiasMps2: 0.1 },
    })
    const delayed = createDelayedInertialFusion(ekf)
    for (let i = 1; i <= 10; i++) {
      expect(delayed.imu({ atUs: i * 5000, angularRateRadS: [0, 0, 0], specificForceMps2: [0, 0, -9.80665] }).accepted).toBe(true)
    }
    const fused = delayed.gnss({ positionM: [0, 0, 0], velocityMps: [0, 0, 0], positionVariance: [0.5, 0.5, 0.5], velocityVariance: [0.1, 0.1, 0.1] }, 10000)
    expect(fused.accepted).toBe(true)
    expect(fused.replayedSamples).toBe(8)
    expect(ekf.snapshot().predictions).toBe(10)
    expect(ekf.snapshot().updates.gnss).toBe(1)
  })

  test('terrainGridHighestDown rejects negative radiusM instead of returning Infinity', () => {
    const grid = { kind: 'grid' as const, originM: [0, 0] as [number, number], cellM: 1, rows: 4, columns: 4, downM: new Array<number>(16).fill(0) }
    expect(() => terrainGridHighestDown(grid, [2, 2], -1)).toThrow(RangeError)
  })

  test('initialContactVerification preserves replay protection counters across same session/boot recheck', () => {
    const binding = { occurrenceId: 'occ-1', vehicleId: 'v1', sessionId: '1', bootId: '1', reference: '1:0,0,0,0,0', origin: '{}', padPositionM: [0, 0, 0] as [number, number, number] }
    const first = initialContactVerification(binding, 1000)
    first.lastSequence = 42
    first.lastCapturedAtMs = 1500
    first.lastSignature = '{"seq":42}'
    const recheck = initialContactVerification(binding, 2000, first)
    expect(recheck.lastSequence).toBe(42)
    expect(recheck.lastCapturedAtMs).toBe(1500)
    expect(recheck.lastSignature).toBe('{"seq":42}')
  })
})
