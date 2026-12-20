import { describe, expect, test } from 'bun:test'
import type { SearchResource, SearchSector } from '../../resources/functions/drone/public-safety/search-allocation'
import { planSearchSortie, updateSearchPoa } from '../../resources/functions/drone/public-safety/search-allocation'
import { randomSearchDetection } from '../fixtures/public-safety/random-search'

const square = (n: number, e: number, size: number): [number, number][] => [[n, e], [n + size, e], [n + size, e + size], [n, e + size]]
const open = { visible: 1, thermal: 1 }
const sectors: SearchSector[] = [
  { id: 'river-bank', polygon: square(0, 0, 300), poa: 0.4, condition: open },
  { id: 'forest', polygon: square(0, 300, 300), poa: 0.35, condition: { visible: 0.2, thermal: 0.6 } },
  { id: 'meadow', polygon: square(300, 0, 300), poa: 0.15, condition: open },
]
const drone = (id: string, modality: 'visible' | 'thermal', enduranceS = 1200): SearchResource => ({ id, modality, sweepWidthM: 30, speedMps: 8, enduranceS, baseM: [-50, -50] })

describe('search effort allocation', () => {
  test('assigns each resource to the sector that adds the most probability of success', () => {
    const sortie = planSearchSortie(sectors, [drone('quad-visible', 'visible'), drone('quad-thermal', 'thermal')])
    // Thermal sees through the forest canopy far better, so it takes the forest; visible takes the bank.
    expect(sortie.assignments.map(a => [a.resourceId, a.sectorId])).toEqual([['quad-visible', 'river-bank'], ['quad-thermal', 'forest']])
    const bank = sortie.sectors.find(s => s.id === 'river-bank')!
    const visible = sortie.assignments[0]!
    expect(bank.coverage).toBeCloseTo(30 * visible.trackLengthM / 90000, 12)
    expect(bank.pod).toBeCloseTo(1 - Math.exp(-bank.coverage), 12)
    expect(sortie.pos).toBeCloseTo(sortie.sectors.reduce((t, s) => t + s.pos, 0), 12)
    expect(sortie.rowPoa).toBeCloseTo(0.1, 12)
    // No other assignment of the two resources does better, computed independently.
    const swept = (sector: SearchSector, modality: 'visible' | 'thermal') => {
      const centre = [sector.polygon[0]![0] + 150, sector.polygon[0]![1] + 150]
      return 30 * sector.condition[modality] * (8 * 1200 - 2 * Math.hypot(centre[0]! + 50, centre[1]! + 50))
    }
    for (const a of sectors) {
      for (const b of sectors) {
        const pos = sectors.reduce((t, s) => t + s.poa * (1 - Math.exp(-((s === a ? swept(s, 'visible') : 0) + (s === b ? swept(s, 'thermal') : 0)) / 90000)), 0)
        expect(pos).toBeLessThanOrEqual(sortie.pos + 1e-12)
      }
    }
  })

  test('reports a sector no available resource can search as unsupported, and an unreachable one too', () => {
    const canopy = [{ ...sectors[1]!, condition: { visible: 0.2, thermal: 0 } }]
    expect(planSearchSortie(canopy, [drone('quad-thermal', 'thermal')])).toMatchObject({ assignments: [], unassigned: ['quad-thermal'], sectors: [{ id: 'forest', status: 'unsupported', pod: 0 }] })
    expect(planSearchSortie(canopy, [drone('quad-visible', 'visible')]).sectors[0]!.status).toBe('searched')
    // Twenty seconds at 8 m/s cannot make the round trip to the forest centroid.
    expect(planSearchSortie(canopy, [drone('quad-visible', 'visible', 20)]).sectors[0]!.status).toBe('unsupported')
    const two = planSearchSortie(sectors, [drone('quad-visible', 'visible')])
    expect(two.sectors.filter(s => s.status === 'unassigned').map(s => s.id)).toEqual(['forest', 'meadow'])
  })

  test('an unsuccessful sortie moves probability away from searched sectors and the next sortie follows it', () => {
    const resources = [drone('quad-visible', 'visible', 2400)]
    const first = planSearchSortie(sectors, resources)
    expect(first.assignments[0]!.sectorId).toBe('river-bank')
    const after = updateSearchPoa(sectors, first)
    const row = 1 - after.reduce((t, s) => t + s.poa, 0)
    expect(row).toBeGreaterThan(0.1)
    expect(after[0]!.poa).toBeLessThan(sectors[0]!.poa)
    expect(after[2]!.poa).toBeGreaterThan(sectors[2]!.poa)
    const second = planSearchSortie(after, resources)
    expect(second.assignments[0]!.sectorId).not.toBe('river-bank')
    // Cumulative success agrees with sampling the subject by POA and detecting by each sortie's POD.
    const cumulative = 1 - (1 - first.pos) * (1 - second.pos)
    let state = 7, found = 0
    const random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32 }
    const trials = 40000
    for (let i = 0; i < trials; i++) {
      let u = random(), where = -1
      for (let s = 0; s < sectors.length; s++) { if (u < sectors[s]!.poa) { where = s; break } u -= sectors[s]!.poa }
      if (where < 0) continue
      if (random() < first.sectors[where]!.pod || random() < second.sectors[where]!.pod) found++
    }
    expect(Math.abs(found / trials - cumulative)).toBeLessThan(0.01)
  })

  test('random search with a definite-range sensor follows the exponential law the allocation assumes', () => {
    for (const coverage of [0.5, 1, 2]) {
      let sum = 0
      for (let seed = 1; seed <= 20; seed++) sum += randomSearchDetection({ widthM: 400, heightM: 300, sweepWidthM: 20, trackLengthM: coverage * 120000 / 20, subjects: 1000, seed })
      expect(Math.abs(sum / 20 - (1 - Math.exp(-coverage)))).toBeLessThan(0.03)
      // A perfect parallel sweep does at least as well, so the law is conservative for it.
      expect(Math.min(1, coverage)).toBeGreaterThanOrEqual(1 - Math.exp(-coverage))
    }
  })

  test('rejects invalid plans', () => {
    expect(() => planSearchSortie([{ ...sectors[0]!, poa: 0.9 }, sectors[1]!], [drone('a', 'visible')])).toThrow('POA exceeds one')
    expect(() => planSearchSortie([{ ...sectors[0]!, polygon: [[0, 0], [1, 0], [2, 0]] }], [drone('a', 'visible')])).toThrow('area')
    expect(() => planSearchSortie(sectors, [drone('river-bank', 'visible')])).toThrow('resource')
    expect(() => planSearchSortie(sectors, Array.from({ length: 5 }, (_, i) => drone(`q${i}`, 'visible')))).toThrow('resources')
  })
})
