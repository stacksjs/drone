import { expect, test } from 'bun:test'
import { checkFieldTargets, fieldRay, intersectFieldRays } from '../../resources/functions/drone/mapping/field-checks'
import type { SurveyTarget } from '../../resources/functions/drone/mapping/field-checks'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'

test('inverse radial rays recover a point with cameras facing different ways', () => {
  for (const k of [-0.2, 0, 0.125]) {
    const camera: [number, number, number, number] = [500, 300, 240, k]
    const offset = 250 * (1 + k / 4)
    const rays = [
      fieldRay(camera, [1, 0, 0, 0], [1, 0, 0], [300 + offset, 240]),
      fieldRay(camera, [1, 0, 0, 0], [0, 1, 0], [300, 240 + offset]),
      fieldRay(camera, [0, 0, 0, 1], [1, 0, 0], [300 + offset, 240]),
      fieldRay(camera, [1, 0, 0, 0], [0, 0, 0], [300, 240]),
    ]
    const point = intersectFieldRays(rays)
    expect(point[0]).toBeCloseTo(0, 10)
    expect(point[1]).toBeCloseTo(0, 10)
    expect(point[2]).toBeCloseTo(2, 10)
    expect(() => intersectFieldRays(rays.slice(1, 3))).toThrow()
    expect(() => intersectFieldRays(rays.map(r => ({ ...r, direction: [0, 0, 1] })))).toThrow()
    rays[3]!.direction = [0, 0, -1]
    expect(() => intersectFieldRays(rays)).toThrow()
  }
  expect(() => fieldRay([500, 0, 0, -1], [1, 0, 0, 0], [0, 0, 0], [500, 0])).toThrow()
})

const points: SensorVector[] = [[0, 0, 0], [0, 6, 0], [2, 3, 0], [4, 1, 0], [6, 5, 0.1]]
function survey(): SurveyTarget[] {
  return points.map((model, i) => {
    const [x, y, z] = model
    return { id: String(i), model, reference: [610000 + 3 * y, 5200000 + 3 * z, 420 + 3 * x] }
  })
}

test('withheld coordinates cannot affect their own prediction, including for planar controls', () => {
  const targets = survey()
  const exact = checkFieldTargets(targets)
  expect(exact.horizontalRmseM).toBeLessThan(1e-8)
  expect(exact.elevationRmseM).toBeLessThan(1e-8)
  const held = targets[4]!.reference
  held[0] += 3
  held[1] -= 4
  held[2] += 2
  const estimate = checkFieldTargets(targets).residuals[4]!
  expect(estimate.eastM).toBeCloseTo(-3, 8)
  expect(estimate.northM).toBeCloseTo(4, 8)
  expect(estimate.horizontalM).toBeCloseTo(5, 8)
  expect(estimate.upM).toBeCloseTo(-2, 8)
})

test('refuse ambiguous fits, repeated target IDs and non-finite inputs', () => {
  const targets = survey()
  expect(() => checkFieldTargets([...targets, targets[0]!])).toThrow()
  expect(() => checkFieldTargets(targets.slice(0, 3))).toThrow()
  expect(() => checkFieldTargets(targets.map((p, i) => ({ ...p, model: [0, i, i] })))).toThrow()
  targets[0]!.reference[0] = Number.NaN
  expect(() => checkFieldTargets(targets)).toThrow()
})

test('noisy nonplanar controls agree with independent LAPACK SVD similarity fits', () => {
  const model: SensorVector[] = [[0, 0, 4], [0, 5, 1], [3, 3, 2], [7, 2, -1], [3, 7, 0]]
  const targets = model.map<SurveyTarget>(([x, y, z], i) => ({
    id: String(i), model: [x, y, z],
    reference: [2 * z + 30 + i / 80, 2 * x + 10 - i * i / 150, 2 * y - 20 + Math.cos(i) / 12],
  }))
  // dgesvd on centred X^T Y with a proper rotation and fitted uniform scale.
  const expected = [
    [0.04070468231, -0.06791470658, -0.07308368244],
    [0.01701198797, -0.00254415825, -0.08201831488],
    [-0.00816686077, -0.02158948714, 0.03975651438],
    [-0.01375276525, -0.08583957656, 0.10233627900],
    [-0.04415019315, 0.13952428847, 0.01022379839],
  ]
  for (const [i, p] of checkFieldTargets(targets).residuals.entries()) {
    expect(p.eastM).toBeCloseTo(expected[i]![0]!, 9)
    expect(p.northM).toBeCloseTo(expected[i]![1]!, 9)
    expect(p.upM).toBeCloseTo(expected[i]![2]!, 9)
  }
})
