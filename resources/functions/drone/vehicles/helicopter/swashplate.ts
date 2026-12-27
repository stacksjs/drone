/**
 * Swashplate allocation for a single main rotor: blade pitch commands to swashplate servos and back.
 *
 * Servo outputs are in blade pitch equivalent radians, the pitch a blade would take if the swashplate
 * point above that servo sat at the blade's azimuth. Azimuth is measured from the nose toward the right
 * side, viewed from above. The swashplate height at azimuth psi is
 * collective - cyclicForward cos(psi - phase) - cyclicRight sin(psi - phase), so a forward cyclic lowers
 * the front of the plate. `phaseRad` is the mechanical phase advance of the head.
 */
export interface SwashplateProfile {
  name: string
  /** Servo azimuths from the nose toward the right side, radians. Three, not collinear. */
  servoAzimuthsRad: readonly [number, number, number]
  phaseRad: number
  /** Servo throw in blade pitch equivalent radians. */
  servoLimitsRad: readonly [number, number]
  /** Servo slew limit in blade pitch equivalent radians per second, or null for none. */
  servoRateRadS: number | null
}

/** Declared eCCPM 120 degree head: aileron servos either side of the nose, elevator servo behind. */
export const ccpm120Swashplate: SwashplateProfile = Object.freeze({
  name: 'ccpm-120-v1',
  servoAzimuthsRad: Object.freeze([-Math.PI / 3, Math.PI / 3, Math.PI] as const),
  phaseRad: 0,
  // The blade pitch ranges plus the full cyclic, so the retained commands never reach a stop.
  servoLimitsRad: Object.freeze([-0.2, 0.37] as const),
  servoRateRadS: 2,
})

export type SwashplateCommand = readonly [collective: number, cyclicForward: number, cyclicRight: number]
export interface SwashplateAllocation {
  servosRad: [number, number, number]
  /** The blade pitch commands the servos actually produce. */
  achieved: [number, number, number]
  /** Fraction of the cyclic kept to stay inside the servo throw; 1 when unconstrained. */
  cyclicScale: number
  collectiveClamped: boolean
  rateLimited: boolean
}

function validate(profile: SwashplateProfile) {
  const [a, b, c] = profile.servoAzimuthsRad, [low, high] = profile.servoLimitsRad
  if (![a, b, c, profile.phaseRad, low, high].every(Number.isFinite) || !(low < high)) throw new RangeError('Invalid swashplate profile')
  if (profile.servoRateRadS !== null && !(Number.isFinite(profile.servoRateRadS) && profile.servoRateRadS > 0)) throw new RangeError('Invalid swashplate servo rate')
  // The 3x3 mixing matrix must be invertible: the servos must not lie on one diameter.
  if (Math.abs(determinant(mixingMatrix(profile))) < 1e-6) throw new RangeError('Swashplate servos cannot resolve the cyclic')
}

function mixingMatrix(profile: SwashplateProfile): number[][] {
  return profile.servoAzimuthsRad.map(psi => [1, -Math.cos(psi - profile.phaseRad), -Math.sin(psi - profile.phaseRad)])
}

function determinant(m: number[][]) {
  const [a, b, c] = m as [number[], number[], number[]]
  return a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!)
}

/** Servo positions for a blade pitch command, without limits. */
export function mixSwashplate(profile: SwashplateProfile, command: SwashplateCommand): [number, number, number] {
  if (!Array.isArray(command) || command.length !== 3 || !command.every(Number.isFinite)) throw new RangeError('Invalid swashplate command')
  validate(profile)
  return mixingMatrix(profile).map(row => row[0]! * command[0] + row[1]! * command[1] + row[2]! * command[2]) as [number, number, number]
}

