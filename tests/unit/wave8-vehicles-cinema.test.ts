import { describe, expect, test } from 'bun:test'
import { createCameraCommandLink, frameToTimecode, timecodeFps, timecodeToFrame } from '../../resources/functions/drone/cinema/camera-commands'
import { createTecs } from '../../resources/functions/drone/vehicles/air/tecs'
import { collectiveForThrustInDescent } from '../../resources/functions/drone/vehicles/helicopter/controller'
import { ccpm120Swashplate, createSwashplateServos } from '../../resources/functions/drone/vehicles/helicopter/swashplate'

describe('Wave 8 Chunk 6: vehicles and cinema', () => {
  test('W8-6.4: TECS pitch feedforward does not double nose-down command during underspeed', () => {
    const base = { dtS: 0.02, heightM: 20, climbRateMps: 0, airspeedMps: 8, climbDemandMps: 0, airspeedDemandMps: 13, minimumAirspeedMps: 8, gravityMps2: 9.80665, trimPitchRad: 0.05 }
    const out = createTecs().step(base)
    expect(out.speedWeight).toBe(2)
    // With accelerationDemand = 1 m/s^2, unweighted feedforward is -1/g ~= -0.102 rad (not -2/g ~= -0.204 rad),
    // so pitch does not immediately slam into minimumPitchRad (-0.14) before damping/integral act.
    expect(out.pitchRad).toBeGreaterThan(-0.14)
    expect(out.pitchRad).toBeLessThan(base.trimPitchRad)
  })

  test('W8-6.7 & W8-6.9: helicopter descent collective validates finite inputs and swashplate updates achieved flags on slew limit', () => {
    expect(() => collectiveForThrustInDescent(Number.NaN, 150, 0, 0)).toThrow(RangeError)
    expect(() => collectiveForThrustInDescent(40, 0, 0, 0)).toThrow(RangeError)

    const servos = createSwashplateServos({ ...ccpm120Swashplate, servoRateRadS: 1 })
    const first = servos.step([0, 0, 0], 0)
    expect(first.rateLimited).toBe(false)
    // Large jump in 10 ms (max step 0.01 rad) triggers slew limiting and updates collectiveClamped/cyclicScale
    const limited = servos.step([0.1, 0.1, 0], 10)
    expect(limited.rateLimited).toBe(true)
    expect(limited.collectiveClamped).toBe(true)
    expect(limited.cyclicScale).toBeLessThan(1)
  })

  test('W8-6.13, W8-6.14 & W8-6.15: cinema drop-frame timecode validation, frame rate guards and clock-rate uncertainty scaling', () => {
    expect(() => frameToTimecode(0, 0 as never)).toThrow(RangeError)
    expect(() => frameToTimecode(0, Number.NaN as never)).toThrow(RangeError)
    expect(() => timecodeToFrame('00:00:00:00', 29 as never)).toThrow(RangeError)
    expect(() => timecodeFps(0 as never)).toThrow(RangeError)

    const link = createCameraCommandLink()
    const c1 = link.send('trigger-still', 0)
    expect(link.acknowledge({ sequence: c1.sequence, cameraClockUs: 1000, captureTimecode: '00:01:00;00' }, 10)).toBe('unknown')
    expect(link.acknowledge({ sequence: c1.sequence, cameraClockUs: 1000, captureTimecode: '00:01:00;01' }, 10)).toBe('unknown')
    expect(link.acknowledge({ sequence: c1.sequence, cameraClockUs: 1000, captureTimecode: '00:00:00;30' }, 10)).toBe('unknown')
    // Valid tenth-minute drop-frame ;00 is accepted
    expect(link.acknowledge({ sequence: c1.sequence, cameraClockUs: 1000, captureTimecode: '00:10:00;00' }, 10)).toBe('accepted')

    // Rate scaling in vehicleTimeOf uncertaintyMs
    const link2 = createCameraCommandLink({ ackDeadlineMs: 150, maxAttempts: 4, clockSamples: 16, clockFastFraction: 1, minimumDriftSpanMs: 1000 })
    const s1 = link2.send('time-sync', 0)
    link2.acknowledge({ sequence: s1.sequence, cameraClockUs: 20_000 }, 20)
    const s2 = link2.send('time-sync', 2000)
    link2.acknowledge({ sequence: s2.sequence, cameraClockUs: 4_020_000 }, 2020) // rate = 2.0
    const map = link2.clockMap()!
    const mapped = link2.vehicleTimeOf(2_020_000)!
    expect(map.rate).toBeCloseTo(2, 6)
    expect(mapped.uncertaintyMs).toBeCloseTo(map.uncertaintyMs / map.rate, 9)
  })
})
