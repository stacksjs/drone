/**
 * Search effort allocation across incident sectors.
 *
 * Each sector has a probability of area (POA): the planning probability that the subject is in it.
 * Whatever the sectors do not hold is the rest of the world (ROW), which no search here reduces.
 * A searcher with sweep width W flying track length L over a sector of area A gives coverage
 * C = W L / A, and the probability of detection is POD = 1 - exp(-C), the random-search (exponential)
 * detection law. It is the conservative choice: a perfectly flown parallel sweep with a definite
 * detection range does better, up to min(1, C).
 *
 * Every resource searches one sector per sortie, after a round trip from its base to the sector
 * centroid. The assignment is chosen exhaustively, so it is the best one under this model, not an
 * approximation. A sector's condition can scale or remove a modality's sweep width (canopy, sun on
 * warm ground). A sector no available resource can add coverage to is reported unsupported, so it
 * is never mistaken for one that was searched or merely skipped.
 *
 * After a sortie that finds nothing, POA moves away from searched sectors by Bayes' rule.
 * Sweep widths and conditions are declarations, not measured detection performance.
 */
import { volumeSignedArea } from '../volumes/geometry'

export const searchModalities = ['visible', 'thermal'] as const
export type SearchModality = typeof searchModalities[number]

export interface SearchSector {
  id: string
  /** Simple polygon in local north/east metres. */
  polygon: [number, number][]
  poa: number
  /** Sweep width multiplier per modality in this sector, 0 to 1. */
  condition: Record<SearchModality, number>
}
export interface SearchResource { id: string, modality: SearchModality, sweepWidthM: number, speedMps: number, enduranceS: number, baseM: [number, number] }

export const searchAllocationLimits = Object.freeze({ sectors: 16, resources: 4 })

export interface SearchAssignment { resourceId: string, sectorId: string, transitM: number, trackLengthM: number, sweptAreaM2: number }
export interface SectorOutcome { id: string, areaM2: number, poa: number, coverage: number, pod: number, pos: number, status: 'searched' | 'unsupported' | 'unassigned' }
export interface SearchSortie { assignments: SearchAssignment[], unassigned: string[], sectors: SectorOutcome[], pos: number, rowPoa: number }

const id = (value: unknown) => typeof value === 'string' && /^[a-z][a-z0-9-]{0,63}$/.test(value)
const finite = (value: unknown, min: number, max: number) => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max

function centroid(polygon: [number, number][]): [number, number] {
  let a = 0, n = 0, e = 0
  for (let i = 0; i < polygon.length; i++) {
    const [n0, e0] = polygon[i]!, [n1, e1] = polygon[(i + 1) % polygon.length]!
    const cross = n0 * e1 - n1 * e0
    a += cross; n += (n0 + n1) * cross; e += (e0 + e1) * cross
  }
  return [n / (3 * a), e / (3 * a)]
}

function validate(sectors: readonly SearchSector[], resources: readonly SearchResource[]) {
  if (!Array.isArray(sectors) || sectors.length < 1 || sectors.length > searchAllocationLimits.sectors) throw new RangeError('Invalid search sectors')
  if (!Array.isArray(resources) || resources.length < 1 || resources.length > searchAllocationLimits.resources) throw new RangeError('Invalid search resources')
  const ids = new Set<string>()
  for (const s of sectors) {
    if (!s || typeof s !== 'object' || Array.isArray(s) || !id(s.id) || ids.has(s.id) || !finite(s.poa, 0, 1) || !Array.isArray(s.polygon) || s.polygon.length < 3 || s.polygon.length > 64 || !s.polygon.every((p: unknown) => Array.isArray(p) && p.length === 2 && p.every((v: unknown) => finite(v, -1e6, 1e6)))) throw new RangeError('Invalid search sector')
    if (!s.condition || typeof s.condition !== 'object' || Array.isArray(s.condition) || !searchModalities.every(m => finite(s.condition[m], 0, 1)) || Object.keys(s.condition).length !== searchModalities.length) throw new RangeError('Invalid search sector condition')
    if (Math.abs(volumeSignedArea(s.polygon)) < 1) throw new RangeError('Invalid search sector area')
    ids.add(s.id)
  }
  if (sectors.reduce((t, s) => t + s.poa, 0) > 1 + 1e-9) throw new RangeError('Sector POA exceeds one')
  for (const r of resources) {
    if (!r || typeof r !== 'object' || Array.isArray(r) || !id(r.id) || ids.has(r.id) || !searchModalities.includes(r.modality) || !finite(r.sweepWidthM, 0.1, 1000) || !finite(r.speedMps, 0.1, 100) || !finite(r.enduranceS, 1, 86400) || !Array.isArray(r.baseM) || r.baseM.length !== 2 || !r.baseM.every((v: unknown) => finite(v, -1e6, 1e6))) throw new RangeError('Invalid search resource')
    ids.add(r.id)
  }
}

