import type { Motors, Wrench } from './model'
import { multirotorModel as model, validVector } from './model'
/** Motors: front-right, rear-right, rear-left, front-left. Reaction-yaw signs +,-,+,-. */
export function quadXWrench(motors: Motors): Wrench {
  if (motors.length !== 4 || !motors.every(n => Number.isFinite(n) && n >= 0 && n <= model.maxMotorThrustN)) throw new RangeError('Invalid simulated motor thrust')
  const [a, b, c, d] = motors
  return { thrustN: a + b + c + d, torqueNm: [model.armProjectionM * (-a - b + c + d), model.armProjectionM * (a - b - c + d), model.reactionTorqueM * (a - b + c - d)] }
}
export function allocateQuadX(wrench: Wrench, previous: Motors, dtS: number, enabled = true) {
  if (!enabled) return { motorsN: [0, 0, 0, 0] as Motors, achieved: quadXWrench([0, 0, 0, 0]), limited: false }
  quadXWrench(previous)
  if (!Number.isFinite(wrench.thrustN) || !validVector(wrench.torqueNm) || !Number.isFinite(dtS) || dtS <= 0 || dtS > 0.1) throw new RangeError('Invalid allocation input or interval')
  const t = wrench.thrustN / 4, r = wrench.torqueNm[0] / (4 * model.armProjectionM), p = wrench.torqueNm[1] / (4 * model.armProjectionM), y = wrench.torqueNm[2] / (4 * model.reactionTorqueM)
  const raw = [t - r + p + y, t - r - p - y, t + r - p + y, t + r + p - y]
  const motorsN = raw.map((n, i) => Math.max(0, Math.min(model.maxMotorThrustN, Math.max(previous[i]! - model.motorSlewNPerS * dtS, Math.min(previous[i]! + model.motorSlewNPerS * dtS, n))))) as Motors
  return { motorsN, achieved: quadXWrench(motorsN), limited: motorsN.some((n, i) => Math.abs(n - raw[i]!) > 1e-9) }
}

export interface PriorityAllocation {
  motorsN: Motors
  achieved: Wrench
  limited: boolean
  /** Fractions of the requested roll/pitch and yaw torque delivered, and the collective shift per motor. */
  rollPitchScale: number
  yawScale: number
  collectiveShiftN: number
  /** True when no common collective fits the slew windows, so the motors were clipped one by one. */
  clipped: boolean
}

/**
 * Prioritized quad-X allocation inside each motor's thrust and slew window. Roll and pitch torque keep
 * their direction and are scaled first, then the collective moves as little as possible, and yaw gets
 * what remains without disturbing either. Per-motor clipping can instead turn a yaw demand into an
 * unrequested roll or pitch torque. If the previous motors are so far apart that no common collective
 * fits the slew windows, it falls back to clipping and says so.
 */
