import type { ImuMeasurement, SensorVector } from '../sensors/types'
import type { Motors } from '../controls/model'
import type { MissionObservation } from '../missions/engine'
import type { NavigationMap, NavigationPose } from './perception'
import type { NavigationScene } from './sensors'
import { createSimulatedMultirotorController } from '../controls/controller'
import { createRigidBody } from '../controls/physics'
import { createPhysicsSensorFeed } from '../controls/sensors'
import { createEstimator } from '../estimation/estimator'
import { vehicleReference } from '../vehicles/measurements'
import { observeMission } from '../missions/engine'
import { detectNavigationMap } from './perception'
import { createNavigationSensorFeed } from './sensors'

/**
 * The owned closed loop shared by navigation campaigns: rigid body on a 4 ms step, physics sensor
 * feed, estimator, the 20 ms position controller and synthetic range perception at 60 ms latency.
 * Truth leaves this loop only through `truth` for evaluation. The caller decides each 20 ms which
 * position to hold, normally the navigator's command.
 */
export function createNavigationFlight() {
  const body = createRigidBody({ positionM: [0, 0, 0] })
  const feed = createPhysicsSensorFeed(0), rangeFeed = createNavigationSensorFeed(60)
  const estimator = createEstimator({ origin: { latitudeDeg: 0, longitudeDeg: 0, ellipsoidHeightM: 100 }, gravityCorrection: 'initialization-only' })
  const controller = createSimulatedMultirotorController({ headingAlignment: 'initial-simulation-north' })
  let truth = body.snapshot(), estimate = estimator.snapshot(0), sensors = feed.advanceTo(0), command: Motors = [0, 0, 0, 0]
  let map: NavigationMap | null = null, lastRangeSequence = 0
  const reference = () => vehicleReference(estimate)
  return {
    get truth() { return truth },
    get estimate() { return estimate },
    get map() { return map },
    reference,
    /** Advances plant, estimator and range perception to `nowMs`, a multiple of 4 ms. */
    advance(nowMs: number, scene: NavigationScene) {
      if (nowMs > 0) truth = body.step(command, 0.004)
      feed.capture(truth, nowMs)
      sensors = feed.advanceTo(nowMs)
      estimate = estimator.update(sensors)
      if (estimate.localPosition && estimate.attitude && estimate.health.tilt && estimate.health.localPosition) {
        const pose: NavigationPose = { reference: reference(), atMs: nowMs, positionM: [...estimate.localPosition.positionM] as SensorVector, quaternionWxyz: [...estimate.attitude.quaternionWxyz], positionSigmaM: 0.02 }
        rangeFeed.capture(nowMs, truth, pose, scene)
      }
      const packet = rangeFeed.advanceTo(nowMs)
      if (packet && packet.packet.sequence !== lastRangeSequence) {
        lastRangeSequence = packet.packet.sequence
        try { map = detectNavigationMap(packet.packet, packet.pose) }
        catch { map = null }
      }
    },
    observe(): MissionObservation { return observeMission({ estimate, authority: 'autonomous', batteryPercent: 100, onGround: truth.groundContact }) },
    /** Runs the position controller toward `holdM` and `yawRad`; call every 20 ms after `advance`. */
    control(nowMs: number, holdM: SensorVector, yawRad = 0) {
      const imu = sensors.sensors.find(s => s.kind === 'imu')?.observation
      command = controller.step({ kind: 'simulation', enabled: true, nowMs, estimate, angularRateRadS: (imu?.value as ImuMeasurement | undefined)?.angularRateRadS ?? [0, 0, 0], rateCapturedAtMs: imu?.estimatedCaptureMs ?? -Infinity, target: { positionM: holdM, yawRad, issuedAtMs: nowMs } }).motorsN
    },
  }
}
