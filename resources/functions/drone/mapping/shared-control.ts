import { landmarkReach } from './landmark-reach'

export type MarkerLayout = 'inside' | 'extended'
type Bounds = { left: number, right: number, top: number, bottom: number }
type Site = { eastMm: number, southMm: number }
type Control = Site & { photos: number, missingMm2: number, belowTwoMm2: number }
type Check = Site & { photos: number, lostCells: number }

// Planning experiment for the 250 by 400 m flat field. Bounds are already
// inset from each ideal frame. All positions are relative to the NW corner.
export function sharedControlPlan(frames: Bounds[], layout: MarkerLayout) {
  const extended = layout === 'extended'
  if ((!extended && layout !== 'inside') || frames.length < 1 || frames.length > 640) throw new RangeError('Invalid control plan')
  const columns = extended ? 10 : 13, rows = extended ? 21 : 22
  const x = (i: number) => Math.round(i * 250000 / columns)
  const y = (i: number) => Math.round(i * 400000 / rows)
  const outside = (p: Site) => p.eastMm < 0 || p.eastMm > 250000 || p.southMm < 0 || p.southMm > 400000
  const edge = extended ? 1 : 0
  const controls = new Map<string, Control>(), checks = new Map<string, Check>()
  const tiles = Array.from({ length: rows * columns }, () => [] as Control[][])
  function control(i: number, j: number) {
    const key = i + ',' + j
    const p = controls.get(key) ?? { eastMm: x(i), southMm: y(j), photos: 0, missingMm2: 0, belowTwoMm2: 0 }
    p.photos++
    controls.set(key, p)
    return p
  }
  function check(i: number, j: number) {
    const key = i + ',' + j
    const p = checks.get(key) ?? { eastMm: x(i + .5), southMm: y(j + .5), photos: 0, lostCells: 0 }
    p.photos++
    checks.set(key, p)
    return p
  }
  const photos = frames.map(({ left, right, top, bottom }) => {
    if (![left, right, top, bottom].every(Number.isSafeInteger)) throw new RangeError('Invalid frame bounds')
    let l = extended ? -1 : 0, r = columns + edge, t = l, b = rows + edge
    while (l < r && x(l) < left) l++
    while (r > l && x(r) > right) r--
    while (t < b && y(t) < top) t++
    while (b > t && y(b) > bottom) b--
    // At least two rows and columns of separate interior checks.
    if (r - l < 2 || b - t < 2) throw new RangeError('Too little shared control in frame')
    const corners = [control(l, t), control(r, t), control(r, b), control(l, b)]
    const interior = []
    for (let j = t; j < b; j++) for (let i = l; i < r; i++) {
      interior.push(check(i, j))
      if (i >= 0 && i < columns && j >= 0 && j < rows) tiles[j * columns + i]!.push(corners)
    }
    if (interior.length > 128) throw new RangeError('Too many marks in frame')
    return { control: corners, checks: interior }
  })

  // The four fitted edges follow grid lines. Inside an open tile the
  // contributing set is constant. Charge each lost rectangle to all four
  // markers it depends on, even where neighbouring photos overlap.
  let minViews = Infinity, minAfterLoss = Infinity
  const cells = tiles.map((views, index) => {
    const i = index % columns, j = Math.floor(index / columns)
    const left = x(i), top = y(j), right = x(i + 1), bottom = y(j + 1)
    const area = (right - left) * (bottom - top)
    if (views.length < 2) throw new RangeError('Incomplete nominal two-view coverage')
    const affected = new Map<Control, number>()
    for (const corners of views) for (const p of corners) affected.set(p, (affected.get(p) ?? 0) + 1)
    minViews = Math.min(minViews, views.length)
    const critical = []
    for (const [p, count] of affected) {
      const remaining = views.length - count
      minAfterLoss = Math.min(minAfterLoss, remaining)
      if (remaining < 2) p.belowTwoMm2 += area
      if (remaining === 0) {
        p.missingMm2 += area
        critical.push(p)
      }
    }
    return { left, right, top, bottom, views: views.length, critical }
  })

  // A repeat check must reach all four corners of the same 5 m cell.
  // Associate a loss only when this is its sole qualifying check.
  const grid = { width: 50, height: 80, westMm: 0, northMm: 0, cellMm: 5000, radiusMm: 20000 }
  const reach = new Uint16Array(grid.width * grid.height)
  const owner: Check[] = []
  for (const p of checks.values()) {
    const mask = landmarkReach(grid, [[p.eastMm, p.southMm]])
    for (let i = 0; i < mask.length; i++) if (mask[i] === '1') {
      reach[i]!++
      owner[i] = p
    }
  }
  for (let i = 0; i < reach.length; i++) {
    if (!reach[i]) throw new RangeError('Incomplete nominal check coverage')
    if (reach[i] === 1) owner[i]!.lostCells++
  }
  const corners = [...controls.values()], reserved = [...checks.values()]
  const summary = {
    layout, controls: corners.length, checks: reserved.length,
    outsideControls: corners.filter(outside).length, outsideChecks: reserved.filter(outside).length,
    observations: photos.reduce((sum, p) => sum + 4 + p.checks.length, 0),
    minViews, minAfterLoss, criticalControls: corners.filter(c => c.missingMm2 > 0).length,
    worstMissingM2: Math.max(...corners.map(c => c.missingMm2)) / 1e6,
    worstBelowTwoM2: Math.max(...corners.map(c => c.belowTwoMm2)) / 1e6,
    criticalChecks: reserved.filter(p => p.lostCells > 0).length,
    worstLostCheckCells: Math.max(...reserved.map(p => p.lostCells)),
  }
  return { summary, photos, controls: corners, checks: reserved, cells }
}
