import type { SensorVector } from '../sensors/types'
import { cholesky } from './inertial-ekf'

/**
 * Hard and soft iron magnetometer calibration from raw samples collected while the sensor is
 * rotated through many orientations in a uniform field.
 *
 * Fits the general ellipsoid x^T M x + 2 n^T x = 1 by linear least squares (nine terms), then
 * returns the hard-iron offset b and a symmetric soft-iron correction A with |A (raw - b)| equal to
 * the declared field strength. A fit is refused when the samples do not span all three axes, when
 * the quadric is not an ellipsoid or when residuals exceed the declared tolerance.
 */
export const magnetometerCalibrationModel = {
  version: 'magnetometer-ellipsoid-v1',
  minimumSamples: 50,
  maximumSamples: 20000,
  /** Smallest normalized direction-scatter eigenvalue; 1/3 is a perfect sphere, 0 is a plane. */
  minimumCoverage: 0.05,
  maximumConditionRatio: 25,
} as const

export interface MagnetometerCalibration {
  version: typeof magnetometerCalibrationModel.version
  hardIronGauss: SensorVector
  /** Row-major symmetric 3 x 3 soft-iron correction. Calibrated = softIron * (raw - hardIron). */
  softIron: number[]
  fieldGauss: number
  residualRmsGauss: number
  coverage: number
  samples: number
}

export type MagnetometerCalibrationResult =
  | { accepted: true, calibration: MagnetometerCalibration }
  | { accepted: false, reason: 'invalid-input' | 'insufficient-samples' | 'insufficient-coverage' | 'not-an-ellipsoid' | 'ill-conditioned' | 'residual-too-large', coverage: number | null, residualRmsGauss: number | null }

/** Jacobi eigen decomposition of a symmetric 3 x 3 matrix: values ascending, vectors as columns. */
export function symmetricEigen3(a: number[]): { values: SensorVector, vectors: number[] } {
  const m = [...a], v = [1, 0, 0, 0, 1, 0, 0, 0, 1]
  for (let sweep = 0; sweep < 50; sweep++) {
    const off = Math.abs(m[1]!) + Math.abs(m[2]!) + Math.abs(m[5]!)
    if (off < 1e-15 * (Math.abs(m[0]!) + Math.abs(m[4]!) + Math.abs(m[8]!) + 1e-300)) break
    for (const [p, q] of [[0, 1], [0, 2], [1, 2]] as const) {
      const apq = m[p * 3 + q]!
      if (Math.abs(apq) < 1e-300) continue
      const theta = (m[q * 3 + q]! - m[p * 3 + p]!) / (2 * apq)
      const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1))
      const c = 1 / Math.sqrt(t * t + 1), s = t * c
      for (let k = 0; k < 3; k++) {
        const kp = m[k * 3 + p]!, kq = m[k * 3 + q]!
        m[k * 3 + p] = c * kp - s * kq
        m[k * 3 + q] = s * kp + c * kq
      }
      for (let k = 0; k < 3; k++) {
        const pk = m[p * 3 + k]!, qk = m[q * 3 + k]!
        m[p * 3 + k] = c * pk - s * qk
        m[q * 3 + k] = s * pk + c * qk
      }
      for (let k = 0; k < 3; k++) {
        const kp = v[k * 3 + p]!, kq = v[k * 3 + q]!
        v[k * 3 + p] = c * kp - s * kq
        v[k * 3 + q] = s * kp + c * kq
      }
    }
  }
  const order = [0, 1, 2].sort((i, j) => m[i * 4]! - m[j * 4]!)
  return { values: order.map(i => m[i * 4]!) as SensorVector, vectors: [0, 1, 2].flatMap(row => order.map(i => v[row * 3 + i]!)) }
}

function apply(matrix: number[], x: SensorVector): SensorVector {
  return [0, 1, 2].map(i => matrix[i * 3]! * x[0] + matrix[i * 3 + 1]! * x[1] + matrix[i * 3 + 2]! * x[2]) as SensorVector
}

export function applyMagnetometerCalibration(calibration: MagnetometerCalibration, raw: SensorVector): SensorVector {
  return apply(calibration.softIron, [raw[0] - calibration.hardIronGauss[0], raw[1] - calibration.hardIronGauss[1], raw[2] - calibration.hardIronGauss[2]])
}

