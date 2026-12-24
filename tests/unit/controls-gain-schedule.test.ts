import { expect, test } from 'bun:test'
import type { SimulatedControlInput } from '../../resources/functions/drone/controls/controller'
import { createSimulatedMultirotorController, payloadStateSchedule } from '../../resources/functions/drone/controls/controller'
import { multirotorModel } from '../../resources/functions/drone/controls/model'
import { simulateMultirotor } from '../../resources/functions/drone/controls/simulation'
import { createEstimatorReplay } from '../../resources/functions/drone/estimation/replay'
import motion from '../fixtures/estimation/motion-v1.json'

const prototypeEstimate = createEstimatorReplay(motion).advanceTo(1040).estimate
function hoverInput(nowMs = 1000): SimulatedControlInput {
  const estimate = structuredClone(prototypeEstimate)
  estimate.nowMs = nowMs
  estimate.attitude!.quaternionWxyz = [1, 0, 0, 0]; estimate.attitude!.capturedAtMs = nowMs
  estimate.localPosition!.positionM = [0, 0, -1]; estimate.localPosition!.velocityMps = [0, 0, 0]
  estimate.localPosition!.capturedAtMs = nowMs; estimate.localPosition!.predictedToMs = nowMs
  return { kind: 'simulation', enabled: true, nowMs, estimate, angularRateRadS: [0, 0, 0], rateCapturedAtMs: nowMs, target: { positionM: [0, 0, -1], yawRad: 0, issuedAtMs: nowMs } }
}
const release = (massKg: number, extra: Record<string, unknown> = {}) => simulateMultirotor({ scenario: 'hover', seconds: 20, payloadRelease: { massKg, forwardM: 0.08, releaseAtMs: 12000, ...extra } }).payload!

test('the payload-state schedule carries loaded mass, inertia ratio and the load moment until acknowledged', () => {
  let attached = true
  const schedule = payloadStateSchedule({ massKg: 0.25, forwardM: 0.08 }, () => attached)
  const m = multirotorModel, reduced = 0.25 * m.massKg / (m.massKg + 0.25)
  const loaded = schedule(0)
  expect(loaded.massKg).toBeCloseTo(m.massKg + 0.25, 12)
  expect(loaded.rateScale[0]).toBe(1)
  expect(loaded.rateScale[1]).toBeCloseTo((m.inertiaKgM2[1]! + reduced * 0.08 ** 2) / m.inertiaKgM2[1]!, 12)
  expect(loaded).toHaveProperty('torqueTrimNm', [0, 0.25 * m.gravityMps2 * 0.08, 0])
  attached = false
  expect(schedule(0)).toEqual({ massKg: m.massKg, rateScale: [1, 1, 1] })
  // A loaded hover command asks for the loaded weight and the trim moment.
  const hover = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', gainSchedule: payloadStateSchedule({ massKg: 0.25, forwardM: 0.08 }, () => true) }).step(hoverInput())
  expect(hover.desiredWrench!.thrustN).toBeCloseTo((m.massKg + 0.25) * m.gravityMps2, 9)
  expect(hover.desiredWrench!.torqueNm[1]).toBeCloseTo(0.25 * m.gravityMps2 * 0.08, 9)
  // An out-of-bounds schedule inhibits rather than flying it, and the observer refuses a schedule.
  const wild = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', gainSchedule: () => ({ massKg: 10, rateScale: [1, 1, 1] }) }).step(hoverInput())
  expect({ inhibited: wild.inhibited, reason: wild.reason }).toEqual({ inhibited: true, reason: 'invalid-gain-schedule' })
  expect(() => createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north', disturbanceObserver: 'rate-dob-v1', gainSchedule: schedule })).toThrow()
})

test('scheduling on the acknowledged release removes most of the release transient', () => {
  for (const [massKg, scheduledPeak, unscheduledPeak] of [[0.1, 0.1, 0.6], [0.25, 0.25, 1.5]] as const) {
    const none = release(massKg), scheduled = release(massKg, { schedule: 'payload-state-v1' })
    expect(none.releasedAtMs).toBe(12000)
    expect(none.peakPositionErrorAfterReleaseM).toBeGreaterThan(unscheduledPeak)
    expect(scheduled.peakPositionErrorAfterReleaseM).toBeLessThan(scheduledPeak)
    expect(scheduled.peakClimbAfterReleaseM).toBeLessThan(0.1)
    expect(none.peakClimbAfterReleaseM).toBeGreaterThan(0.25)
  }
  // A release that is never acknowledged leaves the loaded schedule flying an empty airframe: worse than none.
  const missed = release(0.25, { schedule: 'payload-state-v1', acknowledged: false })
  expect(missed.acknowledged).toBe(false)
  expect(missed.peakClimbAfterReleaseM).toBeGreaterThan(release(0.25).peakClimbAfterReleaseM)
}, 120000)

test('payload release options are bounded', () => {
  for (const payloadRelease of [
    { massKg: 0.3, forwardM: 0, releaseAtMs: 12000 },
    { massKg: 0.1, forwardM: 0.2, releaseAtMs: 12000 },
    { massKg: 0.1, forwardM: 0, releaseAtMs: 1000 },
    { massKg: 0.1, forwardM: 0, releaseAtMs: 12002 },
    { massKg: 0.1, forwardM: 0, releaseAtMs: 12000, acknowledged: false },
  ]) expect(() => simulateMultirotor({ scenario: 'hover', seconds: 20, payloadRelease: payloadRelease as never })).toThrow('payload release')
  expect(() => simulateMultirotor({ scenario: 'hover', seconds: 20, payloadRelease: { massKg: 0.1, forwardM: 0, releaseAtMs: 12000 }, plantMismatch: { massScale: 1.1 } })).toThrow('payload release')
})
