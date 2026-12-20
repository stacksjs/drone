/**
 * Independent check of the exponential detection law behind search allocation.
 *
 * A searcher moves in straight legs inside a rectangle, reflecting off its walls with a random
 * direction after each bounce, and detects any subject within half the sweep width (a definite
 * range, "cookie-cutter" sensor). Subjects are placed uniformly. Random search of this kind tends to
 * POD = 1 - exp(-W L / A); a parallel sweep with the same sensor reaches min(1, W L / A).
 */
function segmentDistance(p: [number, number], a: [number, number], b: [number, number]) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l2 = dx * dx + dy * dy
  const t = l2 === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2))
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy)
}

export function randomSearchDetection(options: { widthM: number, heightM: number, sweepWidthM: number, trackLengthM: number, subjects: number, seed: number }) {
  let state = (options.seed * 2654435761) >>> 0
  const random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32 }
  // A billiard path: reflections keep the time spent in each part of the rectangle uniform.
  const legs: [[number, number], [number, number]][] = []
  let position: [number, number] = [random() * options.widthM, random() * options.heightM], remaining = options.trackLengthM
  const angle = 2 * Math.PI * random()
  let dx = Math.cos(angle), dy = Math.sin(angle)
  while (remaining > 1e-9) {
    const tx = dx > 0 ? (options.widthM - position[0]) / dx : dx < 0 ? -position[0] / dx : Infinity
    const ty = dy > 0 ? (options.heightM - position[1]) / dy : dy < 0 ? -position[1] / dy : Infinity
    const step = Math.min(tx, ty, remaining)
    const next: [number, number] = [Math.min(options.widthM, Math.max(0, position[0] + dx * step)), Math.min(options.heightM, Math.max(0, position[1] + dy * step))]
    legs.push([position, next]); position = next; remaining -= step
    if (step === tx) dx = -dx
    if (step === ty) dy = -dy
  }
  let detected = 0
  for (let i = 0; i < options.subjects; i++) {
    const subject: [number, number] = [random() * options.widthM, random() * options.heightM]
    if (legs.some(([a, b]) => segmentDistance(subject, a, b) <= options.sweepWidthM / 2)) detected++
  }
  return detected / options.subjects
}
