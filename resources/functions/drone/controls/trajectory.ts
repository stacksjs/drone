/**
 * Rest-to-rest jerk-limited (double S) motion along one coordinate.
 *
 * Seven phases: jerk up, constant acceleration, jerk down, cruise, then the mirror image. Each limit
 * is reached only when the distance allows it, so short moves skip cruise or constant acceleration.
 * The construction follows the double S profile of Biagiotti and Melchiorri, "Trajectory Planning for
 * Automatic Machines and Robots", Springer 2008, section 3.4, for zero boundary velocity and
 * acceleration. Position is continuous through its second derivative; jerk is piecewise constant.
 */
export interface JerkLimits {
  speed: number
  acceleration: number
  jerk: number
}

export interface MotionSample {
  position: number
  velocity: number
  acceleration: number
  jerk: number
}

export interface JerkLimitedMove {
  distance: number
  durationS: number
  /** Jerk time, constant-acceleration time and cruise time. */
  phasesS: { jerk: number, constantAcceleration: number, cruise: number }
  peak: { speed: number, acceleration: number }
  sample(tS: number): MotionSample
}

const positive = (n: number) => Number.isFinite(n) && n > 0 && n < 1e6

export function planJerkLimitedMove(distance: number, limits: JerkLimits): JerkLimitedMove {
  if (!Number.isFinite(distance) || Math.abs(distance) > 1e6 || !limits || !positive(limits.speed) || !positive(limits.acceleration) || !positive(limits.jerk)) {
    throw new RangeError('Invalid jerk-limited move')
  }
  const sign = distance < 0 ? -1 : 1, h = Math.abs(distance), { speed, acceleration, jerk } = limits
  let peakAcceleration = Math.min(acceleration, Math.sqrt(speed * jerk))
  let tj = peakAcceleration / jerk, tc = Math.max(0, speed / peakAcceleration - tj), cruise = 0
  // Distance covered while accelerating to full speed and back down again.
  const ramp = speed * (2 * tj + tc)
  if (h >= ramp) {
    cruise = Math.max(0, (h - ramp) / speed)
  }
  else {
    // Full speed is not reached. Try the acceleration limit with a shorter constant phase.
    tj = acceleration / jerk
    tc = (-3 * tj + Math.sqrt(tj * tj + 4 * h / acceleration)) / 2
    peakAcceleration = acceleration
    if (!(tc >= 0) || acceleration * acceleration > speed * jerk) {
      // Not even the acceleration limit: a pure jerk profile, h = 2 j tj^3.
      tj = Math.cbrt(h / (2 * jerk))
      tc = 0
      peakAcceleration = jerk * tj
    }
    else tc = Math.max(0, tc)
  }
  const peakSpeed = peakAcceleration * (tj + tc)
  // Phase durations and jerks; boundary states are integrated exactly from them.
  const phases: [number, number][] = [[tj, jerk], [tc, 0], [tj, -jerk], [cruise, 0], [tj, -jerk], [tc, 0], [tj, jerk]]
  const starts: { t: number, p: number, v: number, a: number }[] = []
  let t = 0, p = 0, v = 0, a = 0
  for (const [duration, j] of phases) {
    starts.push({ t, p, v, a })
    p += v * duration + a * duration ** 2 / 2 + j * duration ** 3 / 6
    v += a * duration + j * duration ** 2 / 2
    a += j * duration
    t += duration
  }
  const durationS = t
  return {
    distance,
    durationS,
    phasesS: { jerk: tj, constantAcceleration: tc, cruise },
    peak: { speed: peakSpeed, acceleration: peakAcceleration },
    sample(tS: number): MotionSample {
      if (!Number.isFinite(tS)) throw new RangeError('Invalid trajectory time')
      if (tS <= 0) return { position: 0, velocity: 0, acceleration: 0, jerk: 0 }
      if (tS >= durationS) return { position: distance, velocity: 0, acceleration: 0, jerk: 0 }
      let index = phases.length - 1
      while (index > 0 && starts[index]!.t > tS) index--
      const s = starts[index]!, j = phases[index]![1], d = tS - s.t
      return {
        position: sign * (s.p + s.v * d + s.a * d * d / 2 + j * d ** 3 / 6),
        velocity: sign * (s.v + s.a * d + j * d * d / 2),
        acceleration: sign * (s.a + j * d),
        jerk: sign * j,
      }
    },
  }
}