/** Blade pitch command produced by servo positions: the inverse of the mixing matrix. */
export function unmixSwashplate(profile: SwashplateProfile, servosRad: readonly [number, number, number]): [number, number, number] {
  if (!Array.isArray(servosRad) || servosRad.length !== 3 || !servosRad.every(Number.isFinite)) throw new RangeError('Invalid swashplate servo positions')
  validate(profile)
  const m = mixingMatrix(profile), det = determinant(m)
  const solve = (column: number) => {
    const replaced = m.map((row, i) => row.map((value, j) => j === column ? servosRad[i]! : value))
    return determinant(replaced) / det
  }
  return [solve(0), solve(1), solve(2)]
}

/**
 * Allocates a command inside the servo throw. Collective has priority: when the full command does not
 * fit, the cyclic is scaled down, keeping its direction, until every servo is inside its throw. A
 * collective outside the throw on its own is clamped and the cyclic is dropped.
 */
export function allocateSwashplate(profile: SwashplateProfile, command: SwashplateCommand): SwashplateAllocation {
  if (!Array.isArray(command) || command.length !== 3 || !command.every(Number.isFinite)) throw new RangeError('Invalid swashplate command')
  validate(profile)
  const [low, high] = profile.servoLimitsRad, collective = Math.min(high, Math.max(low, command[0]))
  const collectiveClamped = collective !== command[0]
  const rows = mixingMatrix(profile)
  let cyclicScale = 1
  if (!collectiveClamped) {
    for (const row of rows) {
      const cyclic = row[1]! * command[1] + row[2]! * command[2]
      if (collective + cyclic > high) cyclicScale = Math.min(cyclicScale, (high - collective) / cyclic)
      if (collective + cyclic < low) cyclicScale = Math.min(cyclicScale, (low - collective) / cyclic)
    }
  }
  else cyclicScale = 0
  const kept: SwashplateCommand = [collective, command[1] * cyclicScale, command[2] * cyclicScale]
  const servosRad = mixSwashplate(profile, kept).map(n => Math.min(high, Math.max(low, n))) as [number, number, number]
  return { servosRad, achieved: unmixSwashplate(profile, servosRad), cyclicScale, collectiveClamped, rateLimited: false }
}

/** Stateful servo set: allocation, then the declared slew limit on each servo from its last position. */
export function createSwashplateServos(profile: SwashplateProfile = ccpm120Swashplate) {
  validate(profile)
  const cfg: SwashplateProfile = {
    name: profile.name,
    servoAzimuthsRad: [profile.servoAzimuthsRad[0], profile.servoAzimuthsRad[1], profile.servoAzimuthsRad[2]],
    phaseRad: profile.phaseRad,
    servoLimitsRad: [profile.servoLimitsRad[0], profile.servoLimitsRad[1]],
    servoRateRadS: profile.servoRateRadS,
  }
  let last: [number, number, number] | null = null, lastMs: number | null = null
  return {
    step(command: SwashplateCommand, nowMs: number): SwashplateAllocation {
      if (!Number.isFinite(nowMs) || (lastMs !== null && nowMs < lastMs)) throw new RangeError('Invalid swashplate servo time')
      const target = allocateSwashplate(cfg, command)
      if (last === null || lastMs === null || cfg.servoRateRadS === null) {
        last = target.servosRad; lastMs = nowMs
        return target
      }
      const step = cfg.servoRateRadS * (nowMs - lastMs) / 1000, previous = last
      const servosRad = target.servosRad.map((n, i) => previous[i]! + Math.min(step, Math.max(-step, n - previous[i]!))) as [number, number, number]
      const rateLimited = servosRad.some((n, i) => n !== target.servosRad[i])
      last = servosRad; lastMs = nowMs
      const achieved = unmixSwashplate(cfg, servosRad)
      if (!rateLimited) return { ...target, servosRad, achieved, rateLimited }
      const cmdCyclic = Math.hypot(command[1], command[2])
      const achCyclic = Math.hypot(achieved[1], achieved[2])
      return {
        servosRad,
        achieved,
        cyclicScale: cmdCyclic > 1e-9 ? Math.min(1, Math.max(0, achCyclic / cmdCyclic)) : 1,
        collectiveClamped: Math.abs(achieved[0] - command[0]) > 1e-9,
        rateLimited,
      }
    },
    reset() { last = null; lastMs = null },
  }
}
