import { describe, expect, it } from 'bun:test'
import { createController } from '../../resources/functions/drone/controller'
import { recommendRateGainScale } from '../../resources/functions/drone/controls/identification'
import { createGnssFaultIsolator } from '../../resources/functions/drone/estimation/gnss-isolation'
import { createInertialEkf } from '../../resources/functions/drone/estimation/inertial-ekf'
import { createSelectedTargetGuard } from '../../resources/functions/drone/navigation/follow-campaign'
import type { Behavior, Decision, FlightAdapter, Target, Telemetry } from '../../resources/functions/drone/types'

describe('Wave 4 Chunk 4 controller, guard and estimation hardening', () => {
  it('clears a poisoned future-dated target so valid pre-tick targets are accepted on the next tick', () => {
    let telemetry: Telemetry = {
      armed: true,
      mode: 'guided',
      batteryPercent: 80,
      positionHealthy: true,
      position: { north: -20, east: 0, down: -12 },
      velocity: { north: 0, east: 0, down: 0 },
      receivedAtMs: 100,
    }
    const decisions: Decision[] = []
    const adapter: FlightAdapter = {
      kind: 'sitl',
      read: () => telemetry,
      send: d => decisions.push(d),
      close: () => {},
    }
    const behavior: Behavior = { name: 'test', velocity: () => ({ north: 0.5, east: 0, down: 0 }) }
    const controller = createController(adapter, behavior, { targetId: 'person-1' })
    controller.enable(100, 2000)

    const mkTarget = (at: number): Target => ({
      id: 'person-1',
      position: { north: 0, east: 0, down: 0 },
      headingRadians: 0,
      confidence: 0.95,
      accuracyMeters: 0.5,
      receivedAtMs: at,
    })

    // Poison with a far-future target timestamp
    controller.setTarget(mkTarget(999_999))
    const rejected = controller.tick(120)
    expect(rejected.kind).toBe('hold')

    // Subsequent valid target at t=140 must not remain locked out
    telemetry = { ...telemetry, receivedAtMs: 140 }
    controller.setTarget(mkTarget(140))
    const recovered = controller.tick(140)
    expect(recovered.kind).toBe('velocity')
  })

  it('validates GNSS fault isolator policy and prevents isolated receivers from rejoining without voters', () => {
    expect(() => createGnssFaultIsolator(['a', 'b'], { pairGate: 0, isolateAfter: 3, rejoinAfter: 5, reinitializeAfter: 5 })).toThrow(RangeError)
    expect(() => createGnssFaultIsolator(['a', 'b'], { pairGate: 16, isolateAfter: 0, rejoinAfter: 5, reinitializeAfter: 5 })).toThrow(RangeError)

    const isolator = createGnssFaultIsolator(['a', 'b'], { pairGate: 16.266, isolateAfter: 1, rejoinAfter: 2, reinitializeAfter: 5 })
    const good = { positionM: [0, 0, 0] as [number, number, number], velocityMps: [0, 0, 0] as [number, number, number], positionVariance: [1, 1, 1] as [number, number, number], velocityVariance: [1, 1, 1] as [number, number, number] }
    const spoofed = { ...good, positionM: [50, 0, 0] as [number, number, number] }

    // Isolate 'b'
    isolator.decide([{ receiverId: 'a', sample: good }, { receiverId: 'b', sample: spoofed }], s => (s === good ? { accepted: true, nis: 0, dof: 6 } : { accepted: false, reason: 'innovation-gate', nis: 50, dof: 6 }))
    expect(isolator.isolated()).toEqual(['b'])

    // With no active voters ('a' fails or absent), 'b' passing alone must NOT accumulate clean epochs and rejoin
    for (let i = 0; i < 5; i++) {
      isolator.decide([{ receiverId: 'b', sample: good }], () => ({ accepted: true, nis: 0, dof: 6 }))
    }
    expect(isolator.isolated()).toEqual(['b'])
  })

  it('fails closed in recommendRateGainScale on NaN rSquared and rejects invalid nominalInertiaKgM2', () => {
    const nanFits = [
      { inertiaKgM2: 0.02, dampingNms: 0.01, biasNm: 0, samples: 50, rSquared: Number.NaN },
      { inertiaKgM2: 0.02, dampingNms: 0.01, biasNm: 0, samples: 50, rSquared: 0.95 },
      { inertiaKgM2: 0.04, dampingNms: 0.01, biasNm: 0, samples: 50, rSquared: 0.95 },
    ]
    expect(recommendRateGainScale(nanFits, [0.02, 0.02, 0.04])).toEqual({ refused: 'axis-0-fit-quality' })
    expect(() => recommendRateGainScale(nanFits, [0, 0.02, 0.04])).toThrow(RangeError)
    expect(() => recommendRateGainScale(nanFits, [Number.NaN, 0.02, 0.04])).toThrow(RangeError)
  })

  it('validates selected target guard policy, detects vertical jumps, and latches selected-track-jump', () => {
    expect(() => createSelectedTargetGuard({ ambiguityM: 0, maxSpeedMps: 2, noiseM: 0.3 })).toThrow(RangeError)
    const guard = createSelectedTargetGuard()
    expect(() => guard.select('   ')).toThrow(TypeError)
    guard.select('person-a')

    expect(guard.admit([{ id: 'person-a', positionM: [0, 0, 0], capturedAtMs: 100 }]).reason).toBe('admitted')
    // Vertical jump of 5 m in 100 ms exceeds maxSpeedMps * 0.1 + noiseM = 0.5 m
    const jumped = guard.admit([{ id: 'person-a', positionM: [0, 0, -5], capturedAtMs: 200 }])
    expect(jumped.track).toBeNull()
    expect(jumped.reason).toBe('selected-track-jump')
    expect(guard.latched).toBe('selected-track-jump')
    // Remains latched on subsequent clean report until explicit reselection
    expect(guard.admit([{ id: 'person-a', positionM: [0, 0, 0], capturedAtMs: 300 }]).reason).toBe('selected-track-jump')
  })

  it('does not increment updates.rejected on an already-faulted inertial EKF', () => {
    const ekf = createInertialEkf(
      { gyroDensity: 0.01, accelDensity: 0.1, gyroBiasWalk: 0.001, accelBiasWalk: 0.01 },
      {
        atUs: 0,
        positionM: [0, 0, 0],
        velocityMps: [0, 0, 0],
        quaternionWxyz: [1, 0, 0, 0],
        sigma: { positionM: 1, velocityMps: 1, attitudeRad: [0.1, 0.1, 0.1], gyroBiasRadS: 0.01, accelBiasMps2: 0.1 },
      },
    )
    // Fault the filter via invalid IMU prediction
    expect(ekf.predict({ atUs: 10_000, angularRateRadS: [Number.NaN, 0, 0], specificForceMps2: [0, 0, -9.8] }).accepted).toBe(false)
    const beforeRejected = ekf.snapshot().updates.rejected
    expect(ekf.correctHeading({ yawRad: Number.NaN, variance: 0.1 })).toMatchObject({ accepted: false, reason: 'filter-invalid' })
    expect(ekf.correctGnss({ positionM: [Number.NaN, 0, 0], velocityMps: [0, 0, 0], positionVariance: [1, 1, 1], velocityVariance: [1, 1, 1] })).toMatchObject({ accepted: false, reason: 'filter-invalid' })
    expect(ekf.correctMagnetometer({ fieldBodyGauss: [Number.NaN, 0, 0], sigmaGauss: 0.1, referenceNedGauss: [0.2, 0, 0.4] })).toMatchObject({ accepted: false, reason: 'filter-invalid' })
    expect(ekf.correctBarometer({ heightM: Number.NaN, variance: 1 })).toMatchObject({ accepted: false, reason: 'filter-invalid' })
    expect(ekf.snapshot().updates.rejected).toBe(beforeRejected)
  })
})
