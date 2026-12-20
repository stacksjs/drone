import type { CameraPathLimits, CameraPathShape } from '../../resources/functions/drone/cinema/path'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'
import { expect, test } from 'bun:test'
import { planCameraPath } from '../../resources/functions/drone/cinema/path'
import { planJerkLimitedMove } from '../../resources/functions/drone/controls/trajectory'

test('a long move cruises at full speed with the closed-form double S duration', () => {
  const move = planJerkLimitedMove(10, { speed: 2, acceleration: 1, jerk: 2 })
  // tj = a/j = 0.5, constant acceleration v/a - tj = 1.5, cruise (h - v (2 tj + tc)) / v = 2.5.
  expect(move.phasesS).toEqual({ jerk: 0.5, constantAcceleration: 1.5, cruise: 2.5 })
  expect(move.durationS).toBeCloseTo(7.5, 12)
  expect(move.peak).toEqual({ speed: 2, acceleration: 1 })
})

test('short moves drop cruise, then constant acceleration, and every case stays within its limits', () => {
  const short = planJerkLimitedMove(1, { speed: 2, acceleration: 1, jerk: 2 })
  expect(short.phasesS.cruise).toBe(0)
  expect(short.phasesS.constantAcceleration).toBeCloseTo((-1.5 + Math.sqrt(0.25 + 4)) / 2, 12)
  const tiny = planJerkLimitedMove(0.2, { speed: 2, acceleration: 1, jerk: 2 })
  expect(tiny.phasesS.constantAcceleration).toBe(0)
  expect(tiny.phasesS.jerk).toBeCloseTo(Math.cbrt(0.2 / 4), 12)
  // A high acceleration limit that the speed and jerk limits never let it reach.
  const capped = planJerkLimitedMove(-5, { speed: 1, acceleration: 3, jerk: 1 })
  expect(capped.peak).toEqual({ speed: 1, acceleration: 1 })
  for (const [move, limits] of [[short, [2, 1, 2]], [tiny, [2, 1, 2]], [capped, [1, 3, 1]]] as const) {
    const end = move.sample(move.durationS)
    expect([end.position, end.velocity, end.acceleration]).toEqual([move.distance, 0, 0])
    expect(move.sample(0)).toEqual({ position: 0, velocity: 0, acceleration: 0, jerk: 0 })
    for (let t = 0; t <= move.durationS; t += 1e-3) {
      const s = move.sample(t)
      expect(Math.abs(s.velocity)).toBeLessThanOrEqual(limits[0] + 1e-12)
      expect(Math.abs(s.acceleration)).toBeLessThanOrEqual(limits[1] + 1e-12)
      expect(Math.abs(s.jerk)).toBeLessThanOrEqual(limits[2])
      expect(Math.sign(s.velocity) * Math.sign(move.distance)).toBeGreaterThanOrEqual(0)
    }
  }
})

test('position, velocity and acceleration are continuous and are each other\'s derivatives', () => {
  const move = planJerkLimitedMove(7, { speed: 1.5, acceleration: 0.8, jerk: 1.2 })
  const { jerk: tj, constantAcceleration: tc, cruise } = move.phasesS
  const boundaries = [tj, tj + tc, 2 * tj + tc, 2 * tj + tc + cruise, 3 * tj + tc + cruise, 3 * tj + 2 * tc + cruise]
  for (const b of boundaries) {
    const left = move.sample(b - 1e-9), right = move.sample(b + 1e-9)
    expect(Math.abs(left.position - right.position)).toBeLessThan(1e-8)
    expect(Math.abs(left.velocity - right.velocity)).toBeLessThan(1e-8)
    expect(Math.abs(left.acceleration - right.acceleration)).toBeLessThan(1e-8)
  }
  const e = 1e-6
  for (let t = 0.013; t < move.durationS; t += 0.071) {
    if (boundaries.some(b => Math.abs(b - t) < 2 * e)) continue
    const a = move.sample(t - e), b = move.sample(t + e), m = move.sample(t)
    expect((b.position - a.position) / (2 * e)).toBeCloseTo(m.velocity, 6)
    expect((b.velocity - a.velocity) / (2 * e)).toBeCloseTo(m.acceleration, 6)
    expect((b.acceleration - a.acceleration) / (2 * e)).toBeCloseTo(m.jerk, 5)
  }
  const zero = planJerkLimitedMove(0, { speed: 1, acceleration: 1, jerk: 1 })
  expect(zero.durationS).toBe(0)
  expect(() => planJerkLimitedMove(1, { speed: 0, acceleration: 1, jerk: 1 })).toThrow()
  expect(() => planJerkLimitedMove(Number.NaN, { speed: 1, acceleration: 1, jerk: 1 })).toThrow()
})

const limits: CameraPathLimits = { speedMps: 3, accelerationMps2: 1.5, jerkMps3: 2, gimbalRateRadS: 0.6, gimbalAccelerationRadS2: 1.5, minimumRangeM: 5 }

