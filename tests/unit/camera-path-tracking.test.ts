import { describe, expect, test } from 'bun:test'
import { cameraPathFlightModel, cameraPathTrackingModel, flyCameraPath } from '../../resources/functions/drone/cinema/path-flight'

const degree = Math.PI / 180
const walking = [0.3, 0, 0] as [number, number, number]

/** Narrow the union to a flown result with tracking and handoff summaries. */
function flown(result: ReturnType<typeof flyCameraPath>) {
  if (!result.feasible) throw new Error(result.reason)
  return result as typeof result & { tracking?: NonNullable<Extract<typeof result, { tracking?: unknown }>['tracking']>, handoff?: NonNullable<Extract<typeof result, { handoff?: unknown }>['handoff']> }
}

describe('camera path subject tracking and operator handoff', () => {
  test('tracks a walking subject and coasts through a short loss without pausing', () => {
    const walk = flown(flyCameraPath({ subject: { velocityMps: walking } }))
    expect(walk.tracking!.aimedIds).toEqual(['subject'])
    expect(walk.tracking!.pointingWhileSeenRad.max).toBeLessThan(0.5 * degree)
    // One second unseen, with another person beside the subject the whole time.
    const short = flown(flyCameraPath({ subject: { velocityMps: walking, loss: { atS: 4, forS: 1 }, distractor: true } }))
    expect(short.tracking!.aimedIds).toEqual(['subject'])
    expect(short.tracking!.coastedS).toBeCloseTo(1, 1)
    expect([short.tracking!.pauses, short.tracking!.frozenS]).toEqual([0, 0])
    expect(short.tracking!.maxPointingWhileLostRad).toBeLessThan(0.5 * degree)
    expect(short.metrics.shotS).toBe(walk.metrics.shotS)
  })

  test('a longer loss freezes the aim and pauses the shot, and the same subject resumes it', () => {
    const walk = flown(flyCameraPath({ subject: { velocityMps: walking } }))
    const lost = flown(flyCameraPath({ subject: { velocityMps: walking, loss: { atS: 4, forS: 5 }, distractor: true } }))
    expect(lost.tracking!.aimedIds).toEqual(['subject'])
    expect(lost.tracking!.coastedS).toBeCloseTo(cameraPathTrackingModel.coastS, 1)
    expect(lost.tracking!.pauses).toBe(1)
    expect(lost.tracking!.abandoned).toBe(false)
    expect(lost.metrics.shotS).toBeGreaterThan(walk.metrics.shotS + 2)
    // The ramp keeps the paused vehicle within the declared motion limits.
    expect(lost.metrics.horizontalAccelerationMps2.max).toBeLessThan(0.55)
    expect(lost.metrics.positionErrorM.final).toBeLessThan(0.05)
  })

  test('a subject that does not return abandons the shot rather than aiming at anyone else', () => {
    const gone = flown(flyCameraPath({ subject: { velocityMps: walking, loss: { atS: 4, forS: 30 }, distractor: true } }))
    expect(gone.tracking!.abandoned).toBe(true)
    expect(gone.tracking!.aimedIds).toEqual(['subject'])
    expect(gone.tracking!.pausedS).toBeGreaterThan(5)
    expect(gone.metrics.shotS).toBeCloseTo(4 + cameraPathTrackingModel.abandonAfterS, 1)
  })

  test('an operator handoff returns to the subject within the servo limits', () => {
    const handed = flown(flyCameraPath({ handoff: { atS: 3, forS: 2, panRadS: 0.3 } }))
    const handoff = handed.handoff!
    // The operator panned the camera well away from the subject.
    expect(handoff.maxPointingDuringHandoffRad).toBeGreaterThan(20 * degree)
    expect(handoff.reconvergedAfterS).not.toBeNull()
    expect(handoff.reconvergedAfterS!).toBeLessThan(1)
    expect(handoff.maxJointRateRadS).toBeLessThanOrEqual(cameraPathFlightModel.gimbalRateRadS + 1e-9)
    expect(handoff.maxJointAccelerationRadS2).toBeLessThanOrEqual(cameraPathFlightModel.gimbalAccelerationRadS2 + 1e-6)
    expect(handed.metrics.pointingErrorRad.final).toBeLessThan(0.1 * degree)
  })

  test('refuses malformed subjects and handoffs', () => {
    expect(() => flyCameraPath({ subject: { velocityMps: walking }, interruption: { pauseAtS: 4, holdS: 1 } })).toThrow('Invalid camera path subject')
    expect(() => flyCameraPath({ subject: { velocityMps: [0, 0, 0.5] } })).toThrow('Invalid camera path subject')
    expect(() => flyCameraPath({ subject: { velocityMps: walking, loss: { atS: 0, forS: 1 } } })).toThrow('Invalid camera path subject')
    expect(() => flyCameraPath({ handoff: { atS: 3, forS: 60, panRadS: 0.3 } })).toThrow('Invalid camera path handoff')
    expect(() => flyCameraPath({ handoff: { atS: 3, forS: 1, panRadS: 2 } })).toThrow('Invalid camera path handoff')
  })
})
