// Coordinates along a straight seam. Each photo spans the seam by at least
// marginM on BOTH sides throughout the given interval.
export interface SeamPhoto { startM: number, endM: number, marginM: number, flight: number }

export function seamSupport(lengthM: number, left: SeamPhoto[], right: SeamPhoto[]) {
  if (!Number.isFinite(lengthM) || lengthM <= 0 || lengthM > 10000 || left.length + right.length > 512)
    throw new RangeError('Invalid seam dimensions')
  const edges = new Set([0, lengthM])
  const flights = new Set<number>()
  for (const photo of [...left, ...right]) {
    const { startM, endM, marginM, flight } = photo
    if (!(0 <= startM && startM < endM && endM <= lengthM && marginM > 0 && Number.isFinite(marginM))
      || !Number.isSafeInteger(flight) || flight < 1) throw new RangeError('Invalid seam photo')
    edges.add(startM)
    edges.add(endM)
    flights.add(flight)
  }
  const breaks = [...edges].sort((a, b) => a - b)
  const lost = new Map<number, { startM: number, endM: number }[]>()
  let minViews = Infinity, radiusM = Infinity, unsupportedM = 0
  // Between successive endpoints membership is constant. Never pool
  // photos across neighbouring blocks to satisfy the two-view requirement.
  for (let i = 1; i < breaks.length; i++) {
    const start = breaks[i - 1]!, end = breaks[i]!
    const active = [left, right].map(side => side.filter(p => p.startM <= start && p.endM >= end)
      .sort((a, b) => b.marginM - a.marginM))
    const views = Math.min(...active.map(side => side.length))
    minViews = Math.min(minViews, views)
    radiusM = Math.min(radiusM, ...active.map(side => side[1]?.marginM ?? 0))
    if (views < 2) {
      unsupportedM += end - start
      continue
    }
    // A flight can remove all but one view only if it owns one of
    // the first two. Count a lost interval once even for a shared flight.
    const candidates = new Set(active.flatMap(side => [side[0]!.flight, side[1]!.flight]))
    for (const flight of candidates) {
      if (active.every(side => side.filter(p => p.flight !== flight).length >= 2)) continue
      const gaps = lost.get(flight) ?? []
      const previous = gaps.at(-1)
      if (previous?.endM === start) previous.endM = end
      else gaps.push({ startM: start, endM: end })
      lost.set(flight, gaps)
    }
  }
  return { lengthM, minViews, radiusM, unsupportedM,
    losses: [...flights].sort((a, b) => a - b).map((flight) => {
      const gaps = lost.get(flight) ?? []
      return { flight, gaps, additionalUnsupportedM: gaps.reduce((sum, gap) => sum + (gap.endM - gap.startM), 0) }
    }) }
}
