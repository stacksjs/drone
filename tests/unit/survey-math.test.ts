import { expect, test } from 'bun:test'
import { scaledTilt } from '../../resources/functions/drone/controls/lift-controller'
import { geodeticToNed, nedToGeodetic, quaternionFromTilt } from '../../resources/functions/drone/estimation/frames'
import { simulationLength } from '../../resources/functions/drone/estimation/simulation-math'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { importSurveyField } from '../../resources/functions/drone/mapping/field'
import settings from '../../examples/field-diagonal.json'

const model = 'scaled-tilt-v1'
const origin = { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }

test('the 1720 ms collective request uses fixed scaled arithmetic and preserves the untagged calculation', () => {
  const acceleration = [-0.001707035045797889, 0, 10.235942978494283]
  expect(simulationLength(acceleration)).toBe(Math.hypot(...acceleration))
  expect(simulationLength(acceleration, model)).toBe(10.235943120834303)
  expect(1.5 * simulationLength(acceleration, model)).toBe(15.353914681251455)
  expect(simulationLength([0, 0, 0], model)).toBe(0)
})

test('half-angle tilt agrees with the recorded roll and pitch convention across both signs and near hover', () => {
  for (const ax of [-3, -1e-10, 0, 1e-10, 3]) for (const ay of [-3, 0, 3]) for (const vertical of [1.80665, 9.80665, 17.80665]) {
    const q = scaledTilt(ax, ay, vertical)
    const expected = quaternionFromTilt(Math.atan2(ay, Math.hypot(ax, vertical)), Math.atan2(-ax, vertical))
    expect(Math.abs(Math.hypot(...q) - 1)).toBeLessThan(1e-15)
    for (const [i, value] of q.entries()) expect(Math.abs(value - expected[i]!)).toBeLessThan(1e-15)
  }
  expect(() => scaledTilt(0, 0, 0)).toThrow()
  expect(() => scaledTilt(Number.NaN, 1, 10)).toThrow()
})

test('fixture inversion round trips LOCAL_NED inside the campaign fence and rejects nonlocal angles', () => {
  for (const north of [-12, 0, 12]) for (const east of [-12, 0, 12]) {
    const geographic = nedToGeodetic([north, east, -5], origin, model)
    const [n, e, d] = geodeticToNed(geographic, origin)
    expect(Math.hypot(n - north, e - east, d + 5)).toBeLessThan(1e-8)
  }
  expect(() => nedToGeodetic([0, 0, 0], { ...origin, latitudeDeg: 1 }, model)).toThrow('simulation origin')
  expect(() => nedToGeodetic([0, 1000, 0], origin, model)).toThrow('angle domain')
})

test('survey arithmetic is explicit and restricted to raw campaigns', async () => {
  const field = await Bun.file('examples/field-simulation.geojson').text()
  const input = importSurveyField(settings, field)
  expect(createSurveyCampaign(input).config.simulationMath).toBe(model)
  expect(() => createSurveyCampaign({ ...input, simulationMath: 'scaled-tilt-v2' })).toThrow('simulationMath')
  expect(() => createSurveyCampaign(input, {})).toThrow('simulationMath')
})
