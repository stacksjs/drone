// A clipped channel invalidates the sample. Excess green alone cannot
// distinguish the crop from other vegetation in the same image.
export function greenSample(r: number, g: number, b: number, threshold: number): -1 | 0 | 1 {
  if (Math.min(r, g, b) === 0 || Math.max(r, g, b) === 255) return -1
  return 2 * g - r - b >= threshold ? 1 : 0
}
