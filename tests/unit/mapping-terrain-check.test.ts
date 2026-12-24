import { describe, expect, test } from 'bun:test'
import { command } from '@stacksjs/testing'
import { readFile } from 'node:fs/promises'
import type { SurfaceMetadata } from '../../resources/functions/drone/volumes/types'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { readSurfaceGrid } from '../../resources/functions/drone/mapping/grid-files'
import { createSurveyFlights, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { checkSurveyTerrain } from '../../resources/functions/drone/mapping/terrain-check'
import { utmCoordinates, utmPoint } from '../../resources/functions/drone/mapping/utm'

const files = ['examples/survey-terrain/surface.asc', 'examples/survey-terrain/metadata.json', 'examples/survey-terrain/request.json'] as const
const farm = async () => JSON.parse(await readFile('examples/survey-farm.json', 'utf8'))
const request = { version: 1, surface: 'highest-object', clearanceM: 5, horizontalM: 1.5, verticalM: .5, launchReliefM: .3, minimumOverlap: { front: .5, side: .5, share: .75 } }
const metadata = JSON.parse(await readFile(files[1], 'utf8')) as SurfaceMetadata
const [homeEast, homeNorth] = utmCoordinates('EPSG:32631', 1, 1)
/** A grid around the farm survey's launch point, from a height given in metres east and north of it. */
function site(heightAt: (east: number, north: number) => number | null, { cellSizeM = 1, width = 80, height = 60 } = {}) {
  const westM = Math.floor(homeEast) - width * cellSizeM / 2, southM = Math.floor(homeNorth) - height * cellSizeM / 2
  const rows = Array.from({ length: height }, (_, r) => Array.from({ length: width }, (_, c) => heightAt(westM + (c + .5) * cellSizeM - homeEast, southM + (height - r - .5) * cellSizeM - homeNorth)))
  return { metadata, geometry: { kind: 'cell-grid' as const, width, height, westM, southM, cellSizeM, rows, rowOrder: 'north-to-south' as const, interpretation: 'piecewise-constant-cell-elevation' as const } }
}

test('UTM coordinates match independent Proj4js fixtures and reverse the inverse', () => {
  const cases = [
    ['EPSG:32611', 500000.5, 4099999.5, -116.9999943771062, 37.04621796872878],
    ['EPSG:32756', 334368.634, 6250948.345, 151.20930000373045, -33.868800003526],
    ['EPSG:32632', 691875.632, 6098907.825, 11.999999997766233, 54.99999999889382],
    ['EPSG:32601', 465000, 9300000, -179.87644592088833, 83.74052071901255],
    ['EPSG:32760', 545000, 1150000, 179.25693554966304, -79.70919515953757],
  ] as const
  for (const [crs, east, north, longitude, latitude] of cases) {
    const point = utmCoordinates(crs, longitude, latitude)
    expect(Math.abs(point[0] - east)).toBeLessThan(.001)
    expect(Math.abs(point[1] - north)).toBeLessThan(.001)
    const back = utmPoint(crs, ...point)
    expect(back[0]).toBeCloseTo(longitude, 8)
    expect(back[1]).toBeCloseTo(latitude, 8)
  }
  expect(() => utmCoordinates('EPSG:32631', 15, 1)).toThrow('outside the UTM zone')
  expect(() => utmCoordinates('EPSG:4326', 1, 1)).toThrow(RangeError)
})

describe('survey terrain check', () => {
  test('flat ground leaves the planned height, detail and overlap', async () => {
    const survey = createSurveyFlights(await farm()), r = checkSurveyTerrain(survey, site(() => 50), request)
    expect(r).toMatchObject({ status: 'clear', reasons: [], raise: null, flightApproval: false, physicalFlightEnabled: false, launch: { elevationM: 50, reliefM: 0 } })
    expect(r.minimumClearanceM!).toBeCloseTo(12, 3)
    expect(r.imaging!.gsdM).toBeCloseTo(survey.plan.gsdM, 4)
    expect(r.imaging!.frontOverlap).toBeCloseTo(.6, 4)
    expect(r.imaging!.shareWithinOverlap).toBe(1)
    // Every flight leaves home, flies its lanes and connectors, and comes back.
    expect(r.legs).toHaveLength(2 * survey.plan.lanes.length + survey.flights.length)
    expect(r.legs.filter(l => l.id.endsWith('return'))).toHaveLength(2)
  })

  test('finds a tree on the lanes that pass it, and raising the survey clears it', async () => {
    const config = await farm(), tree = (east: number, north: number) => 50 + (Math.hypot(east - 6, north - 10) <= 2 ? 7 : 0)
    const r = checkSurveyTerrain(createSurveyFlights(config), site(tree), request)
    expect(r).toMatchObject({ status: 'blocked', reasons: ['clearance'], raise: { withinGsd: true } })
    expect(r.minimumClearanceM!).toBeCloseTo(5, 3)
    const low = r.legs.filter(l => l.status === 'too-low')
    expect(low.length).toBeGreaterThan(0)
    // The 2 m tree plus a square of three cells and a half reaches 7.8 m at its corners.
    for (const l of low) expect(Math.hypot(l.at.eastM - homeEast - 6, l.at.northM - homeNorth - 10)).toBeLessThan(7.8)
    // Lanes well away from the tree keep the full height.
    expect(r.legs.find(l => l.id === 'flight-1-lane-1')!.clearanceM!).toBeCloseTo(12, 3)
    const raised = checkSurveyTerrain(createSurveyFlights({ ...config, altitudeAglM: config.altitudeAglM + r.raise!.byM + .001 }), site(tree), request)
    expect(raised.reasons).not.toContain('clearance')
  })

  test('never reports more room than a direct search over every nearby cell', async () => {
    const survey = createSurveyFlights(await farm()), bumpy = site((e, n) => 50 + 2 * Math.sin(e / 5) * Math.cos(n / 4) - 0.01 * e, { cellSizeM: .5, width: 160, height: 120 })
    const r = checkSurveyTerrain(survey, bumpy, request), { geometry: g } = bumpy, home = g.rows[g.height - 1 - Math.floor((homeNorth - g.southM) / g.cellSizeM)]![Math.floor((homeEast - g.westM) / g.cellSizeM)]!
    for (const lane of survey.plan.lanes.slice(0, 6)) {
      let direct = Infinity
      for (let s = 0; s <= 400; s++) {
        const n = lane.fromM[0] + (lane.toM[0] - lane.fromM[0]) * s / 400, e = lane.fromM[1] + (lane.toM[1] - lane.fromM[1]) * s / 400
        g.rows.forEach((row, i) => row.forEach((z, c) => {
          const de = g.westM + (c + .5) * g.cellSizeM - homeEast - e, dn = g.southM + (g.height - i - .5) * g.cellSizeM - homeNorth - n
          if (de * de + dn * dn <= request.horizontalM ** 2) direct = Math.min(direct, 12 - (z! - home))
        }))
      }
      const found = r.legs.find(l => l.id.endsWith(lane.id) && !l.id.includes('to-'))!.clearanceM!
      expect(found).toBeLessThanOrEqual(direct + .001)
      expect(found).toBeGreaterThan(direct - 1)
    }
  }, 60000)

  test('missing or uncovered ground is unknown, never clear', async () => {
    const survey = createSurveyFlights(await farm())
    const hole = checkSurveyTerrain(survey, site((e, n) => Math.hypot(e + 10, n) < 1.5 ? null : 50), request)
    expect(hole).toMatchObject({ status: 'unknown', minimumClearanceM: null, imaging: null, raise: null })
    expect(hole.legs.some(l => l.status === 'unknown') && hole.legs.some(l => l.status === 'clear')).toBe(true)
    const small = checkSurveyTerrain(survey, site(() => 50, { width: 20, height: 20 }), request)
    expect(small.reasons).toEqual(['route-outside-known-surface', 'imaging-outside-known-surface'])
    expect(checkSurveyTerrain(survey, site(() => 50, { width: 4, height: 4 }), request).reasons).toContain('launch-unknown')
  })

  test('reports a crowded launch, a rise that costs overlap and a dip that costs detail', async () => {
    const config = await farm(), survey = createSurveyFlights(config)
    expect(checkSurveyTerrain(survey, site((e, n) => Math.hypot(e - 2, n) < 1 ? 51 : 50), request).reasons).toEqual(['launch-obstructed'])
    const rise = checkSurveyTerrain(survey, site(e => 50 + (e > 5 ? 4 : 0)), request)
    expect(rise.reasons).toEqual(['overlap'])
    expect(rise.imaging!.frontOverlap).toBeCloseTo(1 - .4 * (12 - .04) / (8 - .04), 1)
    const dip = checkSurveyTerrain(createSurveyFlights({ ...config, maxGsdM: survey.plan.gsdM * 1.1 }), site(e => 50 - (e > 5 ? 4 : 0)), request)
    expect(dip.reasons).toEqual(['gsd'])
  })

  test('suggests the slope under the lanes and accepts the plan that follows it', async () => {
    const config = await farm(), hill = (east: number, north: number) => 50 + .06 * east - .03 * north + (Math.hypot(east - 6, north - 6) < 2 ? 3 : 0)
    const flat = checkSurveyTerrain(createSurveyFlights(config), site(hill), { ...request, launchReliefM: .5 })
    expect(flat.suggestedGradient).toMatchObject({ usable: true })
    // Down is positive, so ground rising to the east has a negative east gradient.
    expect(flat.suggestedGradient!.gradient[0]).toBeCloseTo(.03, 2)
    expect(flat.suggestedGradient!.gradient[1]).toBeCloseTo(-.06, 2)
    const slope = site((east, north) => 50 + .06 * east - .03 * north), relief = { ...request, launchReliefM: .5 }
    const level = checkSurveyTerrain(createSurveyFlights(config), slope, relief)
    const followed = checkSurveyTerrain(createSurveyFlights({ ...config, terrain: { downAtOriginM: 0, gradient: flat.suggestedGradient!.gradient } }), slope, relief)
    expect(followed.minimumClearanceM!).toBeGreaterThan(level.minimumClearanceM! + 1)
    expect(followed.imaging!.frontOverlap).toBeGreaterThan(level.imaging!.frontOverlap + .04)
  })

  test('bare ground can only be checked as ground', async () => {
    const r = checkSurveyTerrain(createSurveyFlights(await farm()), site(() => 50), { ...request, surface: 'bare-ground' })
    expect(r).toMatchObject({ status: 'ground-only', reasons: [] })
    expect(r.limitations.join(' ')).toContain('Trees and buildings were removed')
  })

  test('checks a single mission at its first lane height and refuses unusable input', () => {
    const plan = createSurveyPlan({ ...exampleSurveyConfig(), origin: { latitudeDeg: 1, longitudeDeg: 1, ellipsoidHeightM: 100 } }), near = { ...request, clearanceM: .5, horizontalM: .3, verticalM: .1 }
    const r = checkSurveyTerrain({ plan }, site(() => 50, { cellSizeM: .1, width: 100, height: 100 }), near)
    expect(r.status).toBe('clear')
    expect(r.minimumClearanceM!).toBeCloseTo(plan.config.altitudeAglM, 3)
    for (const bad of [{}, { ...request, extra: 1 }, { ...request, clearanceM: 0 }, { ...request, surface: 'dsm' }, { ...request, minimumOverlap: { front: .5, side: .5 } }]) expect(() => checkSurveyTerrain({ plan }, site(() => 50), bad)).toThrow(TypeError)
    expect(() => checkSurveyTerrain({ plan }, site(() => 50, { cellSizeM: 10 }), near)).toThrow('too coarse')
    const local = structuredClone(site(() => 50))
    local.metadata.reference.horizontalCrs.kind = 'engineering'
    expect(() => checkSurveyTerrain({ plan }, local, near)).toThrow('UTM')
  })
})

test('the command checks the example site and refuses a changed grid', async () => {
  const example = await command(['mapping:check-terrain', ...files, '--format', 'asc', '--config', 'examples/survey-farm.json', '--sorties']).withTimeout(60000)
  expect(example.exitCode).toBe(2)
  const result = JSON.parse(example.stdout)
  expect(result).toMatchObject({ status: 'blocked', reasons: ['clearance'], raise: { withinGsd: true }, flightApproval: false })
  expect(result).toEqual(JSON.parse(JSON.stringify(checkSurveyTerrain(createSurveyFlights(await farm()), await readSurfaceGrid('asc', files[0], files[1]), JSON.parse(await readFile(files[2], 'utf8'))))))
  const mismatched = await command(['mapping:check-terrain', 'examples/terrain/field.asc', files[1], files[2], '--format', 'asc', '--config', 'examples/survey-farm.json', '--sorties']).withTimeout(60000)
  expect(mismatched.exitCode).toBe(1)
}, 120000)
