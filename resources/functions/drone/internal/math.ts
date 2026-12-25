import type { SensorVector } from '../sensors/types'

/** Wrap an angle in radians to (-pi, pi]. */
export function wrapAngleRad(angleRad: number): number {
  return Math.atan2(Math.sin(angleRad), Math.cos(angleRad))
}

/** Deterministic Mulberry32 32-bit unsigned integer generator. */
export function mulberry32Uint32(seed: number): () => number {
  let state = seed >>> 0
  return () => {
    state = (state + 0x6D2B79F5) >>> 0
    let t = Math.imul(state ^ (state >>> 15), 1 | state)
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t)
    return (t ^ (t >>> 14)) >>> 0
  }
}

/** Deterministic Mulberry32 uniform [0, 1) generator. */
export function mulberry32(seed: number): () => number {
  const next = mulberry32Uint32(seed)
  return () => next() / 4294967296
}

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
