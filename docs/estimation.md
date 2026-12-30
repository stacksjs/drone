# Owned estimator

Issue [#4](https://github.com/stacksjs/drone/issues/4) has a replayable first estimator built on the
owned [sensor stream](sensors.md). This is a Pi/Bun TypeScript bench implementation, not a board-rate
flight estimator. Issue #3 remains open for physical capture, calibration and timing evidence.

## Native Stacks CLI and library

```sh
./buddy estimator:replay tests/fixtures/estimation/motion-v1.json --at-ms 6040
bun run runtime:cli
./storage/runtime-build/cli/drone estimator:replay tests/fixtures/estimation/motion-v1.json --at-ms 6040
bun tests/fixtures/estimation/evaluate.ts
```

Buddy and the standalone executable share `defineCommand()` from `@stacksjs/cli`. Files are bounded
at 1 MiB before parsing; input uses the same sensor dataset/anchor/calibration schema. No command
opens a physical transport. The library functions and public types live in
`resources/functions/drone/estimation/`.

```ts
import { createEstimatorReplay } from './resources/functions/drone/estimation/replay'
import { createSimulator } from './resources/functions/drone/simulator'

const replay = createEstimatorReplay(dataset)
const { estimate } = replay.advanceTo(1000)
const sim = createSimulator({ estimatorReplay: createEstimatorReplay(dataset) })
```

Attach one fresh sensor or estimator replay, starting at zero. Every accepted/rejected sensor event
and anchor refresh reaches the estimator in receipt order. Large playback steps produce the same
result as fine steps, and pause freezes playback. The simulator's `estimate` and `sensors` fields
are diagnostic; its ideal kinematic `telemetry` and behavior decisions remain separate.

For a live application, `createEstimator({ origin? })` exposes `update(sensorSnapshot)`,
`snapshot(monotonicMs)` and `reset(monotonicMs)`. Update accepts qualified output from
`createSensorPipeline().snapshot()`, including its boot token and clock. A snapshot advances the
consumer clock, so later input cannot be older than that snapshot. Use one receipt-ordered consumer.
Retained samples update mapped epochs and expiry after clock refreshes without being integrated twice.
Output is cloned; caller mutations cannot alter state. Events retain the latest 20 reset reasons.

## Attitude convention and observability

The unit Hamilton quaternion is `[w,x,y,z]` and rotates BODY_FRD vectors into a gravity-aligned
reference with arbitrary initial yaw. It is explicitly `GRAVITY_ALIGNED_RELATIVE_YAW`, not a
north-referenced quaternion. Positive body angular rates follow the right-hand rule. Euler output
uses roll/pitch/yaw in radians with `Rz(yaw) Ry(pitch) Rx(roll)` convention. Euler angles are diagnostic
and singular at pitch ±90 degrees; use the quaternion for orientation arithmetic.

Initialization needs at least 20 consecutive samples spanning 380 ms:

- Gravity norm within 5%, or five declared accelerometer sigmas if wider.
- Angular speed below 0.1 rad/s, or five declared gyro sigmas.
- Acceleration changes within 0.1 m/s², or five sigmas of a difference.

The declared sigmas come from the IMU calibration's noise. A clean fixture keeps the recorded
thresholds. This is an apparent-rest heuristic, not proof that linear acceleration is zero.

The mean gyro rate over the alignment window is taken as gyro bias and subtracted from then on.
Only the part beyond three standard errors of the declared gyro noise is removed, because
subtracting a noise-only mean would add drift rather than remove it. The bias survives tilt resets
until the next alignment.

A [declared sensor sweep](controls.md) found these thresholds too strict, and the missing bias
removal, before either was changed.

### GNSS-acceleration attitude aiding

`createEstimator({ gravityCorrection: 'gnss-acceleration' })` corrects tilt and learns gyro bias in
flight, which the recorded `initialization-only` mode cannot. Every accepted GNSS fix compares two
mean specific forces over the same capture-time baseline of about 0.5 s:

- **Predicted:** the accelerometer, rotated to NED by the current attitude.
- **Implied:** the change in GNSS velocity divided by the baseline, minus gravity.

The normalized cross product of the two is a small attitude error in NED. Each fix:

- Rotates the attitude 5% of the way.
- Moves the gyro bias by 0.05 rad/s per radian of the error in body axes, within ±0.2 rad/s.
- Rejects errors above 0.2 rad and counts them. Fewer than 80% of the expected IMU samples in the
  baseline skips the fix.

`gnssAccelerationAiding` declares these constants. The snapshot adds `attitudeAiding` with the
learned bias and the correction and rejection counts, only in this mode. The other modes are
unchanged, and the retained controls evidence is byte-identical.

Results with a [30 mrad/s noisy, 20 mrad/s biased gyro](controls.md#gnss-acceleration-aiding):

- At rest for 30 s, the learned roll and pitch bias converge within about 10 s, then wander within
  about 5 mrad/s of truth. Tilt stays within 0.02 rad. The recorded mode drifts past 0.2 rad.
- Yaw bias is not observable from gravity and stays unlearned. It becomes partly observable only
  under horizontal acceleration.

The aiding is still a complementary filter, not the covariance-weighted [inertial EKF](#full-covariance-inertial-ekf).
It trusts GNSS velocity to define acceleration, so a GNSS velocity error becomes a tilt error through
the rejection gate. It assumes the accelerometer measures only specific force at the body origin.
Accelerometer bias tilts the result by about bias over gravity, roughly 0.02 rad for 0.2 m/s². Calibrated gyro samples then propagate the
quaternion using the exponential of body rate. Propagation, gap checks and alignment duration use
board-monotonic capture-time deltas, so a host clock-anchor correction cannot add a false rotation. A proportional cross-product correction (gain
2 /s) aligns predicted down with negative measured specific force while its norm is within 15%
of standard gravity. Outside that range, gravity correction is suppressed and flagged.

There is no compass or other heading observation in the sensor profile. Absolute yaw and its
covariance cannot be inferred from gravity or assumed from GNSS course. `absoluteHeading` and
`navigation` stay false. Relative yaw drifts with residual gyro bias; a 0.02 rad/s bias gives 0.08 rad
drift over four seconds in the test. Attitude covariance is null. An optional `gravityCorrection: 'initialization-only'` disables post-alignment gravity feedback
for the explicitly assumed-heading [control physics experiment](controls.md). The default remains
`norm-gated`. This mode is gyro propagation, not a remedy for physical observability or bias drift.
Beyond the stationary capture above and the opt-in GNSS-acceleration aiding, no in-flight gyro bias learning, coning
correction, accelerometer dynamic rejection beyond the norm heuristic, Earth-rate or lever-arm
model is claimed.

## Fixture IMU-aided prediction

The optional `createEstimator({ gravityCorrection: 'initialization-only',
positionPrediction: 'fixture-imu' })` mode is confined to synthetic fixture evidence. It
assumes the initial relative-yaw frame points north; it does not observe absolute heading or
qualify physical inertial navigation. Handshake evidence is rejected. The normal estimator
and existing profiles keep constant-velocity prediction.

This mode rotates qualified calibrated specific force through the estimated attitude, adds
gravity and propagates the three position/velocity blocks between GNSS corrections. It retains
the actual GNSS capture epoch separately from prediction time. Repeated sensor refreshes do
not integrate a sample twice. Its bounded history holds at most 128 samples, with a 50 ms
IMU interval limit, 80 ms IMU age limit, 1.5 second GNSS age limit and at most 1 ms declared
epoch uncertainty. This mode requires a fixed capture-to-local epoch mapping; retiming
retained samples withdraws prediction and changes its reference. Vehicle controllers retain
their stricter freshness limits.

Process variance combines calibrated force variance with an assumed 0.03 rad attitude error.
The acceleration error is held across each GNSS prediction interval rather than treated as
independent on every IMU sample. These are fictional model assumptions, not measured attitude
covariance or validated error bounds. Cross-axis correlations, bias learning and physical heading alignment remain unqualified.
The `fixture-imu-v1` constants appear in the planned VTOL case's navigation evidence.

IMU loss or malformed dense vectors withdraws inertial position without falling back to a
fresh-looking constant-velocity result. A new GNSS fix after unavailable inertial history may
initialize a new position reference. The reset counter changes, so a controller bound to the
previous reference cannot silently resume.

## Full-covariance inertial EKF

`createInertialEkf(noise, initial)` in `resources/functions/drone/estimation/inertial-ekf.ts`
is a separate error-state Kalman filter for fixture and simulation evidence. It is not wired to
the physical receive-only path, the vehicle controllers or any actuator, and every snapshot
reports `physicalFlightEnabled: false` with `evidence: 'fixture-simulation'`.

The nominal state is LOCAL_NED position and velocity, the BODY_FRD to NED quaternion, gyro bias
and accelerometer bias. The 15-element error state `[dp, dv, dtheta, dbg, dba]` uses a local
attitude perturbation, `q_true = q * exp(dtheta)`. Gravity is +9.80665 m/s² on NED down.

- `predict({ atUs, angularRateRadS, specificForceMps2 })` integrates bias-corrected rates and
  force over the interval since the previous sample and propagates the full 15 by 15 covariance
  with the discrete error-state transition and noise densities (white noise plus bias random walk).
- `correctGnss()` fuses position and velocity at the current filter epoch with the antenna lever
  arm declared as zero. `correctHeading()` fuses yaw from a declared calibrated source.
- Each update gates the normalized innovation squared against the full innovation covariance
  (chi-square 99.9%: 22.458 for six GNSS terms, 10.828 for heading). A gated or non positive
  definite innovation leaves the state untouched and is counted as rejected.
- Updates use Cholesky solves, the Joseph covariance form, symmetrization and the attitude reset
  Jacobian `I - [dtheta/2]x` after injection. Lost positive definiteness invalidates the filter.
- An IMU gap above 50 ms, time reversal or malformed sample invalidates the filter. It stays
  invalid until the caller restores a saved state; it never resumes on its own.

Without a heading source, yaw is only as observable as the motion makes it. The stationary test
shows the yaw standard deviation growing at every checkpoint while tilt stays below 0.01 rad;
`headingObserved` stays false. This filter does not change the existing estimator's
`absoluteHeading` health, which still has no compass input.

### GNSS lever arm, compass heading and yaw reset

A GNSS sample may declare `antennaBodyM`, the antenna phase centre in BODY_FRD metres from the
IMU. The measurement model is `p + R l` for position and `v + R (w x l)` for velocity, with
Jacobians for attitude and gyro bias. Over six seeded 20 second runs with a 0.6 m lever arm,
ignoring it gave more than twice the final position error of the declared model, while the
declared model stayed inside the 99% NEES bound. The lever arm must still be measured on the
airframe; nothing here infers it.

`correctMagnetometer({ fieldBodyGauss, sigmaGauss, referenceNedGauss })` takes a calibrated
body field and the expected local NED field, for example a declared World Magnetic Model
evaluation. It levels the measured field with the current tilt and fuses only yaw, so a disturbed
field cannot tilt the estimate. Declination is the reference field's east angle. The heading
variance combines field noise across the horizontal component with tilt error scaled by the
tangent of the inclination. A sample is refused as `magnetic-disturbance` when its norm departs
from the reference by more than 15% or its inclination by more than 0.17 rad. A reference with
less than 0.05 G horizontal field is refused as invalid.

`calibrateMagnetometer(samples, { fieldGauss, maximumResidualGauss? })` in
`magnetometer-calibration.ts` fits hard and soft iron from raw samples taken while the sensor is
tumbled in a uniform field. It solves the nine-term ellipsoid by least squares and returns the
hard-iron offset and a symmetric soft-iron correction scaled to the declared field strength, so
`applyMagnetometerCalibration()` output can feed `correctMagnetometer()`. The fit only recovers
soft iron up to a rotation, so a residual misalignment between magnetometer and IMU axes must be
measured separately. It refuses fewer than 50 samples, samples that do not span all three axes
(smallest normalized direction-scatter eigenvalue below 0.05, as with rotation about one axis), a
quadric that is not an ellipsoid, a condition ratio above 25 or an RMS residual above the
tolerance (default 0.02 G). With 400 tumbled samples and 2 mG noise the synthetic test recovers
hard iron within 4 mG and soft iron within 1% of the identity, and the calibrated readings give
the filter the true heading within 0.02 rad, while the same raw readings are refused as disturbed.

`headingObserved` is true only while the newest fused heading is at most one second old at the
filter epoch, and `headingAgeUs` reports that age. When the compass stops, heading expires and
yaw uncertainty grows again. Gated heading updates increment `consecutiveHeadingRejections`. The
filter never resets yaw by itself. A supervisor may call `resetYaw({ yawRad, variance })`, which
rotates the estimate about NED down, keeps tilt and position, replaces the yaw variance, drops
yaw cross-covariance and increments `yawResets` so consumers can see the discontinuity. A
qualified magnetic model, magnetometer-to-IMU alignment, motor current interference and physical
calibration and disturbance campaigns remain open.

### Barometric height and vertical datum

`createInertialEkf(noise, initial, { barometer })` appends a 16th state, the pressure-reference
offset, and enables `correctBarometer({ heightM, variance })`. The model declares its datum and
never guesses it:

- `datum: 'ellipsoid'` or `'geoid'`, `originEllipsoidHeightM` of the fixed NED origin and, for the
  geoid datum, `geoidSeparationM` (N, geoid above ellipsoid) for the operating area.
- Predicted barometric height is `originEllipsoidHeightM - down - N + offset`. The offset is a
  random walk (`offsetWalk`, m/sqrt(s)) observable only through GNSS height.
- `declareBarometerStep(stepM)` records a known reference change, such as a new pressure
  setting, by moving the offset with the measurement. Vertical position does not jump.
- An undeclared jump is gated and counted in `consecutiveRejections`. The filter does not
  re-anchor on its own. `resetBarometerOffset(sample)` re-anchors the offset to one sample and
  drops its correlation without moving vertical position, and increments `resets`.

In three seeded runs with GNSS lost halfway through, barometric fusion kept the vertical RMS error
over the outage at 0.10 to 0.19 m against 0.39 to 0.49 m without it. With GNSS throughout, the
offset estimate landed within 0.15 m of the true 3 m with a 0.13 m sigma. A barometer declared as
ellipsoid-referenced while reporting geoid height was gated on all 200 samples and left the state
unchanged. Weather, temperature, airflow and ground-effect pressure errors are not modelled, and
the geoid separation must come from a declared model for the operating area.

### Optical flow and rangefinder aiding

`createInertialEkf(noise, initial, { opticalFlow })` declares a downward flow sensor with a
co-located rangefinder, both looking along BODY_FRD +z from `sensorBodyM`, over flat ground at
LOCAL_NED down `groundDownM`. Terrain is part of the declaration and is not estimated.

- `correctRange({ rangeM, variance })` fuses the distance along body +z, predicted as height over
  the ground divided by the cosine of the tilt, including the sensor lever arm.
- `correctOpticalFlow({ flowRadS, variance })` fuses the ground line-of-sight rate the image
  measures in body x and y, flow = [v_y / range - w_x, -v_x / range - w_y], with v the sensor
  velocity in BODY_FRD and w the body rate. The filter removes rotation with its own
  bias-corrected gyro, so the declared variance must include one gyro sample's noise. The sample
  is taken to be at the current filter epoch.
- Both use analytic Jacobians over position, velocity, local attitude error and gyro bias; a unit
  test checks every column against central differences. Gates are the 99.9% chi-square quantiles
  (13.816 for flow, 10.828 for range).
- A sample beyond `maximumTiltRad`, below the ground or outside `[minimumRangeM, maximumRangeM]` is
  refused as `outside-flow-geometry` without touching the state. `snapshot().opticalFlow` counts
  accepted flow and range updates, geometry refusals and consecutive rejections.

The fixture in `tests/fixtures/estimation/optical-flow.ts` flies 8 m over the declared ground with
GNSS for 15 s and then only IMU, 20 Hz flow and 20 Hz range for 25 s. Across 20 seeds the average
flow NIS was 2.010 over 15,978 updates, inside its two-sided 99.8% band [1.951, 2.049]. The
20-run average NEES over position, velocity and attitude stayed between 8.06 and 10.36 at all 25
one-second outage checkpoints, inside [6.35, 12.22]. Final horizontal RMS error was 2.09 m against
76.0 m for the same filter without flow, and vertical RMS error 0.010 m against 6.45 m. Horizontal
position still drifts slowly, because flow observes velocity, not position. Textureless or
reflective ground, low light, sensor focus, integration timing, sloped or moving terrain and
measured sensor noise are not modelled.

### Flow quality and scale

`flow-quality.ts` sits in front of `correctOpticalFlow`.

- **Quality:** `createFlowQualityQualifier(baseVariance, policy?)` reads the sensor's reported image
  quality (0 to 255).
  - Refuses quality below 60, or image flow above 7 rad/s, where the sensor saturates.
  - Scales variance by (255 / quality) squared.
  - After a refusal, waits for 5 good samples in a row.
- **Scale:** `estimateFlowScale(pairs)` fits measured = scale x R(rotation) x predicted by least
  squares, against the flow the filter predicts while GNSS holds velocity. `applyFlowScale`
  divides the scale out. The rotation is reported but not applied, because it absorbs the
  filter's heading error as well as any sensor mounting yaw.

```sh
bun tests/fixtures/estimation/flow-quality-campaign.ts
```

The campaign reuses the flow fixture with an 8% lens scale error. From 22 s to 30 s of the GNSS
outage it crosses low-texture ground: reported quality falls to 25 to 55, flow noise grows by
0.08 rad/s and one sample in ten reads zero. The qualified filter calibrates during the GNSS
segment without fusing flow there, then fuses only what the qualifier admits. Seed 11, horizontal
error and its worst ratio to the filter's own sigma during the outage:

| Sensor faults | Declared variance only | Calibrated and qualified |
| --- | --- | --- |
| None | 1.61 m, 1.06 | 1.09 m, 0.75 |
| 8% scale error | 4.80 m, 3.41 | 1.09 m, 0.75, scale fitted as 1.068 |
| Low texture | 2.54 m, 2.13, 63 samples gated | 2.24 m, 1.38, 165 samples refused before fusion |
| Both | 4.13 m, 3.49 | 2.24 m, 1.38 |

Three findings shaped the calibration:

1. **Gyro averaging:** the prediction must use the gyro averaged over the sensor's 50 ms
   integration interval. One 10 ms gyro sample carries 0.03 rad/s of noise against about
   0.19 rad/s of flow, which pulled the fitted scale toward zero.
2. **No fusion during calibration:** fusing uncalibrated flow while calibrating lets the filter's
   velocity lean toward the scaled flow, hiding part of the error.
3. **Fitting rotation with scale:** a plain dot-product fit reads scale times the cosine of the
   filter's heading error. That was 2% low across seeds.

With all three, the fitted scale averaged 1.071 against 1.08 over 8 seeds, and 0.989 against 1.0.
That is still about 1% low, which is the expected pull of the reference velocity's own noise,
roughly velocity error over speed. A slower or noisier reference calibrates worse.

Quality thresholds, the variance law and the zero-flow failure are declared, not measured from a
sensor. Terrain slope, moving ground and calibrated camera-to-body transforms remain open.

### Visual velocity, camera extrinsics and latency

`ekf.correctVisualVelocity({ velocityCameraMps, variance, extrinsics })` fuses a camera-centre
velocity in the camera frame, as a visual-inertial odometry front end reports it:
v_c = C^T (R^T v + w x l).
- **Mount:** C is the declared camera-to-body rotation and l the camera position in BODY_FRD.
- **Jacobian:** `predictVisualVelocity` gives the analytic Jacobian, and a unit test checks every
  column against central differences.
- **Late samples:** the delayed wrapper's `visualVelocity(sample, capturedAtUs)` fuses a late sample
  at its capture epoch.

`vio-calibration.ts` fits the mount rotation and the latency.

- **Rotation:** `estimateCameraRotation` solves Wahba's problem with Horn's quaternion method. It
  refuses when the vectors do not span two directions.
- **Latency:** `estimateCameraLatency` searches candidate latencies, fitting the rotation at each
  and keeping the smallest residual.

```sh
bun tests/fixtures/estimation/vio-campaign.ts
```

The campaign has a forward camera pitched 30 degrees down, 12 cm ahead of the IMU. Its velocity
arrives 60 ms after capture. The declared mount is 3 degrees off in yaw and 2 in roll, and visual
velocity is fused only after GNSS is lost at 15 s. Over 8 seeds:

| Fusion | RMS final horizontal error | Worst error over own sigma, mean |
| --- | --- | --- |
| Declared mount, fused at arrival | 2.44 m | 3.04 |
| Calibrated mount and latency | 1.78 m | 1.82 |
| True mount and latency | 1.77 m | 1.83 |

Three attempts led to that calibration:

1. **From velocity:** fitting the mount from camera velocity against the filter's body velocity
   failed, with 0.3 to 5 degrees of error and latency anywhere from 50 to 110 ms. A filter heading
   error rotates the body velocity exactly as a mount yaw error would, so velocity alone cannot
   separate them.
2. **From angular rate:** the camera's angular rate against the gyro, omega_body = C omega_camera,
   does not involve heading. The fit centres both sets so a residual gyro bias is not read as
   rotation, and averages the gyro over a window centred on each epoch. Over the trajectory's
   gentle 0.2 rad/s rates it still erred by 0.3 to 1.1 degrees, because a 60 ms shift changes
   those rates by less than the noise.
3. **With a manoeuvre:** a 10 s rotation manoeuvre under GNSS, 0.8 rad/s at 0.7 Hz on all axes,
   makes both observable. Every seed recovered the 60 ms latency, and the mount to within 0.08 to
   0.37 degrees.

The manoeuvre is part of the calibration procedure, as camera-IMU calibration tools require. The
lever arm stays declared. Real VIO scale drift, feature loss and the front end's own covariance
are not modelled.

### High-rate IMU deltas with coning and sculling

`createImuDeltaAccumulator(startUs)` in `resources/functions/drone/estimation/imu-delta.ts`
combines the integrated increments many IMUs report at high rate (for example 1 kHz) into one
navigation update. `predictDelta(delta)` propagates the inertial EKF from that result. Summing
device increments is anti-aliased: vibration above the navigation rate integrates to zero instead of
folding into an apparent low-frequency rate as point samples do. Body axes still move inside the
interval, so the accumulator applies Savage's recursive coning and sculling corrections (AIAA
JGCD 21(1) and 21(2), 1998) and adds the second-order rotation of each increment's force, which
Savage's first-order velocity form leaves as a vertical bias when gravity dominates.

- The delta angle is the rotation vector from the start body frame to the end body frame. The
  delta velocity is the specific-force change resolved in the start body frame.
- An increment that is malformed, reversed, more than 10 ms after the previous one or beyond 64
  increments or 50 ms per update is refused and changes nothing. After a gap `restart` discards
  the partial interval and slope history. A delta that does not start at the filter time
  invalidates the filter (`imu-delta-discontinuity`), so skipped motion is never bridged.
- Bias, scale factor and misalignment are not removed by the accumulator. The EKF subtracts its
  bias estimates over the interval and uses the same noise densities as `predict`.

`tests/unit/imu-delta.test.ts` checks against analytic coning and sculling motions whose
increments and true deltas come from Gauss-Legendre quadrature in
`tests/fixtures/estimation/imu-motion.ts`:

| Case, 1 kHz increments, 100 Hz updates | Summed | Compensated |
| --- | --- | --- |
| Coning, 0.02 rad at 10 Hz, attitude drift after 1 s | 8.1e-4 rad | 1.5e-8 rad |
| Sculling, 0.02 rad and 5 m/s² at 10 Hz, worst interval velocity | 1.8e-4 m/s | 3.2e-8 m/s |
| Coning under gravity, 0.01 rad at 20 Hz, vertical velocity over 0.2 s | 4.8e-5 m/s | under 5e-7 m/s |

In 10 s of unaided EKF prediction for a hovering vehicle with 0.01 rad coning at 20 Hz and 45 Hz,
100 Hz point samples of rate and force alias to more than 1 m of position error. Summed increments
drift more than 0.01 rad in yaw. Compensated deltas stay below 1e-4 rad and 1 mm. The motions are
analytic and noise free. They do not establish a sensor's own integration, filtering, clipping or
timestamp behaviour, which #3 must measure.

#### Native port

`firmware/runtime/include/imu_delta.hpp` is the same algorithm for the board kernel. It uses single
precision, because the Pico 2 FPU has no double. The limits are compared in integer microseconds.

- State is at most 96 bytes. Each call does a fixed amount of work with no allocation or loop over history.
- The compiler refuses a stack frame over 256 bytes and any promotion to double. CI also checks that the
  board object calls no soft-double or allocation routine.
- `tests/unit/imu-delta-native.test.ts` feeds the same 1 kHz increments to both. Over the three motions
  above, every delta agrees within 1e-8 rad and 5e-8 m/s, and both refuse the same bad input.
- Against the exact coning motion, attitude drift stays under 5e-7 rad after 1 s. Summing gives 8.1e-4 rad.

[Time it on a board](runtime.md#time-imu-delta-accumulation) with the delta bench image. No board
execution time or stack high-water has been measured.

### Monte Carlo consistency

```sh
bun tests/fixtures/estimation/inertial-monte-carlo.ts 30
```

The campaign draws initial errors, true biases, bias random walks and IMU/GNSS noise from the
declared model, then flies an excited 40 second trajectory at 100 Hz IMU and 5 Hz GNSS. The truth
generator owns its quaternion arithmetic and reads no filter internals. For seed 20261219 and
30 runs, the average NEES (15 degrees of freedom) stayed inside the 99% chi-square band
[12.55, 17.70] at all 40 one-second checkpoints, with a time average of 15.71. Average GNSS NIS
was 6.03 for six terms and 7 of 6,000 honest updates were gated. Final RMS yaw error was
0.017 rad from a 0.3 rad initial sigma.

### RTK fix quality

`createGnssQualityQualifier(policy?)` in `gnss-quality.ts` turns a receiver's fix report (fix kind,
satellites, PDOP, reported accuracies, correction age and RTK baseline) into the variances the
filter fuses. `qualifiedGnssSample` builds the EKF sample from it, or returns null.

- **Floors:** reported accuracy is a lower bound, never trusted below a floor for the fix kind:
  1 cm plus 1 ppm of baseline for RTK fixed, 0.2 m float, 0.5 m DGNSS and 2 m single. Vertical is
  twice horizontal.
- **Downgrades:**
  - RTK with fewer than 8 satellites is treated as DGNSS.
  - RTK corrections older than 10 s, or DGNSS corrections older than 30 s, mean a single fix.
  - A fixed baseline beyond 20 km is treated as float.
  - No fix, fewer than 6 satellites or PDOP above 4 is refused.
- **Re-acquisition:** a fixed solution is withheld until it has held for 2 s after any other state.
  Any break restarts the hold.

```sh
bun tests/fixtures/estimation/rtk-campaign.ts
```

The seeded campaign reuses the Monte Carlo truth and IMU with a 2 km RTK stream. The stream goes
fixed, then has 6 s of float, 1.6 s of wrong-integer "fixed" with a constant offset, then the
correct fix. The worst horizontal error is compared with the filter's own horizontal sigma over
the 6.6 s after float ends:

| Wrong-fix offset | Fusion | Max error | Worst error over own sigma |
| --- | --- | --- | --- |
| 0.06 m | receiver's reported accuracy | 0.06 m | 4.9 |
| 0.06 m | re-acquired fix at float precision | 0.09 m | 1.4 |
| 0.06 m | withheld (default) | 0.32 m | 1.35 |
| 0.38 m | receiver's reported accuracy | 0.20 m | 1.6, 8 epochs gated |
| 0.38 m | re-acquired fix at float precision | 0.20 m | 3.1, none gated |
| 0.38 m | withheld (default) | 0.32 m | 1.35 |

No single treatment wins:
- **Small wrong fix:** it passes the EKF gate at the receiver's claimed precision, so the filter
  becomes overconfident.
- **Large wrong fix:** float precision widens the gate enough to let it through, although fixed
  precision would have rejected it.
- **Withholding:** the only treatment that stays consistent in both cases. It costs a 2 s
  dead-reckoning gap, hence the larger absolute error, so it is the default. The `reacquisition`
  policy selects `fixed` or `float` instead.

All the numbers are simulated. Real ambiguity-resolution behaviour, wrong-fix rates and floors
depend on the receiver and site, and need recorded receiver logs against a surveyed reference.

### Multi-receiver GNSS fault isolation

`createGnssFaultIsolator(receiverIds, policy?)` in `gnss-isolation.ts` decides each epoch for two
or more receivers. `ekf.testGnss(sample)` gives the innovation test against the prior without
fusing, counting or changing state. Each receiver is tested against the filter and, by the
chi-square of their position difference, against every other receiver.

- **Outvoted receiver:** a receiver fails the filter gate and disagrees with one that passes. After
  3 such epochs in a row it is isolated. It rejoins after 25 clean epochs (5 s at 5 Hz).
- **Outvoted by a majority:** with three or more passing receivers, one that disagrees with every
  member of an agreeing strict majority is left out and collects the same votes. The majority is
  fused.
- **Unattributable disagreement:** receivers pass the filter but disagree with each other, and no
  such majority exists. All are withheld for that epoch.
- **Common mode:** every receiver fails the filter but they agree with each other. The filter is
  suspect, for example from an IMU fault. After 5 such epochs the isolator returns `reinitialize`
  with the receivers' consensus position and velocity.

```sh
bun tests/fixtures/estimation/gnss-isolation-campaign.ts
```

The seeded campaign injects one fault at 15 s. The plain filter fuses every receiver through its
own gate; the isolated one follows the decisions and reinitializes with a widened 1 m/s2
accelerometer bias sigma. Worst horizontal error after the fault, seed 20261221:

| Fault | Plain filter | With isolation |
| --- | --- | --- |
| 5 m jump on one of two receivers | 0.24 m | 0.24 m, isolated after 0.6 s |
| 0.3 m/s drift on one of two | 0.59 m | 0.60 m |
| 0.3 m/s drift on one of three | 0.35 m | 0.26 m, isolated after 7.2 s |
| 1.5 m/s2 accelerometer step | 280 m, every fix gated out | 0.97 m, one reinitialization |

Across 8 more seeds the accelerometer step reached 318 m without isolation and at most 1.06 m with
it. Over 20 fault-free seeds, 4 of 4,000 epochs were withheld, with no isolation and no
reinitialization.

- **Jump:** the EKF gate already rejects it. Isolation only keeps the receiver out.
- **Slow drift:** this is the hard case. It stays inside one epoch's noise until it is metres off,
  so it pulls the filter before any test sees it. Two receivers cannot attribute it at all, and a
  third only after several seconds.
- **Averaging across epochs:** this would detect drift sooner on this simulator's white noise. Real
  GNSS errors are correlated over minutes, so it would also raise false faults. It is left out
  until recorded receiver errors can size it.

### Redundant IMU lanes

`createEstimatorLanes(noise, initial, laneIds, policy?)` in `estimator-lanes.ts` runs one inertial
EKF per IMU, all fed the same GNSS.

- **Score:** each lane keeps an exponentially weighted mean of its GNSS NIS per degree of freedom.
  A consistent lane averages about 1, and a gated innovation still counts.
- **Switching:** the primary switches to a lane that scores at least 2 lower for 5 GNSS updates in
  a row. A lane whose prediction fails is dropped at once.
- **Limit:** with two lanes, a GNSS fault raises both scores together, so the margin keeps the
  primary. Lanes isolate IMU faults, not GNSS faults; the receiver isolator above handles those.

```sh
bun tests/fixtures/estimation/imu-lanes-campaign.ts
```

Two IMUs with independent biases and noise share the Monte Carlo truth. IMU `b` starts as primary
and fails at 15 s, and GNSS runs throughout. Over 8 seeds:

| Fault on IMU b | One filter on IMU b, least worst error | Lanes, worst error | Slowest switch |
| --- | --- | --- | --- |
| 1.5 m/s2 accelerometer step | 235 m | 1.90 m | 1.6 s |
| Gyro frozen at its last output | 1,172 m | 1.91 m | 4.2 s |
| 0.05 rad/s yaw gyro bias step | 519 m | 1.89 m | 7.8 s |

In each case the single filter gates out every GNSS fix once its prediction runs away, and never
recovers. Over 20 fault-free seeds the lanes never switched.

Lanes multiply the filter cost by the number of IMUs. A real IMU set also needs per-IMU mounting
rotations and lever arms, shared vibration and clipping faults, and native scheduling, none of
which is modelled here.

### Delayed and out-of-sequence measurements

`createDelayedInertialFusion(ekf, { historySamples?, epochToleranceUs? })` in
`inertial-delayed.ts` wraps the filter. Feed every IMU sample through `imu()` and give each fix
its capture epoch: `gnss(sample, capturedAtUs)` or `heading(sample, capturedAtUs)`. It keeps the
predicted state for up to 256 IMU samples (at most 2,048) with the measurements fused at each.
A late measurement rewinds to the nearest retained sample within 5 ms of its capture time,
fuses everything at that epoch in capture order and replays every newer IMU sample and earlier
fused measurement. The result equals the state of a filter that received the fix on time.

- A capture time older than the history, more than the tolerance in the future or between
  retained samples is refused with a distinct reason and leaves the state untouched.
- A gated late fix is removed from history, so later replays cannot resurrect it.
- An IMU gap, reversal or malformed sample invalidates the wrapper as it does the filter.

Tests reproduce the on-time filter to nine decimal places for 300 ms delivery delay and for pairs
delivered newest first. Fusing the same 400 ms late fixes at arrival time gives more than twice
the position error of the compensated filter over four seeded runs. The capture epochs here come
from the simulator. Physical PPS or TIM-TP alignment of GNSS epochs remains open in #3.

Consistency shows that the reported covariance matches the error of this simulated model. It
does not show that the noise model, timing or biases describe a physical IMU or GNSS receiver.
The zero-order hold integration is shared with the truth generator, so discretization error is
not measured. Measured noise, lever arms, delays and an independent reference remain open in #3
and #4.

## Local position, height and covariance

WGS84 latitude/longitude and **ellipsoid** height convert through ECEF to a fixed local NED tangent
frame. Origin is explicit configuration, or the first qualified GNSS fix. North/east/down are metres;
velocity is m/s. MSL height is never substituted for ellipsoid height. Fix-local velocity axes are
rotated into the origin's NED axes, including near poles and across longitude changes. The origin
persists through resets; create a new estimator to establish a different frame. Fixes beyond 5 km
from the origin are rejected rather than silently rebasing.

By default, the GNSS filter uses independent `[position, velocity]` blocks for N/E/D with constant-velocity
prediction and assumed acceleration standard deviation 2 m/s². Each correction uses sensor-reported
position/velocity variances. Rotation keeps their diagonal terms; cross-axis correlations are
ignored. Returned blocks include position variance, position-velocity covariance and velocity
variance. This is model-dependent approximate covariance, not validated error bounds or a tightly
coupled inertial EKF. The default and physical receive-only path do not integrate accelerometer data into translation while heading is unobserved.

A sum of normalized position and velocity innovations above 36 rejects the entire fix and
invalidates position health until a later accepted fix. The gate uses marginal variances, not the
full correlated innovation matrix. Stale predictions stop at 1.5 seconds; health expires using the
sensor's upper measurement age. A fresh fix after a >1.5 second measurement gap reinitializes the
blocks, increments the position reset counter and records `gnss-reacquired`, preserving origin.

Pressure height uses `44330 * ((pressure / initialPressure)^0.190294957 - 1)` metres down relative
to the first qualified sample. It has a separate `PRESSURE_RELATIVE_INITIAL` datum. Weather,
temperature and pressure reference error are not modelled; its variance is null. It is not fused
into ellipsoid/NED position, and its independent freshness limit is 300 ms.

## Health, reset and failure behavior

Each output has separate health. Tilt needs fresh qualified BODY_FRD IMU and positive finite noise
variances. Position needs qualified GNSS with a known measurement epoch and accuracy. `healthy`
from a transport alone cannot override an unknown age, unvalidated timing, pending overrun or
stuck source. Fixture calibration cannot qualify a handshake/physical source. Physical-flight
capability is always false.

IMU gaps over 50 ms, capture reversal, replay, changed mount/calibration, unhealthy samples or
board restart require fresh apparent-rest alignment. Resuming packets during motion does not silently restore
attitude health. Reset counters make the new arbitrary yaw
reference visible. GNSS outliers do not silently move the state; reacquisition and identity changes
record position resets. Board restart clears attitude, position and pressure reference; explicit
operator reset clears them too. Both keep the fixed geodetic origin. Clock reversal clears state
and throws; the consumer clock cannot be rewound. Missing compass keeps heading unavailable rather
than selecting another person, using course as yaw or publishing a fabricated heading.

## Evidence and remaining work

The independently encoded six-second fixture starts with one second at rest, then coupled analytic
Euler motion and constant NED velocity. It includes quantized raw registers, known synthetic GNSS
epochs, UART serialization and a clock refresh. `generate.ts` imports no estimator/codec. The truth
is analytic, not a real vehicle log. GNSS motion uses independent equatorial WGS84 curvature radii.
The published GeographicLib CartConvert ECEF/local example and simple equatorial NED axes test frame/datum
conventions. No physical orientation reference, compass, RTK or vehicle flight is validated.

Regenerate fixtures with `bun tests/fixtures/estimation/generate.ts`; reproduce maximum/RMS errors
with `bun tests/fixtures/estimation/evaluate.ts`. The [retained report](https://github.com/stacksjs/drone/blob/main/docs/estimator-evidence.json) is
specific to this scripted trajectory. Its small errors are not a claim about sensor/vehicle accuracy.
Tests additionally inject IMU outage, stale/replayed/time-reversed input, mounting/noise errors,
GNSS jumps/reacquisition, gyro yaw bias and datum changes, and check covariance positivity.

Remaining acceptance and progression within #4:

1. Finish #3 hardware timing/calibration and #2 watchdog/deadline evidence. Retain reference
   orientation/position captures and quantify normal/failure error against independent instruments.
2. The simulated inertial EKF has frame, declination, disturbance, innovation, expiry and yaw-reset
   tests for a calibrated compass. Add physical compass calibration and disturbance evidence, or
   dual-antenna GNSS/vision heading, and connect a qualified source to the estimator's health.
3. The full-covariance error-state EKF above covers attitude, position, velocity and both biases
   with stable updates and a reproducible Monte Carlo campaign in simulation. Connecting it to
   qualified sensor snapshots, GNSS lever arms and measured noise models remains open.
4. Delay history, out-of-sequence updates, declared ellipsoid/geoid barometric fusion and
   reference step/reset handling exist for the simulated inertial EKF. Add PPS-aligned GNSS
   epochs, a qualified geoid model and measured barometer error behaviour.
5. Optical flow and rangefinder fusion over declared flat ground exist for the simulated inertial
   EKF. RTK fix, correction age, baseline and re-acquisition quality is qualified before GNSS
   fusion, and flow quality and scale are qualified and calibrated in simulation. Visual velocity
   fusion with camera mount and latency calibration from angular rate exists in simulation, as
   does multi-receiver GNSS fault isolation with common-mode reinitialization. Add measured flow
   sensor quality behaviour, terrain estimation, a real VIO front end and its covariance,
   receiver-recorded RTK evidence and measured multi-IMU behaviour. Redundant IMU lanes with
   innovation-scored switching exist in simulation.
6. Coning and sculling compensated delta propagation exists for the simulated inertial EKF.
   A bounded native port runs in the board scheduler with synthetic increments. Qualify a device's own
   delta output, clipping and timestamps under #3, and measure stack and deadlines. Only then consider
   estimator-backed controls in #5 and authority in #6.

References: [IOGP/EPSG Guidance Note 7-2](https://www.iogp.org/bookstore/product-tag/373-07-2/),
[GeographicLib LocalCartesian](https://geographiclib.sourceforge.io/html/CartConvert.1.html),
[IMU conventions, REP 145](https://www.ros.org/reps/rep-0145.html),
[Mahony, Hamel and Pflimlin, complementary filter design](https://doi.org/10.1109/CDC.2005.1582367).
These establish mathematical/frame context; this implementation is original and is not a complete
implementation or validation of every algorithm in those references.