export function planSearchSortie(sectors: readonly SearchSector[], resources: readonly SearchResource[]): SearchSortie {
  validate(sectors, resources)
  const areas = sectors.map(s => Math.abs(volumeSignedArea(s.polygon))), centres = sectors.map(s => centroid(s.polygon))
  // Option o for resource r: -1 for no assignment, else a sector index with its track and swept area.
  const options = resources.map((r) => {
    const reachable = sectors.map((s, i) => {
      const transitM = 2 * Math.hypot(centres[i]![0] - r.baseM[0], centres[i]![1] - r.baseM[1])
      const trackLengthM = r.speedMps * r.enduranceS - transitM
      return { sector: i, transitM, trackLengthM, sweptAreaM2: trackLengthM > 0 ? r.sweepWidthM * s.condition[r.modality] * trackLengthM : 0 }
    }).filter(o => o.trackLengthM > 0)
    return [{ sector: -1, transitM: 0, trackLengthM: 0, sweptAreaM2: 0 }].concat(reachable)
  })
  const evaluate = (choice: number[]) => {
    const swept = sectors.map(() => 0)
    choice.forEach((o, r) => { const option = options[r]![o]!; if (option.sector >= 0) swept[option.sector]! += option.sweptAreaM2 })
    return { swept, pos: sectors.reduce((t, s, i) => t + s.poa * (1 - Math.exp(-(swept[i] as number) / areas[i]!)), 0) }
  }
  let best = { choice: resources.map(() => 0), pos: -1 }
  const choice = resources.map(() => 0)
  const search = (r: number) => {
    if (r === resources.length) {
      const { pos } = evaluate(choice)
      // Prefer the higher POS, then fewer assignments: an assignment that adds nothing is left out.
      const used = choice.filter(o => o > 0).length, bestUsed = best.choice.filter(o => o > 0).length
      if (pos > best.pos + 1e-12 || (Math.abs(pos - best.pos) <= 1e-12 && used < bestUsed)) best = { choice: [...choice], pos }
      return
    }
    for (let o = 0; o < options[r]!.length; o++) { choice[r] = o; search(r + 1) }
  }
  search(0)
  const { swept } = evaluate(best.choice)
  const assignments: SearchAssignment[] = [], unassigned: string[] = []
  best.choice.forEach((o, r) => {
    const option = options[r]![o]!
    if (option.sector < 0) unassigned.push(resources[r]!.id)
    else assignments.push({ resourceId: resources[r]!.id, sectorId: sectors[option.sector]!.id, transitM: option.transitM, trackLengthM: option.trackLengthM, sweptAreaM2: option.sweptAreaM2 })
  })
  const outcomes: SectorOutcome[] = sectors.map((s, i) => {
    const coverage = (swept[i] as number) / areas[i]!, pod = 1 - Math.exp(-coverage)
    // Unsupported: no resource could add coverage here this sortie, whatever the assignment.
    const searchable = options.some(list => list.some(o => o.sector === i && o.sweptAreaM2 > 0))
    return { id: s.id, areaM2: areas[i]!, poa: s.poa, coverage, pod, pos: s.poa * pod, status: coverage > 0 ? 'searched' as const : searchable ? 'unassigned' as const : 'unsupported' as const }
  })
  return { assignments, unassigned, sectors: outcomes, pos: best.pos, rowPoa: 1 - sectors.reduce((t, s) => t + s.poa, 0) }
}

/** POA after a sortie that found nothing: Bayes' rule over the sectors and the rest of the world. */
export function updateSearchPoa<T extends { id: string, poa: number }>(sectors: readonly T[], sortie: Pick<SearchSortie, 'sectors'>): T[] {
  if (!Array.isArray(sectors) || !sortie || typeof sortie !== 'object' || !Array.isArray(sortie.sectors)) throw new RangeError('Invalid search POA update input')
  const pods = new Map<string, number>()
  for (const s of sortie.sectors) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !finite(s.pod, 0, 1)) throw new RangeError('Invalid sortie sector outcome')
    pods.set(s.id, s.pod)
  }
  let totalPoa = 0
  for (const s of sectors) {
    if (!s || typeof s !== 'object' || typeof s.id !== 'string' || !finite(s.poa, 0, 1)) throw new RangeError('Invalid search sector POA')
    if (!pods.has(s.id)) throw new RangeError('Sortie does not cover these sectors')
    totalPoa += s.poa
  }
  if (totalPoa > 1 + 1e-9) throw new RangeError('Sector POA exceeds one')
  const missed = 1 - sectors.reduce((t, s) => t + s.poa * pods.get(s.id)!, 0)
  if (!(missed > 0)) throw new RangeError('Search found the subject with certainty')
  return sectors.map(s => ({ ...s, poa: s.poa * (1 - pods.get(s.id)!) / missed }))
}