export function allocateQuadXPriority(wrench: Wrench, previous: Motors, dtS: number, enabled = true): PriorityAllocation {
  if (!enabled) return { motorsN: [0, 0, 0, 0], achieved: quadXWrench([0, 0, 0, 0]), limited: false, rollPitchScale: 0, yawScale: 0, collectiveShiftN: 0, clipped: false }
  quadXWrench(previous)
  if (!Number.isFinite(wrench.thrustN) || !validVector(wrench.torqueNm) || !Number.isFinite(dtS) || dtS <= 0 || dtS > 0.1) throw new RangeError('Invalid allocation input or interval')
  const t = wrench.thrustN / 4, r = wrench.torqueNm[0] / (4 * model.armProjectionM), p = wrench.torqueNm[1] / (4 * model.armProjectionM), y = wrench.torqueNm[2] / (4 * model.reactionTorqueM)
  const rp0 = -r + p, rp1 = -r - p, rp2 = r - p, rp3 = r + p
  const step = model.motorSlewNPerS * dtS, maxN = model.maxMotorThrustN
  const lo0 = Math.max(0, previous[0] - step), lo1 = Math.max(0, previous[1] - step), lo2 = Math.max(0, previous[2] - step), lo3 = Math.max(0, previous[3] - step)
  const hi0 = Math.min(maxN, previous[0] + step), hi1 = Math.min(maxN, previous[1] + step), hi2 = Math.min(maxN, previous[2] + step), hi3 = Math.min(maxN, previous[3] + step)
  // Feasible roll/pitch scales a: a common collective c exists with lo_i <= c + a rp_i <= hi_i.
  let aLow = -Infinity, aHigh = Infinity, feasible = true
  const checkPair = (rpi: number, rpj: number, loi: number, hij: number) => {
    const slope = rpj - rpi, room = hij - loi
    if (Math.abs(slope) < 1e-12) { if (room < -1e-12) feasible = false }
    else if (slope > 0) { const ratio = room / slope; if (ratio < aHigh) aHigh = ratio }
    else { const ratio = room / slope; if (ratio > aLow) aLow = ratio }
  }
  checkPair(rp0, rp0, lo0, hi0); checkPair(rp0, rp1, lo0, hi1); checkPair(rp0, rp2, lo0, hi2); checkPair(rp0, rp3, lo0, hi3)
  checkPair(rp1, rp0, lo1, hi0); checkPair(rp1, rp1, lo1, hi1); checkPair(rp1, rp2, lo1, hi2); checkPair(rp1, rp3, lo1, hi3)
  checkPair(rp2, rp0, lo2, hi0); checkPair(rp2, rp1, lo2, hi1); checkPair(rp2, rp2, lo2, hi2); checkPair(rp2, rp3, lo2, hi3)
  checkPair(rp3, rp0, lo3, hi0); checkPair(rp3, rp1, lo3, hi1); checkPair(rp3, rp2, lo3, hi2); checkPair(rp3, rp3, lo3, hi3)
  if (!feasible || aLow > aHigh + 1e-12 || aLow > 1 + 1e-12 || aHigh < -1e-12) {
    const clipped = allocateQuadX(wrench, previous, dtS)
    return { ...clipped, rollPitchScale: Number.NaN, yawScale: Number.NaN, collectiveShiftN: Number.NaN, clipped: true }
  }
  const a = Math.min(1, Math.max(0, aLow, Math.min(1, aHigh)))
  const cLow = Math.max(lo0 - a * rp0, lo1 - a * rp1, lo2 - a * rp2, lo3 - a * rp3)
  const cHigh = Math.min(hi0 - a * rp0, hi1 - a * rp1, hi2 - a * rp2, hi3 - a * rp3)
  const c = Math.max(cLow, Math.min(cHigh, t))
  const b0 = c + a * rp0, b1 = c + a * rp1, b2 = c + a * rp2, b3 = c + a * rp3
  let b = 1
  if (y > 1e-12) {
    b = Math.min(b, (hi0 - b0) / y, (b1 - lo1) / y, (hi2 - b2) / y, (b3 - lo3) / y)
  }
  else if (y < -1e-12) {
    const negY = -y
    b = Math.min(b, (b0 - lo0) / negY, (hi1 - b1) / negY, (b2 - lo2) / negY, (hi3 - b3) / negY)
  }
  b = Math.max(0, b)
  const motorsN: Motors = [
    Math.max(lo0, Math.min(hi0, b0 + b * y)),
    Math.max(lo1, Math.min(hi1, b1 - b * y)),
    Math.max(lo2, Math.min(hi2, b2 + b * y)),
    Math.max(lo3, Math.min(hi3, b3 - b * y)),
  ]
  const limited = Math.abs(a - 1) > 1e-9 || Math.abs(b - 1) > 1e-9 || Math.abs(c - t) > 1e-9
  return { motorsN, achieved: quadXWrench(motorsN), limited, rollPitchScale: a, yawScale: b, collectiveShiftN: c - t, clipped: false }
}
