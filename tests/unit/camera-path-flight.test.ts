import { describe, expect, test } from 'bun:test'
import { planCameraPath } from '../../resources/functions/drone/cinema/path'
import { cameraPathClockRate, cameraPathFlightLimits, cameraPathFlightShapes, flyCameraPath } from '../../resources/functions/drone/cinema/path-flight'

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

  test('an operator pause slows the plan clock to a hold and resumes the same path', () => {
    const pause = { pauseAtS: 5, holdS: 6 }
    expect(cameraPathClockRate(4.99, pause)).toBe(1)
    expect(cameraPathClockRate(7, pause)).toBeCloseTo(0.5, 12)
    expect(cameraPathClockRate(10, pause)).toBe(0)
    expect(cameraPathClockRate(17, pause)).toBeCloseTo(0.5, 12)
    expect(cameraPathClockRate(30, pause)).toBe(1)
    expect(() => flyCameraPath({ interruption: { pauseAtS: 50, holdS: 6 } })).toThrow('Invalid camera path interruption')
    const plain = flyCameraPath({ case: 'dolly' }), paused = flyCameraPath({ case: 'dolly', interruption: pause })
    if (!plain.feasible || !paused.feasible) throw new Error('infeasible')
    // Two 4 s ramps each cover about 2 s of plan time, so the shot takes the hold plus 4 s longer.
    expect(paused.metrics.shotS - plain.metrics.shotS).toBeCloseTo(pause.holdS + 4, 1)
    expect(paused.interruption!.holdSamples).toBe(301)
    expect(paused.interruption!.maxHoldDriftM).toBeLessThan(0.1)
    expect(paused.interruption!.maxHoldPointingErrorRad).toBeLessThan(0.1 * Math.PI / 180)
    expect(paused.metrics.pointingErrorRad.max).toBeLessThan(0.3 * Math.PI / 180)
    expect(paused.metrics.horizontalAccelerationMps2.max).toBeLessThan(cameraPathFlightLimits.accelerationMps2 * 1.1)
    expect(paused.metrics.horizontalJerkMps3.max).toBeLessThan(cameraPathFlightLimits.jerkMps3)
    expect(paused.metrics.positionErrorM.final).toBeLessThan(0.05)
  })
})
