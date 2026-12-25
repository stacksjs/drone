import { expect, test } from 'bun:test'
import type { AgricultureParcel } from '../../resources/functions/drone/agriculture/types'
import { createLivestockObservation } from '../../resources/functions/drone/agriculture/evidence'
import { exampleAgricultureConfig } from '../../resources/functions/drone/agriculture/fixtures'
import { processAgriculture } from '../../resources/functions/drone/agriculture/layer'
import { createAgriculturePlan } from '../../resources/functions/drone/agriculture/planner'
import { simulateAgriculture } from '../../resources/functions/drone/agriculture/runtime'

const configured = (...parcels: AgricultureParcel[]) => ({ ...exampleAgricultureConfig(), parcels })
const west: AgricultureParcel = { id: 'west', name: 'West of the ditch', polygonM: [[-.8, -.8], [.8, -.8], [-.8, .8]] }
const east: AgricultureParcel = { id: 'east', name: 'East of the ditch', polygonM: [[.8, -.8], [.8, .8], [-.8, .8]] }

test('two triangles split a flown field along its diagonal, cell by cell', () => {
  const layer = processAgriculture(simulateAgriculture({ config: configured(west, east) }))
  expect(layer.parcels.map(p => p.id)).toEqual(['west', 'east'])
  for (const p of layer.parcels) expect(p.areaM2).toBeCloseTo(1.28, 9)
  expect(layer.parcels.reduce((sum, p) => sum + p.observedAreaM2, 0)).toBeCloseTo(layer.observedAreaM2, 9)
  // The diagonal runs through 16 of the 256 cells. Every other cell belongs to one side.
  const shared = layer.cells.filter(c => c.parcelIds.length === 2)
  expect(shared).toHaveLength(16)
  for (const c of shared) expect(c.positionM[0] + c.positionM[1]).toBeCloseTo(0, 9)
  for (const c of layer.cells.filter(c => c.parcelIds.length === 1)) expect(c.parcelIds).toEqual([c.positionM[0] + c.positionM[1] < 0 ? 'west' : 'east'])
  // Zones the field was painted with: 0.75 in the south, 1/3 in the north-west and -0.25 in the north-east.
  expect(layer.parcels[0]!.meanNdvi!).toBeGreaterThan(layer.parcels[1]!.meanNdvi!)
}, 60000)

test('a rectangle drawn as a polygon reports the same as the rectangle', () => {
  const example = exampleAgricultureConfig()
  const rectangles = simulateAgriculture({ config: example }), drawn = simulateAgriculture({ config: configured(...example.parcels.map(({ id, name, boundsM: [n0, e0, n1, e1] }) => ({ id, name, polygonM: [[n0, e0], [n0, e1], [n1, e1], [n1, e0]] as [number, number][] }))) })
  const a = processAgriculture(rectangles), b = processAgriculture(drawn)
  expect(b.cells.map(c => c.parcelIds)).toEqual(a.cells.map(c => c.parcelIds))
  b.parcels.forEach((p, i) => {
    for (const key of ['areaM2', 'observedAreaM2', 'missingAreaM2', 'meanNdvi'] as const) expect(p[key]!).toBeCloseTo(a.parcels[i]![key]!, 9)
  })
}, 60000)

test('concave parcels lose field holes and anything beyond the field', () => {
  const config = configured({ id: 'ell', name: 'L-shaped', polygonM: [[-2, -2], [0, -2], [0, 0], [-.4, 0], [-.4, .8], [-2, .8]] })
  config.survey.holes = [[[-.6, -.6], [-.4, -.6], [-.4, -.4], [-.6, -.4]]]
  const layer = processAgriculture(simulateAgriculture({ config, seconds: 8 }))
  // Inside the field: 0.8 by 0.8 plus 0.4 by 0.8, less the 0.04 hole.
  expect(layer.parcels[0]!.areaM2).toBeCloseTo(.92, 9)
}, 60000)

test('an animal pixel is reported in the polygon it lands in', async () => {
  const run = simulateAgriculture({ config: configured(west, east) }), layer = processAgriculture(run)
  for (const id of ['west', 'east']) {
    const cell = layer.cells.find(c => c.source && c.parcelIds.length === 1 && c.parcelIds[0] === id && Math.abs(c.positionM[0] + c.positionM[1]) > .25)!
    const seen = await createLivestockObservation(run, { id: `seen-${id}`, animalId: 'ewe-1', captureId: cell.source!.captureId, pixel: cell.source!.pixel, observerId: 'test-operator', observedAt: '2026-12-23T12:00:00.000Z', note: 'Declared by a test' })
    expect(seen).toMatchObject({ parcelIds: [id], identityAuthenticated: false, physicalAnimalVerified: false })
  }
}, 60000)

test('unclear or overlapping polygons are refused before a flight', () => {
  const polygon = (polygonM: unknown) => configured({ id: 'odd', name: 'Odd', polygonM } as AgricultureParcel)
  const cases: [unknown, string][] = [
    [polygon([[0, 0], [.5, 0]]), 'corners'],
    [polygon([[0, 0], [.5, 0], [0, Number.NaN]]), 'non-finite'],
    [polygon([[0, 0], [.5, .5], [.5, 0], [0, .5]]), 'crossing edges'],
    [polygon([[0, 0], [.5, 0], [0, .5], [0, 0]]), 'repeated corner'],
    [polygon([[0, 0], [.001, 0], [0, .001]]), 'area'],
    [polygon([[5, 5], [6, 5], [5, 6]]), 'outside field'],
    [configured(west, { ...east, polygonM: [[.8, -.8], [.8, .8], [-.8, .8], [-.4, -.4]] } as AgricultureParcel), 'overlap'],
    [configured(west, { id: 'strip', name: 'Strip', boundsM: [-.8, -.8, -.6, .8] }), 'overlap'],
    [configured({ ...west, boundsM: [0, 0, 1, 1] } as AgricultureParcel), 'fields'],
  ]
  for (const [config, reason] of cases) expect(() => createAgriculturePlan(config)).toThrow(reason)
})

test('rectangle-only plans keep the assumption text that saved recordings contain', () => {
  expect(createAgriculturePlan(exampleAgricultureConfig()).assumptions).toContain('Parcel rectangles are clipped to the surveyed field and holes. Reports use area-weighted grid-centre samples, not a reconstructed orthomosaic.')
  expect(createAgriculturePlan(configured(west, east)).assumptions.some(a => a.startsWith('Parcels are clipped'))).toBe(true)
})
