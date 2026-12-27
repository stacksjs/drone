import type { SensorVector } from '../../sensors/types'
import type { VehicleActuator } from '../types'

export interface SubseaWrench { forceN: SensorVector, torqueNm: SensorVector }
/** Fictional symmetric BODY_FRD layout. Four vectored horizontals and four verticals. */
export const subseaThrusters: VehicleActuator[] = [...Array(8).keys()].map(i => ({ name: `thruster-${i + 1}`, unit: 'newton', min: -15, max: 15, neutral: 0 }))
const h = Math.SQRT1_2
// Rows are Fx,Fy,Fz,Mx,My,Mz. Moment is lever arm cross thrust direction.
const matrix = [
  [h, h, h, h, 0, 0, 0, 0],
  [-h, h, h, -h, 0, 0, 0, 0],
  [0, 0, 0, 0, 1, 1, 1, 1],
  [0, 0, 0, 0, 0.2, -0.2, 0.2, -0.2],
  [0, 0, 0, 0, -0.3, -0.3, 0.3, 0.3],
  [-0.5 * h, 0.5 * h, -0.5 * h, 0.5 * h, 0, 0, 0, 0],
]
const rowNormSq = matrix.map(row => row.reduce((s, n) => s + n * n, 0))
// This layout's six rows are mutually orthogonal: A+ = A^T (A A^T)^-1, precomputed at module load.
const pseudoinverse: readonly (readonly number[])[] = Array.from({ length: 8 }, (_, i) => matrix.map((row, j) => row[i]! / rowNormSq[j]!))
function vector(v: unknown): v is SensorVector { return Array.isArray(v) && v.length === 3 && v.every(Number.isFinite) }
function fromSix(v: number[]): SubseaWrench { return { forceN: [v[0]!, v[1]!, v[2]!], torqueNm: [v[3]!, v[4]!, v[5]!] } }
export function subseaWrenchFromThrusters(thrustersN: number[]): SubseaWrench {
  if (!Array.isArray(thrustersN) || thrustersN.length !== 8 || thrustersN.some(n => !Number.isFinite(n) || Math.abs(n) > 15 + 1e-10)) throw new RangeError('Invalid subsea thruster force')
  const out = [0, 0, 0, 0, 0, 0]
  for (let j = 0; j < 6; j++) {
    const row = matrix[j]!
    let sum = 0
    for (let i = 0; i < 8; i++) sum += row[i]! * thrustersN[i]!
    out[j] = sum
  }
  return fromSix(out)
}
/** Full-rank minimum-norm allocation. Common scaling retains all six wrench ratios. */
export function allocateSubseaWrench(wrench: SubseaWrench) {
  if (!wrench || !vector(wrench.forceN) || !vector(wrench.torqueNm)) throw new RangeError('Invalid requested subsea wrench')
  const f0 = wrench.forceN[0], f1 = wrench.forceN[1], f2 = wrench.forceN[2]
  const t0 = wrench.torqueNm[0], t1 = wrench.torqueNm[1], t2 = wrench.torqueNm[2]
  if (Math.abs(f0) > 10000 || Math.abs(f1) > 10000 || Math.abs(f2) > 10000 || Math.abs(t0) > 10000 || Math.abs(t1) > 10000 || Math.abs(t2) > 10000) throw new RangeError('Invalid requested subsea wrench')
  const unconstrained = new Array<number>(8)
  let maxAbs = 1e-12
  for (let i = 0; i < 8; i++) {
    const col = pseudoinverse[i]!
    const v = col[0]! * f0 + col[1]! * f1 + col[2]! * f2 + col[3]! * t0 + col[4]! * t1 + col[5]! * t2
    unconstrained[i] = v
    const mag = Math.abs(v)
    if (mag > maxAbs) maxAbs = mag
  }
  const scale = Math.min(1, 15 / maxAbs)
  const thrustersN = new Array<number>(8)
  for (let i = 0; i < 8; i++) thrustersN[i] = unconstrained[i]! * scale
  const achievedWrench = subseaWrenchFromThrusters(thrustersN)
  const requestedWrench: SubseaWrench = { forceN: [f0, f1, f2], torqueNm: [t0, t1, t2] }
  const residualWrench: SubseaWrench = {
    forceN: [f0 - achievedWrench.forceN[0], f1 - achievedWrench.forceN[1], f2 - achievedWrench.forceN[2]],
    torqueNm: [t0 - achievedWrench.torqueNm[0], t1 - achievedWrench.torqueNm[1], t2 - achievedWrench.torqueNm[2]],
  }
  return { thrustersN, requestedWrench, achievedWrench, residualWrench, scale }
}
