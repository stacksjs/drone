import { reserveCamera, reserveCases, reserveField } from '../../scripts/field-reserve-fixture'
import { expect, test } from 'bun:test'
import { command } from '@stacksjs/testing'
import { importSurveyField, surveyFieldGaps, surveyFieldPreview } from '../../resources/functions/drone/mapping/field'
import { createSurveyCampaign, createSurveyPlan } from '../../resources/functions/drone/mapping/planner'
import { geodeticToNed } from '../../resources/functions/drone/estimation/frames'

const config = await Bun.file('examples/field-survey.json').json()
const field = await Bun.file('examples/field.geojson').text()
const polygon = JSON.parse(field).geometry
const outline = polygon.coordinates[0]

test('a closed WGS84 polygon clips northbound imaging lanes around the interior ring', () => {
  const plan = createSurveyPlan(importSurveyField(config, field))
  const first = plan.config.boundary[0]!
  expect(first[0]).toBeCloseTo(-11.0576, 3)
  expect(first[1]).toBeCloseTo(-8.9057, 3)
  expect(plan.config.boundary).toHaveLength(4)
  expect(plan.config.holes).toHaveLength(1)
  expect(plan.areaM2).toBeCloseTo(369.28, 0)
  expect(plan.lanes.some(l => Math.abs(l.fromM[1]) < 2)).toBe(true)
  for (const lane of plan.lanes) {
    if (Math.abs(lane.fromM[1]) < 2)
      expect(Math.min(lane.fromM[0], lane.toM[0]) >= 2 || Math.max(lane.fromM[0], lane.toM[0]) <= -2).toBe(true)
  }
  const wrapped = { type: 'FeatureCollection', features: [JSON.parse(field)] }
  expect(createSurveyPlan(importSurveyField(config, JSON.stringify(wrapped)))).toEqual(plan)
  expect(createSurveyPlan(importSurveyField(config, JSON.stringify(polygon)))).toEqual(plan)
})

test('boundary import refuses conflicting, ambiguous, remote and invalid geometry', () => {
  const make = (coordinates: unknown) => ({ type: 'Polygon', coordinates })
  const feature = JSON.parse(field)
  for (const bad of [
    { type: 'FeatureCollection', features: [feature, feature] }, { ...feature, crs: null },
    { ...polygon, type: 'MultiPolygon' }, { ...polygon, crs: {} },
    make([]), make([outline.slice(1)]), make([outline.map((p: number[]) => [...p, 0])]),
    make([outline, outline]), make([outline.map(([x, y]: number[]) => [x! + 180, y])]),
    make([outline.map(([x, y]: number[]) => [x! + 0.02, y])]),
    make([[outline[0], outline[2], outline[1], outline[3], outline[0]]]),
  ]) expect(() => createSurveyCampaign(importSurveyField(config, JSON.stringify(bad)))).toThrow()
  for (const extra of [{ boundary: [] }, { holes: [] }, { origin: null }])
    expect(() => importSurveyField({ ...config, ...extra }, field)).toThrow()
})

test('gap maps preserve grid and edge locations and omit complete groups', async () => {
  const strip = await Bun.file('examples/field-strip.geojson').text()
  for (const headingDeg of [0, 15, 90]) {
    const plan = createSurveyCampaign(importSurveyField({ ...config, headingDeg }, strip))
    const { edge, missingCentresM, singleCentresM } = plan.coverage
    const gaps = surveyFieldGaps(plan)
    expect(gaps.features).toHaveLength(headingDeg === 90 ? 0 : 2)
    for (const { properties, geometry } of gaps.features) {
      expect(properties).toMatchObject({ evidence: 'planned-only', headingDeg, views: headingDeg === 0 ? 0 : 1 })
      const samples = properties.sample === 'edge'
        ? properties.views ? edge.singleM : edge.missingM
        : properties.views ? singleCentresM : missingCentresM
      expect(properties.count).toBe(samples.length)
      expect(geometry.type).toBe('MultiPoint')
      expect(geometry.coordinates).toHaveLength(samples.length)
      for (const [i, [longitudeDeg, latitudeDeg]] of geometry.coordinates.entries()) {
        const [n, e] = geodeticToNed({ ...config.origin, longitudeDeg, latitudeDeg }, config.origin)
        const [expectedN, expectedE] = samples[i]!
        expect(Math.hypot(n - expectedN, e - expectedE)).toBeLessThan(0.001)
      }
    }
  }
})

