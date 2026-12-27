import type { ControlAxis } from './margins'
import { liftControlGains } from './lift-controller'
import { discreteLqrGain, lqrDesignModel, lqrWeights } from './lqr'

/**
 * Per-axis linear MPC on the LQR design model [motor torque, rate, angle, angle integral].
 *
 * Each step minimizes the LQR stage cost over `horizon` steps, with the discrete Riccati solution as
 * terminal cost, subject to |u| within the rate loop's output limit on every step. With the constraint
 * inactive the first move equals the LQR law exactly; when it binds, the plan accounts for the limit
 * over the horizon instead of clipping one step. The box-constrained quadratic program is solved by
 * accelerated projected gradient (FISTA) for a fixed iteration count, warm started from the previous
 * plan, so each step is deterministic and bounded in time.
 */
export const axisMpcProfile = Object.freeze({ horizon: 10, iterations: 80 })

const axisIndex = (axis: ControlAxis) => ({ roll: 0, pitch: 1, yaw: 2 } as const)[axis]

function matVec(m: readonly number[], v: readonly number[], n: number) {
  return Array.from({ length: n }, (_, i) => { let s = 0; for (let j = 0; j < n; j++) s += m[i * n + j]! * v[j]!; return s })
}
function matMul(x: readonly number[], y: readonly number[], n: number) {
  return Array.from({ length: n * n }, (_, k) => { const i = Math.floor(k / n), j = k % n; let s = 0; for (let m = 0; m < n; m++) s += x[i * n + m]! * y[m * n + j]!; return s })
}

/** Condensed problem: cost 0.5 u'Hu + u'(F x0) + const over the horizon's inputs. */
export function axisMpcProblem(axis: ControlAxis, horizon: number = axisMpcProfile.horizon, inputLimit: number = liftControlGains.rate[axisIndex(axis)]!.outputLimit) {
  if (!Number.isInteger(horizon) || horizon < 1 || horizon > 50) throw new RangeError('Invalid MPC horizon')
  if (!Number.isFinite(inputLimit) || inputLimit <= 0) throw new RangeError('Invalid MPC input limit')
  const n = 4, { a, b } = lqrDesignModel(axis), q = lqrWeights.q, r = lqrWeights.r
  const terminal = discreteLqrGain(a, b, q, r).cost
  // Powers A^0..A^N and the input responses S[i][j] = A^(i-1-j) B for j < i.
  const powers: number[][] = [Array.from({ length: n * n }, (_, k) => k % (n + 1) === 0 ? 1 : 0)]
  for (let i = 1; i <= horizon; i++) powers.push(matMul(a, powers[i - 1]!, n))
  const response = (i: number, j: number) => matVec(powers[i - 1 - j]!, b, n)
  const weight = (i: number) => i === horizon ? terminal : Array.from({ length: n * n }, (_, k) => k % (n + 1) === 0 ? q[k / (n + 1)]! : 0)
  // Stage cost x'Wx counted once per step; the factor 2 makes H and F the gradient's own matrices.
  const h = Array.from({ length: horizon * horizon }, (_, k) => Math.floor(k / horizon) === k % horizon ? 2 * r : 0)
  const f = Array.from({ length: horizon * n }, () => 0)
  for (let i = 1; i <= horizon; i++) {
    const w = weight(i)
    for (let j = 0; j < i; j++) {
      const wsj = matVec(w, response(i, j), n)
      for (let k = 0; k < i; k++) h[j * horizon + k]! += 2 * response(i, k).reduce((s, v, m) => s + v * wsj[m]!, 0)
      // Row j of F: 2 S[i][j]' W A^i.
      for (let c = 0; c < n; c++) {
        let s = 0
        for (let m = 0; m < n; m++) s += wsj[m]! * powers[i]![m * n + c]!
        f[j * n + c]! += 2 * s
      }
    }
  }
  // Largest eigenvalue of the symmetric H by power iteration, for the gradient step.
  let v = Array.from({ length: horizon }, () => 1), lambda = 0
  for (let k = 0; k < 200; k++) {
    const hv = matVec(h, v, horizon), norm = Math.hypot(...hv)
    lambda = norm / Math.hypot(...v)
    v = hv.map(x => x / norm)
  }
  return { horizon, h, f, lipschitz: lambda * (1 + 1e-6), limit: inputLimit }
}

/** A warm-started solver for one axis. `solve` returns the first move of the plan. */
/** `inputLimit` defaults to the rate loop's output limit for the axis, N m. */
export function createAxisMpc(axis: ControlAxis, options: { horizon?: number, iterations?: number, inputLimit?: number } = {}) {
  const iterations = options.iterations ?? axisMpcProfile.iterations
  if (!Number.isInteger(iterations) || iterations < 1 || iterations > 1000) throw new RangeError('Invalid MPC iteration count')
  const p = axisMpcProblem(axis, options.horizon, options.inputLimit), n = 4, steps = p.horizon
  const invLipschitz = 1 / p.lipschitz
  const limit = p.limit
  const h = p.h.slice()
  const f = p.f.slice()
  const publicProblem = Object.freeze({ horizon: steps, h: h.slice(), f: f.slice(), lipschitz: p.lipschitz, limit })
  const clamp = (u: number) => Math.max(-limit, Math.min(limit, u))
  const plan = new Float64Array(steps)
  const fx = new Float64Array(steps)
  const u = new Float64Array(steps)
  const y = new Float64Array(steps)
  const next = new Float64Array(steps)
  return {
    problem: publicProblem,
    solve(x0: readonly number[]): number {
      if (x0.length !== n || !x0.every(Number.isFinite)) return Number.NaN
      for (let j = 0; j < steps; j++) {
        let s = 0
        const row = j * n
        for (let c = 0; c < n; c++) s += f[row + c]! * x0[c]!
        fx[j] = s
      }
      // Warm start from the previous plan shifted by one step.
      for (let j = 0; j < steps; j++) {
        const v = clamp(plan[j + 1 < steps ? j + 1 : steps - 1]!)
        u[j] = v
        y[j] = v
      }
      let t = 1
      for (let k = 0; k < iterations; k++) {
        const tNext = (1 + Math.sqrt(1 + 4 * t * t)) / 2
        const momentum = (t - 1) / tNext
        for (let j = 0; j < steps; j++) {
          let g = fx[j]!
          const row = j * steps
          for (let c = 0; c < steps; c++) g += h[row + c]! * y[c]!
          next[j] = clamp(y[j]! - g * invLipschitz)
        }
        for (let j = 0; j < steps; j++) {
          const nj = next[j]!
          y[j] = nj + momentum * (nj - u[j]!)
          u[j] = nj
        }
        t = tNext
      }
      plan.set(u)
      return u[0]!
    },
    reset() { plan.fill(0) },
  }
}
