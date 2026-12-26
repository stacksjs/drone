/** Three independent [position, velocity] constant-velocity Kalman blocks. Not an INS/EKF. */
export interface AxisState { p: number, v: number, pp: number, pv: number, vv: number }
function validAxisState(s: AxisState): boolean {
  return !!s && [s.p, s.v, s.pp, s.pv, s.vv].every(Number.isFinite) && s.pp >= 0 && s.vv >= 0 && s.pv * s.pv <= s.pp * s.vv + 1e-12
}
export function predictAxis(s: AxisState, dt: number, acceleration?: number, accelerationVariance = 4): AxisState {
  if (!validAxisState(s) || !Number.isFinite(dt) || dt < 0 || !Number.isFinite(accelerationVariance) || accelerationVariance < 0 || (acceleration !== undefined && !Number.isFinite(acceleration))) {
    throw new RangeError('Invalid axis prediction input')
  }
  const q = accelerationVariance // Assumed unmodelled acceleration variance, (m/s²)².
  const result = { p: s.p + dt * s.v, v: s.v, pp: s.pp + 2 * dt * s.pv + dt * dt * s.vv + q * dt ** 4 / 4, pv: s.pv + dt * s.vv + q * dt ** 3 / 2, vv: s.vv + q * dt * dt }
  if (acceleration !== undefined) { result.p += 0.5 * acceleration * dt * dt; result.v += acceleration * dt }
  return result
}
export function correctAxis(s: AxisState, p: number, v: number, rp: number, rv: number): AxisState {
  if (!validAxisState(s) || ![p, v, rp, rv].every(Number.isFinite) || !(rp > 0) || !(rv > 0)) {
    throw new RangeError('Invalid axis correction input')
  }
  const sp = s.pp + rp, kp = s.pp / sp, kv = s.pv / sp
  const pos = s.p + kp * (p - s.p), vel = s.v + kv * (p - s.p)
  const pp = s.pp * rp / sp, pv = s.pv * rp / sp, vv = Math.max(1e-12, s.vv - s.pv ** 2 / sp)
  const sv = vv + rv
  return { p: pos + pv / sv * (v - vel), v: vel + vv / sv * (v - vel), pp: Math.max(1e-12, pp - pv ** 2 / sv), pv: pv * rv / sv, vv: vv * rv / sv }
}