test('portable lane preview round trips every endpoint and never joins separate passes', () => {
  const campaign = createSurveyCampaign(importSurveyField(config, field))
  const preview = surveyFieldPreview(campaign)
  expect(preview.features).toHaveLength(campaign.lanes.length)
  for (const [i, lane] of campaign.lanes.entries()) {
    const feature = preview.features[i]!
    expect(feature.properties).toMatchObject({ lane: lane.id, evidence: 'planned-only' })
    expect(feature.geometry.type).toBe('LineString')
    expect(feature.geometry.coordinates).toHaveLength(2)
    for (const [j, [longitudeDeg, latitudeDeg]] of feature.geometry.coordinates.entries()) {
      const ned = geodeticToNed({ ...config.origin, longitudeDeg, latitudeDeg }, config.origin)
      const expected = j ? lane.toM : lane.fromM
      expect(Math.hypot(ned[0] - expected[0], ned[1] - expected[1])).toBeLessThan(0.001)
    }
  }
})

test('native planning binds the exact input polygon and returns a planning-only preview', async () => {
  const args = ['mapping:plan', '--sorties', '--field', 'examples/field.geojson']
  const result = await command([...args, '--config', 'examples/field-survey.json']).withTimeout(60000)
  expect(result.exitCode).toBe(0)
  const report = JSON.parse(result.stdout)
  expect(report.field.sha256).toBe(new Bun.CryptoHasher('sha256').update(field).digest('hex'))
  expect(report.field.lanes.features).toHaveLength(report.lanes.length)
  expect(report.physicalFlightEnabled).toBe(false)
  expect((await command(args)).exitCode).toBe(1)
}, 90000)

test('a rejected direction keeps the declared visit costs and names what has no price', async () => {
  const result = await command(['mapping:plan', '--sorties', '--compare-headings', '--field', 'examples/field-plot.geojson',
    '--config', 'examples/field-camera.json', '--series', 'examples/limited/survey-series.json', '--packs', 'examples/visit/survey-packs.json']).withTimeout(60000)
  expect(result.exitCode).toBe(2)
  const report = JSON.parse(result.stdout)
  expect(report.rejection).toContain('series images 23 > 10')
  expect(report.packBudget).toMatchObject({ selected: null, physicalFlightEnabled: false, inputs: { visit: { roundTripCents: 1200, processingSeconds: 900 } } })
  expect(report.packBudget.unsupported).toContain('price')
}, 90000)

test('Buddy carries disk limits through ranking and keeps recorded evidence out of alternative plans', async () => {
  const args = ['mapping:plan', '--sorties', '--compare-headings', '--field', 'examples/field-plot.geojson',
    '--config', 'examples/field-camera.json', '--series', 'examples/survey-series.json', '--packs', 'examples/survey-packs.json']
  const result = await command(args).withTimeout(60000)
  expect(result.exitCode).toBe(0)
  const report = JSON.parse(result.stdout)
  expect(report.headings.best).toMatchObject({ headingDeg: 15, flights: 2, photos: 178, totalCents: 20759,
    series: { totalBudgetBytes: 714 * 1048576, cadenceVerified: false, physicalStorageVerified: false } })
  expect(report.series.totalBudgetBytes).toBe(738 * 1048576)
  expect(report.physicalFlightEnabled).toBe(false)
  const receipt = await command([...args, '--bench', 'examples', '--bench-sha256', '0'.repeat(64)])
  expect(receipt.exitCode).toBe(1)
  expect(receipt.stderr).toContain('without --sitl-timing or --bench')
  const replay = await command(['mapping:plan', '--sorties', '--compare-headings', '--config', 'examples/survey-74wh.json',
    '--series', 'examples/survey-series.json', '--sitl-timing', 'docs/arducopter-sitl-crosshatch.json'])
  expect(replay.exitCode).toBe(1)
  expect(replay.stderr).toContain('without --sitl-timing or --bench')
}, 90000)

test('mid-latitude GeoJSON campaigns preserve the pack split at a strict reserve cutoff', async () => {
  const camera = await Bun.file('examples/field-camera.json').json()
  const series = await Bun.file('examples/survey-series.json').json()
  for (const { availableWh, ends } of reserveCases) {
    const input = importSurveyField(reserveCamera(camera, availableWh), reserveField)
    const plan = createSurveyCampaign(input, series)
    expect(plan.flights.map(f => f.lastLane)).toEqual(ends)
    expect(plan.flights.every(f => f.marginAboveReserveWh >= 0)).toBe(true)
  }
})
