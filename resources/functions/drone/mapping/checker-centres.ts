// Review candidates for the small alternating bright and dark quadrants
// in the Helenenschacht photos. An uncoded checker cannot establish an ID.
export const checkerSearchMargin = 24
export type CheckerImage = { width: number, height: number, data: Uint8Array | Uint8ClampedArray }
type Peak = { x: number, y: number, contrast: number }

function offsets(width: number, angle: number, distance: number) {
  const x = Math.round(Math.cos(angle) * distance), y = Math.round(Math.sin(angle) * distance)
  return [y * width + x, x * width - y] as const
}

export function checkerCentres({ width, height, data }: CheckerImage) {
  const size = width * height
  if (![width, height].every(n => Number.isSafeInteger(n) && n >= 64 && n <= 8192)
    || size > 24000000 || data.length !== 4 * size || (!(data instanceof Uint8Array) && !(data instanceof Uint8ClampedArray)))
    throw new RangeError('Expected bounded RGBA image')
  const pixels = new Uint8Array(size)
  for (let i = 0; i < size; i++)
    pixels[i] = (data[4 * i]! + 2 * data[4 * i + 1]! + data[4 * i + 2]!) >> 2

  // Opposite quadrants must agree on polarity over multiple radii.
  // Test three directions within each quadrant to reject thin edges.
  const templates = Array.from({ length: 12 }, (_, i) => {
    const angle = i * Math.PI / 12
    const samples = [6, 10, 14].flatMap(r => [-.32, 0, .32].map(a => offsets(width, angle + a, r)))
    return { axis: offsets(width, angle, 8), samples }
  })
  function score(index: number, template: typeof templates[number]) {
    const [u, v] = template.axis
    if (pixels[index + u]! < 200 || pixels[index - u]! < 200
      || pixels[index + v]! > 190 || pixels[index - v]! > 190) return 0
    let total = 0
    for (const [a, b] of template.samples) {
      const high = Math.min(pixels[index + a]!, pixels[index - a]!)
      const low = Math.max(pixels[index + b]!, pixels[index - b]!)
      if (high < 190 || high - low < 25) return 0
      total += high - low
    }
    return total / template.samples.length
  }

  const seeds: number[] = []
  for (let y = checkerSearchMargin; y < height - checkerSearchMargin; y += 2) for (let x = checkerSearchMargin; x < width - checkerSearchMargin; x += 2) {
    const index = y * width + x
    for (const t of templates) if (score(index, t) >= 50) {
      if (seeds.length >= 2048) return { status: 'overloaded' as const, candidates: [], registrationAllowed: false as const }
      seeds.push(index)
      break
    }
  }
  const peaks: Peak[] = []
  for (const seed of seeds) {
    let best = 0, centre = seed
    for (let dy = -2; dy <= 2; dy++) for (let dx = -2; dx <= 2; dx++) {
      const index = seed + dy * width + dx
      for (const t of templates) {
        const value = score(index, t)
        if (value > best) {
          best = value
          centre = index
        }
      }
    }
    const x = centre % width, y = Math.floor(centre / width)
    let valid = true
    for (let j = y - 20; valid && j <= y + 20; j++) for (let i = x - 20; i <= x + 20; i++) {
      if (data[4 * (j * width + i) + 3] !== 255) {
        valid = false
        break
      }
    }
    if (valid) peaks.push({ x: x + .5, y: y + .5, contrast: best })
  }
  const candidates: Peak[] = []
  for (const p of peaks.sort((a, b) => b.contrast - a.contrast)) {
    if (!candidates.some(q => Math.hypot(p.x - q.x, p.y - q.y) < 8)) candidates.push(p)
  }
  return { status: 'review' as const, candidates, registrationAllowed: false as const }
}
