import { expect, test } from 'bun:test'
import type { Quaternion } from '../../resources/functions/drone/estimation/frames'
import { multiplyQuaternion, quaternionEuler } from '../../resources/functions/drone/estimation/frames'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'
import { attitudeErrorVector } from '../../resources/functions/drone/vehicles/vtol/flight-controller'
import { createVtolTransitionProfile } from '../../resources/functions/drone/vehicles/vtol/transition-profile'

const yaw = (angle: number): Quaternion => [Math.cos(angle / 2), 0, 0, Math.sin(angle / 2)]

test('tilt priority keeps the roll and pitch correction independent of a large yaw error', () => {
  // A pure tilt has no body z component: 0.05 rad about a horizontal axis.
  const axis = [0.8, -0.6], half = 0.025
  const tilt: Quaternion = [Math.cos(half), Math.sin(half) * axis[0]!, Math.sin(half) * axis[1]!, 0]
  const [tx, ty] = attitudeErrorVector(tilt, true)
  for (const yawError of [0, 0.5, 1.8, -2.6, 3]) {
    const error = multiplyQuaternion(tilt, yaw(yawError))
    const [x, y, z] = attitudeErrorVector(error, true)
    expect(x).toBeCloseTo(tx, 12)
    expect(y).toBeCloseTo(ty, 12)
    expect(z).toBeCloseTo(Math.sin(yawError / 2), 12)
    // The full error vector rotates the tilt part by half the yaw error and scales it by cos(yaw/2).
    const full = attitudeErrorVector(error, false)
    const c = Math.cos(yawError / 2), s = Math.sin(yawError / 2)
    expect(full[0]).toBeCloseTo(c * tx + s * ty, 12)
    expect(full[1]).toBeCloseTo(c * ty - s * tx, 12)
  }
  // The sign of a quaternion does not change the command, and the shortest yaw is kept.
  const error = multiplyQuaternion(tilt, yaw(2.5))
  expect(attitudeErrorVector(error.map(n => -n) as Quaternion, true)).toEqual(attitudeErrorVector(error, true))
  // An inverted error has no yaw split, so it falls back to the full vector.
  expect(attitudeErrorVector([0, 1, 0, 0], true)).toEqual([1, 0, 0])
})

function calmBackHeading(headingDeg: number) {
  const profile = createVtolTransitionProfile({ electrical: true })
  const back = profile.mission.tasks.find(task => task.id === 'back')
  if (!back || back.kind !== 'vtol-mode') throw new TypeError('Missing VTOL back-hover task')
  back.headingRad = headingDeg * Math.PI / 180
  profile.faults = () => ({ windMps: [0, 0, 0] })
  let largestYawErrorRad = 0
  let largestTiltRad = 0
  const factory = profile.createSession
  profile.createSession = () => {
    const session = factory()
    return { ...session, observeIndependent(state, atMs, actuators, host) {
      session.observeIndependent?.(state, atMs, actuators, host)
      const [roll, pitch, heading] = quaternionEuler(state.quaternionWxyz)
      if (atMs > 35000) {
        largestYawErrorRad = Math.max(largestYawErrorRad, Math.abs(Math.atan2(Math.sin(heading - back.headingRad), Math.cos(heading - back.headingRad))))
        largestTiltRad = Math.max(largestTiltRad, Math.abs(roll), Math.abs(pitch))
      }
    } }
  }
  const result = runVehicleSimulation(profile, { seconds: 160 })
  return { status: result.status, fault: result.fault, reason: result.mission.reason, largestYawErrorRad, largestTiltRad }
}

// Issue #128: the calm back transition stopped on the envelope guard at -60, -45 and +45 degrees.
test('calm back transitions hold attitude when the tail weathercocks the nose off a diagonal hover heading', () => {
  for (const headingDeg of [-45, 45]) {
    const run = calmBackHeading(headingDeg)
    expect(run).toMatchObject({ status: 'completed', fault: null, reason: 'landed' })
    // The weathercock drift is still present while the vehicle returns rotor-borne.
    expect(run.largestYawErrorRad).toBeGreaterThan(1)
    expect(run.largestTiltRad).toBeLessThan(0.45)
  }
}, 120000)