export function calibrateMagnetometer(samples: SensorVector[], options: { fieldGauss: number, maximumResidualGauss?: number }): MagnetometerCalibrationResult {
  const refuse = (reason: Extract<MagnetometerCalibrationResult, { accepted: false }>['reason'], coverage: number | null = null, residualRmsGauss: number | null = null): MagnetometerCalibrationResult => ({ accepted: false, reason, coverage, residualRmsGauss })
  const field = options?.fieldGauss, tolerance = options?.maximumResidualGauss ?? 0.02
  if (!Array.isArray(samples) || typeof field !== 'number' || !(field > 0.05 && field < 2) || !(tolerance > 0 && tolerance < 1)
    || samples.some(s => !Array.isArray(s) || s.length !== 3 || s.some(x => typeof x !== 'number' || !Number.isFinite(x) || Math.abs(x) > 100))) return refuse('invalid-input')
  if (samples.length < magnetometerCalibrationModel.minimumSamples || samples.length > magnetometerCalibrationModel.maximumSamples) return refuse('insufficient-samples')
  // Centre and scale for conditioning; the fit is solved in these units and mapped back.
  const mean = [0, 1, 2].map(i => samples.reduce((sum, s) => sum + s[i]!, 0) / samples.length) as SensorVector
  const scale = Math.sqrt(samples.reduce((sum, s) => sum + (s[0] - mean[0]) ** 2 + (s[1] - mean[1]) ** 2 + (s[2] - mean[2]) ** 2, 0) / samples.length)
  if (!(scale > 1e-6)) return refuse('insufficient-coverage', 0)
  const centred = samples.map(s => [(s[0] - mean[0]) / scale, (s[1] - mean[1]) / scale, (s[2] - mean[2]) / scale] as SensorVector)
  // Coverage: eigenvalues of the normalized direction scatter about the sample mean.
  const scatter = Array.from({ length: 9 }, () => 0)
  for (const c of centred) {
    const length = Math.hypot(...c) || 1
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) scatter[i * 3 + j]! += c[i]! * c[j]! / (length * length * centred.length)
  }
  const coverage = symmetricEigen3(scatter).values[0]
  if (coverage < magnetometerCalibrationModel.minimumCoverage) return refuse('insufficient-coverage', coverage)
  // Normal equations for [a b c f g h p q r] in a x^2 + b y^2 + c z^2 + 2f yz + 2g xz + 2h xy + 2p x + 2q y + 2r z = 1.
  const normal = Array.from({ length: 81 }, () => 0), rhs = Array.from({ length: 9 }, () => 0)
  for (const [x, y, z] of centred) {
    const row = [x * x, y * y, z * z, 2 * y * z, 2 * x * z, 2 * x * y, 2 * x, 2 * y, 2 * z]
    for (let i = 0; i < 9; i++) {
      rhs[i]! += row[i]!
      for (let j = 0; j < 9; j++) normal[i * 9 + j]! += row[i]! * row[j]!
    }
  }
  const l = cholesky(normal, 9)
  if (!l) return refuse('insufficient-coverage', coverage)
  const solution = [...rhs]
  for (let i = 0; i < 9; i++) { let sum = solution[i]!; for (let k = 0; k < i; k++) sum -= l[i * 9 + k]! * solution[k]!; solution[i] = sum / l[i * 9 + i]! }
  for (let i = 8; i >= 0; i--) { let sum = solution[i]!; for (let k = i + 1; k < 9; k++) sum -= l[k * 9 + i]! * solution[k]!; solution[i] = sum / l[i * 9 + i]! }
  const [a, b, c, f, g, h, p, q, r] = solution as [number, number, number, number, number, number, number, number, number]
  const m = [a, h, g, h, b, f, g, f, c]
  const eigen = symmetricEigen3(m)
  if (!(eigen.values[0] > 0)) return refuse('not-an-ellipsoid', coverage)
  if (eigen.values[2] / eigen.values[0] > magnetometerCalibrationModel.maximumConditionRatio ** 2) return refuse('ill-conditioned', coverage)
  // Centre: x0 = -M^-1 n; then (x - x0)^T M (x - x0) = 1 + x0^T M x0 = k.
  const inverse = (() => {
    const [m0, m1, m2, m3, m4, m5, m6, m7, m8] = m as [number, number, number, number, number, number, number, number, number]
    const det = m0 * (m4 * m8 - m5 * m7) - m1 * (m3 * m8 - m5 * m6) + m2 * (m3 * m7 - m4 * m6)
    return [m4 * m8 - m5 * m7, m2 * m7 - m1 * m8, m1 * m5 - m2 * m4, m5 * m6 - m3 * m8, m0 * m8 - m2 * m6, m2 * m3 - m0 * m5, m3 * m7 - m4 * m6, m1 * m6 - m0 * m7, m0 * m4 - m1 * m3].map(x => x / det)
  })()
  const centre = apply(inverse, [-p, -q, -r])
  const k = 1 + centre.reduce((sum, x, i) => sum + x * apply(m, centre)[i]!, 0)
  if (!(k > 0)) return refuse('not-an-ellipsoid', coverage)
  // A = field * sqrt(M / k) in centred units, then divided by the conditioning scale.
  const v = eigen.vectors
  const softIron = Array.from({ length: 9 }, () => 0)
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    for (let e = 0; e < 3; e++) softIron[i * 3 + j]! += v[i * 3 + e]! * Math.sqrt(eigen.values[e]! / k) * v[j * 3 + e]!
  }
  for (let i = 0; i < 9; i++) softIron[i] = softIron[i]! * field / scale
  const hardIronGauss = [0, 1, 2].map(i => mean[i]! + centre[i]! * scale) as SensorVector
  const calibration: MagnetometerCalibration = { version: magnetometerCalibrationModel.version, hardIronGauss, softIron, fieldGauss: field, residualRmsGauss: 0, coverage, samples: samples.length }
  const residualRmsGauss = Math.sqrt(samples.reduce((sum, s) => sum + (Math.hypot(...applyMagnetometerCalibration(calibration, s)) - field) ** 2, 0) / samples.length)
  if (!(residualRmsGauss <= tolerance)) return refuse('residual-too-large', coverage, residualRmsGauss)
  return { accepted: true, calibration: { ...calibration, residualRmsGauss } }
}
