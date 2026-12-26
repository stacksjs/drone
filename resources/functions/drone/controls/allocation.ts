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
  const rp = [-r + p, -r - p, r - p, r + p], yaw = [y, -y, y, -y]
  const step = model.motorSlewNPerS * dtS
  const lo = previous.map(n => Math.max(0, n - step)), hi = previous.map(n => Math.min(model.maxMotorThrustN, n + step))
  // Feasible roll/pitch scales a: a common collective c exists with lo_i <= c + a rp_i <= hi_i.
  let aLow = -Infinity, aHigh = Infinity, feasible = true
  for (let i = 0; i < 4; i++) {
    for (let j = 0; j < 4; j++) {
      const slope = rp[j]! - rp[i]!, room = hi[j]! - lo[i]!
      if (Math.abs(slope) < 1e-12) { if (room < -1e-12) feasible = false }
      else if (slope > 0) aHigh = Math.min(aHigh, room / slope)
      else aLow = Math.max(aLow, room / slope)
    }
  }
  if (!feasible || aLow > aHigh + 1e-12 || aLow > 1 + 1e-12 || aHigh < -1e-12) {
    const clipped = allocateQuadX(wrench, previous, dtS)
    return { ...clipped, rollPitchScale: Number.NaN, yawScale: Number.NaN, collectiveShiftN: Number.NaN, clipped: true }
  }
  const a = Math.min(1, Math.max(0, aLow, Math.min(1, aHigh)))
  const cLow = Math.max(...lo.map((n, i) => n - a * rp[i]!)), cHigh = Math.min(...hi.map((n, i) => n - a * rp[i]!))
  const c = Math.max(cLow, Math.min(cHigh, t))
  let b = 1
  for (let i = 0; i < 4; i++) {
    const base = c + a * rp[i]!
    if (yaw[i]! > 1e-12) b = Math.min(b, (hi[i]! - base) / yaw[i]!)
    else if (yaw[i]! < -1e-12) b = Math.min(b, (base - lo[i]!) / -yaw[i]!)
  }
  b = Math.max(0, b)
  const motorsN = rp.map((n, i) => Math.max(lo[i]!, Math.min(hi[i]!, c + a * n + b * yaw[i]!))) as Motors
  const limited = Math.abs(a - 1) > 1e-9 || Math.abs(b - 1) > 1e-9 || Math.abs(c - t) > 1e-9
  return { motorsN, achieved: quadXWrench(motorsN), limited, rollPitchScale: a, yawScale: b, collectiveShiftN: c - t, clipped: false }
}
