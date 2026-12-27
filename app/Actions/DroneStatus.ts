import { Action } from '@stacksjs/actions'
import { defaultLimits } from '../../resources/functions/drone/safety'
import { driverProfiles } from '../../resources/functions/drone/drivers/profiles'

export default new Action({
  name: 'Drone capabilities',
  method: 'GET',
  handle() {
    return Response.json(
      { physicalFlightEnabled: false, adapters: ['simulation', 'sitl', 'telemetry-only'], drivers: driverProfiles, driverProtocols: 'shared MAVLink 2 ACK, parameter, waypoint, fence, FTP and log services with optional signing over UDP, loopback TCP and Linux receive-only serial; isolated ArduCopter 4.7.3 and PX4 1.18.0 SITL campaigns pass, physical hardware unvalidated', nativeAutopilot: 'planned', nativeRuntime: 'neutral-only bench kernel, hardware unvalidated', sensors: 'native bench acquisition, calibrated diagnostic replay, hardware unvalidated', estimation: 'owned replayable tilt and GNSS local-position bench estimator, absolute heading unavailable', controls: 'owned quad-X, fixed-wing, VTOL, helium airship, single-rotor helicopter, cold-gas spacecraft, differential/ackermann ground, planar-surface and six-axis subsea physics with estimator feedback, physical outputs inhibited', missions: 'owned v1 quad and explicit v2 vehicle graphs, replay, recovery and scoped modeled payload ACKs', vehicleEvidence: 'owned physics simulation only; native board, HIL and physical validation pending', authority: 'versioned simulation supervisor and modeled output watchdog, physical authority unavailable', subseaNavigation: 'owned modeled pressure/DVL local dead reckoning, no underwater GNSS or physical acceptance', cameraTracking: 'image-space', coordinateFrame: 'LOCAL_NED', limits: defaultLimits },
      { headers: { 'Cache-Control': 'public, max-age=60', 'Cross-Origin-Resource-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff' } },
    )
  },
})
