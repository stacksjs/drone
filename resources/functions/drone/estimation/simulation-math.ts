/** Explicit arithmetic for new owned simulations. Omitted in retained recordings. */
export type SimulationMath = 'scaled-tilt-v1'

export function scaledLength(vector: readonly number[]) {
  let scale = 0
  for (let i = 0; i < vector.length; i++) {
    const abs = Math.abs(vector[i]!)
    if (Number.isNaN(abs)) return Number.NaN
    if (abs > scale) scale = abs
  }
  if (scale === 0) return 0
  if (!Number.isFinite(scale)) return Number.POSITIVE_INFINITY
  let sum = 0
  for (let i = 0; i < vector.length; i++) {
    const component = vector[i]! / scale
    sum += component * component
  }
  return scale * Math.sqrt(sum)
}

export function simulationLength(vector: readonly number[], model?: SimulationMath) {
  if (model === undefined) return Math.hypot(...vector)
  if (model !== 'scaled-tilt-v1') throw new RangeError('Invalid simulation arithmetic')
  return scaledLength(vector)
}
