/** Explicit arithmetic for new owned simulations. Omitted in retained recordings. */
export type SimulationMath = 'scaled-tilt-v1'

export function scaledLength(vector: readonly number[]) {
  const scale = Math.max(...vector.map(Math.abs))
  if (scale === 0) return 0
  let sum = 0
  for (const value of vector) {
    const component = value / scale
    sum += component * component
  }
  return scale * Math.sqrt(sum)
}

export function simulationLength(vector: readonly number[], model?: SimulationMath) {
  if (model === undefined) return Math.hypot(...vector)
  if (model !== 'scaled-tilt-v1') throw new RangeError('Invalid simulation arithmetic')
  return scaledLength(vector)
}