/** Finite-difference checks of the reported derivatives and POI pointing, away from jerk switches. */
function checkSamples(shape: CameraPathShape, poi: SensorVector) {
  const plan = planCameraPath(shape, poi, limits)
  if (!plan.feasible) throw new Error(plan.reason)
  for (const key of ['speedMps', 'accelerationMps2', 'jerkMps3'] as const) expect(plan.peaks[key]).toBeLessThanOrEqual(limits[key] * (1 + 1e-9))
  expect(plan.peaks.gimbalRateRadS).toBeLessThanOrEqual(limits.gimbalRateRadS)
  expect(plan.peaks.gimbalAccelerationRadS2).toBeLessThanOrEqual(limits.gimbalAccelerationRadS2)
  const e = 1e-5
  for (let t = 0.05; t < plan.durationS - 0.05; t += 0.29) {
    const a = plan.sample(t - e), b = plan.sample(t + e), m = plan.sample(t)
    for (let i = 0; i < 3; i++) {
      expect((b.positionM[i]! - a.positionM[i]!) / (2 * e)).toBeCloseTo(m.velocityMps[i]!, 5)
      expect((b.velocityMps[i]! - a.velocityMps[i]!) / (2 * e)).toBeCloseTo(m.accelerationMps2[i]!, 5)
    }
    // Along-path jerk is piecewise constant; skip a sample that straddles a switch.
    if (plan.alongPath.sample(t - e).jerk === plan.alongPath.sample(t + e).jerk) {
      for (let i = 0; i < 3; i++) expect((b.accelerationMps2[i]! - a.accelerationMps2[i]!) / (2 * e)).toBeCloseTo(m.jerkMps3[i]!, 4)
    }
    const yaw = Math.atan2(Math.sin(b.gimbal.yawRad - a.gimbal.yawRad), Math.cos(b.gimbal.yawRad - a.gimbal.yawRad)) / (2 * e)
    expect(yaw).toBeCloseTo(m.gimbal.yawRateRadS, 5)
    expect((b.gimbal.pitchRad - a.gimbal.pitchRad) / (2 * e)).toBeCloseTo(m.gimbal.pitchRateRadS, 5)
    // The optical axis from yaw and pitch (up positive) passes through the POI.
    const axis = [Math.cos(m.gimbal.pitchRad) * Math.cos(m.gimbal.yawRad), Math.cos(m.gimbal.pitchRad) * Math.sin(m.gimbal.yawRad), -Math.sin(m.gimbal.pitchRad)]
    const toPoi = poi.map((n, i) => n - m.positionM[i]!), range = Math.hypot(...toPoi)
    axis.forEach((n, i) => expect(n).toBeCloseTo(toPoi[i]! / range, 12))
  }
  return plan
}

test('a dolly past a POI starts and ends at rest on its segment and tracks the POI', () => {
  const plan = checkSamples({ kind: 'dolly', fromM: [0, -20, -5], toM: [0, 20, -5] }, [12, 0, 0])
  expect(plan.attempts).toBe(1)
  expect(plan.lengthM).toBeCloseTo(40, 12)
  expect(plan.sample(0).positionM).toEqual([0, -20, -5])
  expect(plan.sample(plan.durationS).positionM.map(n => Number(n.toFixed(12)))).toEqual([0, 20, -5])
  // Peak yaw rate at the closest approach is v / horizontal range.
  expect(plan.peaks.gimbalRateRadS).toBeCloseTo(3 / 12, 3)
  const close = planCameraPath({ kind: 'dolly', fromM: [0, -20, -5], toM: [0, 20, -5] }, [3, 0, -5], limits)
  expect(close).toMatchObject({ feasible: false, reason: 'poi-too-close' })
})

test('orbits slow down until curvature acceleration and jerk fit the declared limits', () => {
  const wide = checkSamples({ kind: 'orbit', centerM: [0, 0, -6], radiusM: 15, startRad: 0, sweepRad: Math.PI }, [0, 0, -1])
  const tight = checkSamples({ kind: 'orbit', centerM: [0, 0, -6], radiusM: 6, startRad: 0, sweepRad: -1.5 * Math.PI }, [0, 0, 0])
  expect(wide.attempts).toBeGreaterThan(1)
  expect(tight.attempts).toBeGreaterThan(wide.attempts)
  expect(tight.peaks.speedMps).toBeLessThan(wide.peaks.speedMps)
  for (const [plan, radius] of [[wide, 15], [tight, 6]] as const) {
    for (let t = 0; t <= plan.durationS; t += 0.5) {
      const s = plan.sample(t)
      expect(Math.hypot(s.positionM[0], s.positionM[1])).toBeCloseTo(radius, 9)
      expect(s.positionM[2]).toBe(-6)
      // A centred POI keeps the gimbal pitch fixed while yaw follows the orbit.
      expect(s.gimbal.pitchRateRadS).toBeCloseTo(0, 12)
    }
  }
  // Negative sweep runs clockwise seen from above: east first from north.
  expect(tight.sample(1).positionM[1]).toBeLessThan(0)
})

test('impossible limits and malformed paths are refused, not approximated', () => {
  const slow = planCameraPath({ kind: 'dolly', fromM: [0, -200, -5], toM: [0, 200, -5] }, [12, 0, 0], { ...limits, gimbalRateRadS: 1e-4 })
  expect(slow).toMatchObject({ feasible: false, reason: 'limits-not-met' })
  expect(() => planCameraPath({ kind: 'dolly', fromM: [0, 0, 0], toM: [0, 0, 0] }, [1, 0, 0], limits)).toThrow()
  expect(() => planCameraPath({ kind: 'orbit', centerM: [0, 0, 0], radiusM: -1, startRad: 0, sweepRad: 1 }, [1, 0, 0], limits)).toThrow()
  expect(() => planCameraPath({ kind: 'dolly', fromM: [0, 0, 0], toM: [1, 0, 0] }, [1, 0, 0], { ...limits, jerkMps3: Number.NaN })).toThrow()
})
