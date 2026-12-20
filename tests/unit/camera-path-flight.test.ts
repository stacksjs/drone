import { describe, expect, test } from 'bun:test'
import { planCameraPath } from '../../resources/functions/drone/cinema/path'
import { cameraPathFlightLimits, cameraPathFlightShapes, flyCameraPath } from '../../resources/functions/drone/cinema/path-flight'

const travel: [number, number] = [-Math.PI / 4, Math.PI / 9]

describe('flying planned camera paths', () => {
  test('the planner refuses a path the gimbal pitch travel cannot follow', () => {
    for (const c of ['dolly', 'orbit'] as const) expect(planCameraPath(cameraPathFlightShapes[c].shape, cameraPathFlightShapes[c].poiM, { ...cameraPathFlightLimits, pitchRangeRad: travel }).feasible).toBe(true)
    const steep = planCameraPath(cameraPathFlightShapes['steep-dolly'].shape, cameraPathFlightShapes['steep-dolly'].poiM, { ...cameraPathFlightLimits, pitchRangeRad: travel })
    expect(steep).toEqual({ feasible: false, version: 'camera-path-v1', reason: 'gimbal-travel', attempts: 0, peaks: null })
    expect(() => planCameraPath(cameraPathFlightShapes.dolly.shape, cameraPathFlightShapes.dolly.poiM, { ...cameraPathFlightLimits, pitchRangeRad: [0.2, -0.2] })).toThrow('Invalid camera path')
    expect(() => flyCameraPath({ case: 'spiral' as 'dolly' })).toThrow('Invalid camera path flight case')
  })

  test('a dolly and an orbit point within 0.3 degrees while the vehicle lags the plan', () => {
    for (const c of ['dolly', 'orbit'] as const) {
      const run = flyCameraPath({ case: c })
      if (!run.feasible) throw new Error('infeasible')
      expect(run.physicalFlightEnabled).toBe(false)
      // The gimbal aims from the estimate, so pointing stays tight though the position-only controller lags.
      expect(run.metrics.pointingErrorRad.max).toBeLessThan(0.3 * Math.PI / 180)
      expect(run.metrics.positionErrorM.max).toBeGreaterThan(0.5)
      expect(run.metrics.positionErrorM.final).toBeLessThan(0.05)
      // Realized horizontal motion stays near the planned limits, within 10% for acceleration.
      expect(run.metrics.horizontalAccelerationMps2.max).toBeLessThan(cameraPathFlightLimits.accelerationMps2 * 1.1)
      expect(run.metrics.horizontalJerkMps3.max).toBeLessThan(cameraPathFlightLimits.jerkMps3)
      expect(run.metrics.travelLimitedS).toBe(0)
      expect(run.metrics.goalUnavailableS).toBe(0)
    }
  })

  test('flying past the pitch travel is reported, not hidden', () => {
    const run = flyCameraPath({ case: 'steep-dolly' })
    if (!run.feasible) throw new Error('infeasible')
    expect(run.metrics.travelLimitedS).toBeGreaterThan(3)
    expect(run.metrics.maxJointRad[1]).toBeCloseTo(Math.PI / 4, 9)
    // About 56 degrees needed against 45 available.
    expect(run.metrics.pointingErrorRad.max).toBeGreaterThan(0.15)
    expect(run.metrics.pointingErrorRad.final).toBeLessThan(0.01)
  })
})
