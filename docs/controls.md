# Simulated owned multirotor controls

Issue [#5](https://github.com/stacksjs/drone/issues/5) now has a first closed-loop physics harness:
owned position/velocity/attitude/rate feedback, quad-X allocation, raw simulated sensors and the
owned estimator. No ArduPilot/PX4 process, hardware command or external control implementation is used.

## Native Stacks entrypoints

```sh
./buddy controls:simulate --scenario hover --seconds 20
./buddy controls:simulate --scenario step --seconds 20
./buddy controls:simulate --scenario wind --seconds 20
./buddy controls:simulate --scenario delay --seconds 20
./buddy controls:simulate --scenario imu-loss --seconds 8
bun run runtime:cli
./storage/runtime-build/cli/drone controls:simulate --scenario step --seconds 20
bun tests/fixtures/controls/evaluate.ts
./buddy controls:tune tuning.json --verify
```

The command uses `defineCommand()` and shares its implementation between Buddy and the standalone
executable. Duration is an integer 2..60 seconds; additional sensor delay is bounded 0..200 ms.
Output is JSON with model assumptions, response metrics, final truth/estimate/control and a bounded
200 ms trace. The trace is evaluation output; the controller receives only estimates and sensor rates.
The source lives under `resources/functions/drone/controls/`. No database, network or physical IO is
needed. The previous ideal follow simulator and external flight adapters are separate.

## Declared simulation assumptions

The invented vehicle is 1.5 kg with diagonal inertia [0.03, 0.03, 0.05] kg m², 0.16 m X/Y arm
projections, 0.02 m yaw reaction coefficient, 10 N maximum thrust per motor, 40 N/s command slew,
40 ms motor time constant, linear drag 0.4 kg/s and angular drag 0.01 N m s. These values are not
measurements of a purchased kit. `multirotorModel` is immutable.

The initial position is NED [0,0,-1] m with zero velocity, identity quaternion and zero motor thrust.
A stationary support holds the model until 600 ms, allowing the estimator to align. After release,
all force/torque integration comes from constrained motor commands and specified disturbances.
Motor spool-up is part of the measured response.

The world starts with yaw zero. The controller explicitly declares `initial-simulation-north` so
relative estimator yaw can be related to this synthetic NED frame. Estimator `absoluteHeading` and
`navigation` remain false; this relationship must never be inferred for a physical vehicle.

The estimator's default gravity-norm correction remains unchanged for existing callers. The harness
selects `gravityCorrection: 'initialization-only'`: apparent-rest alignment followed by gyro
propagation. Accelerometer gravity-norm correction alone cannot distinguish translational force
from tilt. This harness does not solve that problem, gyro bias drift or heading observability.

## Physics and sensor path

At 250 Hz by default (4 ms), or 500 Hz for a convergence check, the model integrates:

- Motor thrust lag: `f += (command - f) * (1 - exp(-dt / 0.04))`.
- Body angular acceleration: `I^-1 * (torque - omega cross (I omega) - angularDrag * omega)`.
- Unit quaternion propagation by the exponential of body rate.
- NED acceleration: gravity plus rotated [0,0,-totalThrust]/mass, external force and linear drag
  relative to wind velocity. Semi-implicit velocity/position updates follow.

BODY_FRD is forward/right/down; NED is north/east/down. Quaternions are Hamilton [w,x,y,z], rotating
body into world. A simple vertical floor stops penetration. It does not model landing gear,
restitution, friction, body geometry or rotor-ground interaction.

The model produces 50 Hz raw ICM-format IMU and 10 Hz NAV-PVT-format GNSS records. Specific force
is `R^T * (acceleration - gravity)`, not a gravity-only oracle. The sensor pipeline applies actual
raw conversion, calibration, clock, age and quality checks. GNSS uses equatorial curvature radii
around a fixed WGS84 origin (0 degrees, 0 degrees, 100 m ellipsoid height); it is a small-area synthetic
model. The estimator then supplies attitude, filtered GNSS NED position and velocity.

Timing is known and synthetic: 4 ms base delivery plus configured additional delay, released on
physics ticks. This does not model UART bandwidth/serialization. Capture times remain distinct from
receipt times. Anchor refreshes use the owned sensor clock contract. At most 32 delayed frames are
retained. IMU has deterministic one-count dither/quantization; GNSS is quantized. No measured noise,
random bias, vibration, multipath, PPS alignment or hardware accuracy is represented.

## Cascaded controller

Feedback runs at 50 Hz. `createSimulatedMultirotorController({ headingAlignment })` accepts a
`SimulatedControlInput` and returns `simulated-control` output. Its motor values are **newtons in
this model**, never normalized ESC/PWM values. It has no transport or physical adapter.

| Loop | Input and output | Nominal bounds/gains |
| --- | --- | --- |
| Position P | NED position error, m, to velocity demand, m/s | gain 1 /s; horizontal norm 3 m/s, vertical 2 m/s |
| Velocity PI | velocity error to NED acceleration, m/s² | Kp 1.6 /s, Ki 0.25 /s²; integral 1.5 m/s²; per-axis 3 m/s² then horizontal norm/tilt limit |
| Attitude P | shortest body quaternion error to body-rate demand, rad/s | quaternion-vector gain 8 /s (small-angle gain 4 /s); roll/pitch 3 rad/s, yaw 1.5 rad/s |
| Rate PID | body-rate error to torque, N m | Kp [0.12,0.12,0.08], Ki [0.08,0.08,0.04], Kd [0.002,0.002,0.001]; torque limits [0.6,0.6,0.25] N m; integral 0.12 N m |

Rate PID gains carry the units needed to convert rad/s, its integral and derivative into N m.
The derivative is on measured rate, with a 30 ms first-order filter, avoiding a setpoint derivative
kick. Conditional integration prevents the local output cap from accumulating outward error.
Velocity integral tracking uses the constrained acceleration-vector residual, gain 1 /s. Rate
integral tracking uses achieved-command torque minus requested torque, gain 4 /s. Integrals remain
bounded and clear on disable/inhibition. This does not estimate actual motor lag or implement full
collective-thrust tracking anti-windup in the velocity loop.

Acceleration and declared yaw determine desired thrust direction and attitude. Maximum requested
tilt is 25 degrees. Collective thrust is mass times the norm of gravity-minus-acceleration. The
actual tilt can exceed a setpoint limit during transients; tests separately bound modeled attitude.

## Quad-X allocation worked cases

Motor order is front-right, rear-right, rear-left, front-left. Positions are BODY_FRD
[(+d,+d),(-d,+d),(-d,-d),(+d,-d)] with d=0.16 m. Each produces negative body-Z force. Reaction yaw
signs are [+,-,+,-], defined as body torque, not a vendor ESC/motor numbering convention.

For motor thrusts [a,b,c,d4] N, total thrust is their sum. Moments are
`0.16*(-a-b+c+d4)`, `0.16*(a-b-c+d4)`, `0.02*(a-b+c-d4)` N m. The inverse produces requested motor
thrusts, then clips each to [0,10] N and applies 40 N/s slew. It reports achieved wrench and whether
commands were constrained. This per-motor clipping is the recorded profile. A declared priority
profile is described below. There is no QP allocation or failed-motor control.

Independent cases in tests:

| Motors, N | Collective, N | Roll/pitch/yaw torque, N m |
| --- | --- | --- |
| [5,5,5,5] | 20 | [0,0,0] |
| [4,4,6,6] | 20 | [0.64,0,0] |
| [6,4,4,6] | 20 | [0,0.64,0] |
| [6,4,6,4] | 20 | [0,0,0.08] |

Hover requires mass*g = 14.709975 N. Independent free-fall and roll-moment cases also verify NED
and inertia signs. Motor clipping/slew are tested apart from the physics loop.

### Priority allocation and collective anti-windup

Clipping each motor separately can turn a yaw demand into an unrequested roll or pitch torque. In the
tested case, a 0.6 N m roll with a 0.25 N m yaw from hover delivers 0.53 N m of roll and more than
0.03 N m of pitch nobody asked for. `allocateQuadXPriority` instead works inside each motor's thrust
and slew window for this tick:

1. Roll and pitch torque keep their direction and are scaled only as far as needed for some common
   collective to fit every window.
2. The collective then moves as little as possible from the request.
3. Yaw receives the largest fraction in [0,1] that fits without disturbing either.

It reports the roll/pitch and yaw fractions and the collective shift. If the previous motors are so
far apart that no common collective fits one slew step, it clips per motor and reports `clipped`.

The `priority-v1` profile, selected with `createSimulatedMultirotorController({ allocation })` or
`simulateMultirotor({ allocation })`, uses this allocator. It also feeds the delivered thrust back to
the velocity integrators. They bleed only integral that pushes into a thrust shortfall, and never
past zero, so motor spool-up cannot drive them the other way. With an allocator capped below
weight, the climb integral stays within 0.01 m/s² instead of winding to its 1.5 m/s² limit.

The recorded scenarios rarely saturate. With `priority-v1` they keep the same constrained tick
counts, final errors within 5 mm and peak tilt within 0.001 rad, and the retained evidence is
unchanged because it uses the recorded profile. `targetYawRad` declares a yaw target from 2 s for
such comparisons. Benefit under sustained saturation is shown at the allocation seam only. No
measured motor, ESC or battery limit is modelled.

### Jerk-limited moves

`planJerkLimitedMove(distance, { speed, acceleration, jerk })` in `controls/trajectory.ts` builds a
rest-to-rest double S profile (Biagiotti and Melchiorri, 2008, section 3.4). It uses seven phases
with piecewise constant jerk, and drops cruise or constant acceleration when the distance is too
short to reach those limits. Tests check the closed-form durations, the limits, continuity through
acceleration and the derivatives. The cinema camera paths use it.

The lift controller accepts an optional reference velocity and acceleration with its target. The
velocity adds to the position-error velocity command, and the acceleration adds to the velocity
loop output before the tilt limit. Either above 5 m/s or 5 m/s² inhibits the controller.
`simulateMultirotor({ targetProfile: 'jerk-limited-v1' })` replaces the 2 s step with a 1.5 m/s,
1.5 m/s², 3 m/s³ reference to the same target (3.03 s) and feeds both forward. Acceleration is
previewed 0.2 s, the reciprocal of the 4.94 rad/s roll crossover above, because the attitude loop
needs about that long to realize a tilt. This preview is derived, not tuned.

| Step scenario | Recorded step | Moving reference only | Velocity and acceleration | Same, previewed |
| --- | --- | --- | --- | --- |
| Peak tilt | 0.349 rad | 0.144 rad | 0.331 rad | 0.219 rad |
| Peak body rate | 1.02 rad/s | 0.27 rad/s | 0.80 rad/s | 0.59 rad/s |
| Error from moving target | 2.34 m | 1.40 m | 0.34 m | 0.32 m |
| Overshoot past the end | 0.014 m | 0.068 m | 0.142 m | 0.076 m |
| Settled | 3.8 s | 5.6 s | 6.0 s | 5.8 s |

Only the recorded step and the previewed profile are selectable; the middle columns are
diagnostic variants. Velocity feedforward alone overshot by 0.57 m. The outer loop is lightly
damped, so a reference fast enough to follow closely leaves a small overshoot that the
speed-limited step avoids. The recorded evidence keeps the step.

## Inhibition and estimator resets

Only fixture-backed estimates in an explicit simulation context qualify. The controller requires
fresh healthy tilt/local position, a normalized quaternion, the expected frame/datum, matched IMU
rate/attitude epochs, fresh target commands and a valid control interval. Estimator health must be evaluated at the current control tick, not reused from an older snapshot.
Limits are 60 ms attitude/rate capture age, 200 ms GNSS/target age and a control step of 5..40 ms.

After feedback starts, lost health, changed boot/origin/reset counters, unmatched epochs, invalid
values, stale/future targets and schedule/clock faults latch inhibition. `reset()` or an explicit
disabled step clears that session; fresh observations must qualify again. Startup can wait for
qualified estimates. A fault produces immediate zero simulated commands, bypassing normal slew;
it is not a landing or RC stick controller. The separate [authority harness](authority.md) adds explicit lifecycle supervision. The physical firmware remains neutral-only.
Every output retains `physicalFlightEnabled: false` and `boardOutputsInhibited: true`.

## Scenarios, evidence and continuation

The [retained report](https://github.com/stacksjs/drone/blob/main/docs/controls-evidence.json), regenerated by `tests/fixtures/controls/evaluate.ts`,
records 20-second hover, 2 m north/1 m east/0.5 m climb step, wind/disturbance, delay and IMU-loss runs.
Wind starts at 5 s, [4,-2,0] m/s, and torque disturbance [0.03,-0.02,0.01] N m lasts 7..7.4 s.
Delay adds 20 ms to source delivery. Actual successful control IMU ages are reported separately.
IMU loss stops captures at 3..3.4 s; zero commands remain latched when capture resumes.

Settling is the first 200 ms trace sample after the step (or after disturbances) where position error
remains below 0.2 m for the rest of the run, with at least one second of remaining trace. Tail RMS
uses the last two seconds. Peak error, tilt, rate, slew, constrained ticks and ground contact are
reported separately. Reported slew covers enabled commands; inhibition bypasses the normal limit.
Finite-step convergence is checked with 2 ms versus 4 ms physics integration.
The numerical values apply only to this declared model and sensor assumptions.

## Attitude-axis stability margins

`resources/functions/drone/controls/margins.ts` is an independent linear reference for one attitude
axis. It does not call the nonlinear physics or the controller. It reads only the declared
`multirotorModel` and the exported `liftControlGains`, which the controller now uses, so the two
cannot drift apart.

- Plant: motor first-order torque lag, inertia with angular drag and the angle integrator,
  discretized exactly with a zero-order hold at the 20 ms control period. A unit test checks the
  discrete matrices against a fine independent Runge-Kutta integration.
- Controller: the bounded rate PID difference equation without saturation (filtered derivative on
  the measurement, integral) and the attitude gain linearized to 4 rad/s per radian.
- Delay: a sample captured at a 20 ms IMU tick is delivered 4 ms plus the configured delay later,
  so the controller first uses it one to three periods after capture. The controller refuses
  samples older than 60 ms, so 0..56 ms of added delay is analysed.
- `axisMargins(axis, { sensorDelayMs, rateGainScale })` reports the gain crossover, phase margin,
  delay margin, phase crossover and upper gain margin from the loop frequency response broken at
  the torque command. It also finds the critical rate gain scale independently, by bisection on
  the spectral radius of the closed-loop state matrix. The two agree within 0.1% on every axis and
  delay. Outer velocity and position loops are assumed much slower and are not included.

| Roll axis | 20 ms sample age | 40 ms | 60 ms |
| --- | --- | --- | --- |
| Gain crossover | 4.94 rad/s | 4.94 rad/s | 4.94 rad/s |
| Phase margin | 30.6° | 24.9° | 19.2° |
| Delay margin | 108 ms | 88 ms | 68 ms |
| Upper gain margin | 7.95 | 4.93 | 3.49 |

Pitch equals roll. Yaw has larger gain margins (19.8, 12.1, 8.4) but phase margins of only 18.3°,
15.1° and 11.9° at 2.79 rad/s. Both phase margins are below the 45° often used as a tuning target,
so the recorded attitude response is lightly damped. This is a finding about the invented tuning,
not a change to it.

These yaw figures leave out rotor inertia. With the invented rotor below, the yaw gain limit is
three to five times lower. See [independent reference plant](#independent-reference-plant).

`simulateMultirotor({ rateGainScale })` scales every rate PID gain and limit for a declared sweep,
from 0.25 to 10. The recorded report omits the field and is byte-identical to the retained
evidence. Through the full nonlinear path (rigid body, sensors, estimator, slew-limited allocation
and controller), the 20-second step case at each sample age stays within 0.005 rad of level in its
last five seconds at 0.9 times the predicted critical scale. At 1.1 times it oscillates beyond
0.3 rad or tumbles. The reference therefore brackets the nonlinear stability limit to within 10% at
all three delays. Motor saturation, estimator dynamics, delay distributions, vibration and measured
airframe parameters are not part of this result.

## Sensor error and delay sweep

`createPhysicsSensorFeed(delay, bootId, errors)` and `simulateMultirotor({ sensorErrors })` accept
declared synthetic sensor errors:

- Constant gyro and accelerometer biases.
- White Gaussian gyro, accelerometer, GNSS position and GNSS velocity noise.
- A uniform 0..`jitterMs` delivery jitter that never reorders packets.

One seed fixes every draw. The source stays honest: the IMU calibration declares at least the
injected noise, and the GNSS packet declares horizontal, vertical and speed accuracy no better than
the injected noise. Omitted errors leave the recorded feed byte-identical, and the retained evidence
is unchanged.

The 20-second step case, seed 1:

| Declared error | Tail position RMS | Settle |
| --- | --- | --- |
| None, recorded | 0.013 m | 3.8 s |
| Gyro noise 0.05 rad/s | 0.020 m | 3.8 s |
| Accelerometer noise 1 m/s² | 0.021 m | 6.2 s |
| GNSS noise 0.5 m and 0.1 m/s | 0.123 m | 10.6 s |
| Gyro bias 0.05, -0.05, 0.02 rad/s | 0.054 m | 7.0 s |
| Accelerometer bias 0.2 m/s² | 0.016 m | 3.8 s |
| Jitter 30 ms | 0.015 m | 3.8 s |
| Added delay 40 ms | 0.017 m | 4.8 s |
| Added delay 60 ms or more | Never activates | |
| Gyro 0.02 rad/s noise and 0.01 rad/s bias, accel 0.3 m/s² and 0.2 m/s², GNSS 0.5 m, jitter 10 ms | 0.62 m | Not within 0.2 m |

The first sweep found three estimator defects:

- **Accelerometer noise:** any noise above about 0.05 m/s² kept the vehicle on the ground for the
  whole run. Stationary alignment required each sample to lie within 0.1 m/s² of the first.
- **GNSS noise:** 0.5 m of noise was rejected at its first innovation. That rejection was correct,
  because the synthetic receiver still declared 2 cm accuracy.
- **Gyro bias:** 0.05 rad/s diverged to 230 m, because nothing estimated bias.

The fixes are in [estimation](estimation.md):
- The stationary tests now widen to five declared sigmas.
- The receiver declares its noise.
- Alignment removes statistically significant gyro bias.

At 60 ms of added delay the estimator never reports tilt health, so the controller never
activates. That is the intended fail-closed result, matching the 68 ms delay margin above.

The combined case shows the remaining limit. A 0.01 rad/s bias under 0.02 rad/s noise is not
significant over a 20-sample alignment, so it is not removed. The initialization-only gravity mode
then never corrects the tilt it integrates. In-flight bias learning belongs to the
[inertial EKF](estimation.md), not to this bench estimator.

### GNSS outage and bounded coast

`simulateMultirotor({ gnssOutage: { fromMs, toMs } })` withholds GNSS fixes for a declared window
after the 600 ms warmup. Before this change, one missed 10 Hz fix aged the position past 200 ms. That
latched `stale-control-observation`, and the simulated vehicle fell.

`liftObservationLimits` now separates the fix age from the prediction age:

- Up to `fixAgeMs` (200 ms) a fix is fresh, as recorded.
- Beyond it, the controller coasts on the estimator's prediction, reporting `position-coast`. The
  prediction must still be within 40 ms, the fix no older than `coastMs` (1 s), and every axis'
  position standard deviation within `coastSigmaM` (1 m).
- Past either bound the controller inhibits and latches exactly as before.

The bench estimator's constant-velocity prediction assumes 2 m/s² of unmodelled acceleration, so its
sigma reaches 1 m at about 0.9 s. A 500 ms outage at hover after the step now finishes with 0.026 m
tail error and no inhibition. A 1 s or 2 s outage inhibits at 8.9 s. The coast is the same gate
for every vehicle wrapper of the lift cascade; no recorded scenario reaches it, and the retained
evidence is byte-identical. A degraded attitude-only descent after the coast is not implemented.

### Declared wind

`simulateMultirotor({ wind: { meanMps, gustMps, fromMs } })` replaces the scenario's wind with a
declared one. It builds linearly over 3 s from `fromMs` to the mean, with deterministic gusts along
the mean direction: two sines of 3.1 s and 1.3 s period weighted 0.6 and 0.4, within plus or minus
`gustMps`. The mean is limited to 20 m/s and gusts to 10 m/s, and the `wind` scenario refuses it.
A zero declared wind gives the calm run exactly, and with the option omitted the retained
evidence is byte-identical. It is a declared profile, not a measured gust spectrum.

At hover, wind from the east with gusts of 30% of the mean, the largest horizontal excursion is:

| Mean wind | While building (2 to 10 s) | Settled (15 to 40 s) | Peak tilt |
| --- | --- | --- | --- |
| 5 m/s | 0.70 m | 0.24 m | 11.0 deg |
| 8 m/s | 1.12 m | 0.55 m | 17.4 deg |
| 10 m/s | 1.73 m | 1.05 m | 19.1 deg |
| 12 m/s | 4.83 m | 27.8 m | 18.3 deg |

The nominal airframe cannot hold 12 m/s: it drifts downwind for the whole run. The
[power-line station hold check](inspection.md#station-hold-beside-the-line) uses this option.

### Ground friction

`createRigidBody({ groundFriction })` gives level ground a Coulomb friction coefficient (0..1.5). A
resting aircraft stays put until the sideways force exceeds that share of its unsupported weight.
Omitted, the ground is frictionless as in the retained evidence, so wind slides a landed aircraft away.
It refuses sloped ground and carried point loads. The [power-line pass](inspection.md#flying-the-pass)
uses 0.6 so that landing in wind is meaningful.

### Plant parameter mismatch

`createRigidBody({ plantMismatch })` and `simulateMultirotor({ plantMismatch })` scale the simulated
airframe away from the nominal `multirotorModel` the controller assumes. The scales are mass
(0.5..2), inertia (0.5..2), motor time constant (0.25..4) and thrust (0.5..1.5). Thrust scales each
motor's force and reaction torque. A carried point load refuses a mismatch. Omitted, the plant is
nominal and the retained evidence is byte-identical.

The first sweep found that the 1.5 m/s² velocity integral limit absorbed only about 15% of
hover thrust. A 1.3x mass sat 0.9 m below its target, and a 0.8x thrust sat 0.6 m below. The down
axis now uses `liftControlGains.verticalVelocity`, whose integral may use the whole recorded 3 m/s²
output, about 31% of gravity. The horizontal axes and every output limit keep the recorded values.

A 4.5 m/s² vertical output was tried first. It changed VTOL hover climbs enough to move recorded
pause and wind-onset outcomes, so it was withdrawn. With the output unchanged, the retained evidence
is byte-identical and the VTOL suites pass.

| Declared mismatch, step case | Tail position RMS | Settle |
| --- | --- | --- |
| Mass 0.8x | 0.096 m | 14.2 s |
| Mass 1.2x | 0.082 m | 13.4 s |
| Mass 1.3x | 0.24 m, 0.21 m low | Not within 0.2 m |
| Thrust 0.8x | 0.103 m | 14.8 s |
| Thrust 1.2x | 0.075 m | 12.8 s |
| Motor time constant 2x | 0.017 m | 4.8 s |
| Motor time constant 3x | 0.17 m, sustained 0.36 rad oscillation | Not within 0.2 m |
| Inertia 0.5x | 0.012 m | 4.0 s |
| Inertia 1.25x | 0.039 m, 0.07 rad oscillation decaying to 0.015 rad by 25 s | 9.0 s |
| Inertia 1.5x | 0.46 m, sustained 0.58 rad oscillation | Not within 0.2 m |

The vertical integral is slow (0.25 /s), so mass and thrust errors take 10 to 14 s to settle.

Inertia is the weak parameter. Scaling inertia by k scales the rate loop gain by 1/k. The
attitude-axis reference above calls a rate gain scale of 1/1.5 stable, with 25° of phase margin, yet
the nonlinear cascade oscillates at 1.5x. Hover from rest stays still until a step excites it.

### Full-cascade reference

`cascadeClosedLoopMatrix(axis, { sensorDelayMs, rateGainScale, inertiaScale })` extends the
independent reference to the whole horizontal cascade of one tilt axis:

- Position error gives the velocity command (gain 1).
- The velocity PID gives an acceleration, and a small-angle tilt command of a/g.
- The attitude gain and the rate PID close the loop.
- The plant is motor lag, the scaled inertia, the tilt angle and translational drag.

Rate and attitude use the same sample age as the axis reference. Position and velocity are taken at
the control tick, an optimistic assumption; five periods (100 ms) of outer-loop delay move the limit by under
3% in a prototype check. Speed, acceleration, tilt and rate limits are omitted.

`inertiaStabilityRange` bisects outward from the nominal airframe:

| Sample age | Lower inertia limit | Upper inertia limit |
| --- | --- | --- |
| 20 ms | below 0.25x | 1.378x |
| 40 ms | below 0.25x | 1.284x |
| 60 ms | 0.267x | 1.165x |

The lower limit is the rate loop's own gain margin, which the axis reference already finds. The upper
limit comes from the outer velocity loop: once the attitude response slows enough, the cascade loses
its separation. At 0.9 times the upper limit, the nonlinear path's excited oscillation decays at
every delay. At 1.1 times, a 0.6 rad limit cycle persists, bounded by the 3 m/s² acceleration and
25° tilt limits that the linear model omits. The reference brackets the nonlinear limit within 10%.

The nominal tuning keeps only 17% to 38% inertia headroom. That is a finding about the invented
tuning, not a change to it; measured inertia and identification belong to the tuning work below.

### Monte Carlo sweep

`./buddy controls:sweep --samples 40 --seed 1` runs `monteCarloMultirotor`. Each sample draws, uniformly
from the declared `monteCarloRanges`:

- Every sensor error above, an added delay of 0 to 20 ms, and every plant scale.
- Gyro noise up to 5 mrad/s and bias up to 10 mrad/s, typical of a MEMS IMU.
- Masses and inertias within 15%, and motor lag from 0.8x to 1.5x.

It then flies the 20-second step case through the full nonlinear path. A sample passes when it flies
uninhibited with a tail position RMS under 0.15 m and peak tilt under 0.45 rad. The seed and index fix
each sample, so `runMonteCarloSample(seed, index)` replays a failure exactly. The command exits
non-zero when any sample fails.

Seed 1, 40 samples:

- 28 pass, and none inhibits. Median tail error is 0.111 m, worst 0.306 m, and worst tilt 0.553 rad.
- Ten failures exceed the position bound and three the tilt bound, mostly by a few centimetres or
  hundredths of a radian.
- Tail error correlates modestly with inertia (0.29), gyro bias (0.25) and the mass-to-thrust ratio
  (0.21). The vertical integral is still settling at 20 s, as the mismatch table shows.

A first draft drew gyro noise up to 30 mrad/s and bias up to 20 mrad/s, and every sample failed. Each
failure recovered to 0.02 to 0.09 m once its gyro bias was removed:

- Under that noise, a 20-sample alignment cannot resolve a bias below about 20 mrad/s, and the harness
  holds the vehicle at rest for only 600 ms.
- The initialization-only gravity mode then never corrects the tilt the bias integrates.

That limit belongs to the bench estimator. The ranges were narrowed to realistic MEMS values rather
than hiding it, and the aiding below then removed most of it.

### Independent reference plant

Every sweep above flies on one plant, so an error in that plant would go unseen.
`resources/functions/drone/controls/reference-plant.ts` is a second one. It shares no equations or
integrator with `physics.ts`: it sums forces rotor by rotor, carries attitude as a rotation matrix and
integrates every state with fourth-order Runge-Kutta. The sensors, estimator and controller are unchanged.

```bash
./buddy controls:simulate --scenario step --plant reference-rotor-v1 --drive bus-compensated-v1 --battery-v 14
./buddy controls:sweep --samples 40 --seed 1 --plant reference-rotor-v1
```

**`reference-rigid-v1`** makes the same assumptions as the recorded plant, to check its code:

- Through a two-second tumble in wind, the two differ by 0.121, 0.061 and 0.030 m at 4, 2 and 1 ms steps.
  Halving each time is first-order integration error in the recorded plant, not a different model.
- Flown closed loop, hover, step, wind and delay stay within 0.03 m of the recorded path.

**`reference-rotor-v1`** adds what the recorded plant leaves out:

- Rotor speed as the motor state, with blade-element and momentum-theory inflow
- In-plane rotor drag at the hub, quadratic body drag and ground effect
- Rotor inertia: the yaw kick from changing speed, and precession
- Battery sag from drawn power, 15.2 V open circuit and 0.05 ohm by default

It found two things the recorded plant cannot show.

**1. Rotor inertia cuts the yaw gain limit.** Speeding a rotor up pushes the body before its drag torque
builds. For this rotor that is a 0.35 s lead in yaw torque. `axisMargins('yaw', { rotorLeadS })` adds the
same term to the linear reference:

| Yaw axis | 20 ms sample age | 40 ms | 60 ms |
| --- | --- | --- | --- |
| Gain limit without rotor inertia | 19.8 | 12.1 | 8.4 |
| Gain limit with rotor inertia | 3.5 | 2.7 | 2.3 |
| Same, at the sagged hover voltage | 3.9 | 3.0 | 2.6 |
| Phase margin with rotor inertia | 78° | 74° | 70° |

At 0.9 times the last gain limit the simulated yaw step settles. At 1.1 times it keeps hitting the motor
slew limit. The recorded gains stay stable, with better phase margin but much less room to raise them.
The roll limit moves only by the sag, and the same 0.9 and 1.1 bracket holds.

**2. An open-loop throttle loses height as the battery drains.** The vertical integral covers 1.5 m/s².
Sag uses that up. A drive that scales its throttle by measured bus voltage removes the problem:

| Step case | Open loop | `bus-compensated-v1` |
| --- | --- | --- |
| 15.2 V, settle time | 9.2 s | 3.8 s |
| 14 V, tail error | 1.33 m, never settles | 0.016 m |
| 13.2 V | Never holds height, then inhibits | 0.016 m |
| Monte Carlo seed 1, 40 samples | 24 pass, worst 3.40 m | 28 pass, worst 0.22 m |

The recorded plant passes 28 of the same 40 samples. A physical drive needs this compensation, or a
larger vertical integral, before a low battery is flown.

**Limits**

- The rotor and battery numbers are invented for a 10 inch propeller. None were measured.
- Momentum theory fails once a rotor descends faster than half its induced velocity. The report counts those
  steps in `outsideMomentumTheorySteps`. The enabled flights above have none.
- Blade flapping, rotor-to-rotor wake, frame flex and vibration are not modeled.
- A carried or released payload still needs the recorded plant.

### Rate identification and guarded autotune

`simulateMultirotor({ identification: 'rate-doublet-v1' })` identifies body inertia in flight and
recommends a rate gain scale. It is opt-in, and the retained evidence is byte-identical.

**The excitation**

- From 6 s, each axis in turn gets a rate doublet added to its rate setpoint: +0.6 rad/s for 250 ms,
  then -0.6 rad/s for 250 ms, then 1.5 s of rest. Yaw uses 0.4 rad/s.
- **Guard:** if estimated roll or pitch passes 0.3 rad while a doublet is active, excitation stops
  for the rest of the run and no recommendation is made.

**The fit**

- Per axis, a least-squares fit of torque = inertia x rate change + damping x rate + bias, over that
  axis's doublet and rest.
- The torque over each gyro interval is the allocated torque through the 40 ms motor model, looked
  up at the interval's midpoint in capture time, as the disturbance observer does. Sensor delay
  therefore does not bias it.

**The recommendation**

The recommended rate gain scale is the mean of identified roll and pitch inertia over nominal. It is
refused, not clamped, in three cases:

- either fit has R² below 0.8;
- the roll and pitch ratios differ by more than a third;
- the scale falls outside 0.5 to 2.5.

**Results**

Identification in hover recovers roll and pitch inertia within about 1% at 0.7x, 1.3x, 1.6x and 2x
mismatch, with 0 to 40 ms of added delay. Every fit has R² of at least 0.98.

With 0.005 rad/s of gyro noise, the estimates come out about 7% low and yaw R² drops to 0.31. A
noisy finite difference biases the fit, so only roll and pitch drive the recommendation.

Late roll swing in the step scenario, with fixed gains and then with the identified scale:

| Inertia, delay | Fixed gains | Identified scale | With that scale |
| --- | --- | --- | --- |
| 1.3x, 0 ms | 0.065 rad | 1.306 | 0.0006 rad |
| 1.3x, 40 ms | 0.348 rad | 1.308 | 0.003 rad |
| 1.6x, 20 ms | 0.569 rad | 1.609 | 0.0008 rad |
| 2x, 0 ms | 0.647 rad | 2.017 | 0.0007 rad |
| 0.7x, 40 ms | 0.001 rad | 0.703 | 0.001 rad |

With 2x inertia, 20 ms of delay and gyro noise, the doublet tilts past the guard at 8.2 s. The run
reports `excitation-guard-tripped` and makes no recommendation.

The identification and the plant share the same rigid-body model, so this shows the method and its
guard, not identification of a real airframe. A physical autotune also needs measured motor
response, a pilot ready to take over, and the #6 authority gates.

### Recorded manual tuning

```sh
./buddy controls:tune tuning.json --init --axis roll --to 1.5 --reason "Sharper roll" --operator bench
./buddy controls:tune tuning.json --verify
```

`controls/tuning.ts` keeps manual rate gain changes in a SHA-256 chained record. Each proposal
changes one axis scale and carries a reason and an operator. It is checked before anything is
recorded:

- **Bounds.** The scale must stay in 0.5..2.5 and change by at most 1.5 times either way.
- **Margins.** The linear margin model of the changed axis must meet `manualTuningGuard.margins`.
  At 0 ms of added delay that is 15 degrees of phase, 40 ms of delay margin and a gain margin of 2.5;
  at 40 ms it is 10 degrees, 20 ms and 1.5. The recorded tuning clears both.
- **Simulated step.** The whole candidate flies the 12 s step and must settle, end within 0.1 m, stay
  under 0.36 rad of tilt and never inhibit.

An accepted proposal returns a new record with the entry and its check appended. A refused one returns
the reasons and the record unchanged; the command then leaves the file alone and exits 1. Accepted
records are written beside the file and renamed over it. `verifyTuningRecord` replays the chain to its
scales, and editing a value, reason or check, or dropping an entry, fails the replay. The multirotor
controller and `simulateMultirotor` take the replayed scales as a per-axis `rateGainScale`.

| Proposal | Result |
| --- | --- |
| Recorded tuning, roll 1 | Accepted, final error 0.041 m |
| Roll 1.5, then roll 2.25 | Accepted |
| Roll 2.5 | Refused: gain margin 1.40 at 40 ms |
| Yaw 0.67 | Refused: phase margin 13.0 degrees at 0 ms |
| Roll 0.5 | Margins pass; refused on the step, 0.68 rad tilt and unsettled |

The roll 0.5 case is why both checks are needed: the rate loop alone has margin, but the outer loops
lean on a rate loop that soft. The record is model and simulation evidence only; it does not show the
gains fly an airframe.

### Payload-state gain schedule

`simulateMultirotor({ payloadRelease: { massKg, forwardM, releaseAtMs } })` carries a point load of up
to 0.25 kg within 0.1 m of the thrust center along the forward axis and releases it at a physics step.
Add `schedule: 'payload-state-v1'` to schedule the controller on the payload state with
`payloadStateSchedule`:

- **Thrust** uses the loaded mass while the load is attached.
- **Rate outputs** for pitch and yaw scale by loaded over nominal inertia, with the load's reduced mass
  times its squared offset added about the shared center of gravity. Scaling the PID output is the same
  as scaling every rate gain and limit; anti-windup tracking stays in PID units.
- **Torque trim** feeds the load's weight moment, `massKg g forwardM`, forward on pitch instead of
  leaving it in the rate integral.
- **Switching** happens on the release acknowledgment, 40 ms after the release, not on the release.

Without a schedule the integrators carry the load, so after release the airframe climbs and pitches
until they unwind. Forward load at 0.08 m, hover, release at 12 s:

| Load | Schedule | Peak error in 5 s after release | Peak climb |
| --- | --- | --- | --- |
| 0.1 kg | none | 0.73 m | 0.30 m |
| 0.1 kg | `payload-state-v1` | 0.08 m | 0.03 m |
| 0.25 kg | none | 1.83 m | 0.65 m |
| 0.25 kg | `payload-state-v1` | 0.22 m | 0.06 m |
| 0.25 kg | schedule, acknowledgment never arrives | 1.82 m | 0.82 m |

The last row is why the schedule keys on an explicit acknowledgment: a stale loaded schedule on an
empty airframe is worse than no schedule. Most of the gain comes from the mass and trim feedforward;
the pitch inertia ratio is 1.05 for 0.25 kg at 0.08 m. An out-of-bounds schedule value inhibits the controller, and
the schedule is refused together with the disturbance observer, which assumes fixed inertia. The
load, its offset and the acknowledgment delay are declared; none of this is measured on a vehicle.

### Geometric attitude law

`simulateMultirotor({ attitudeControl: 'geometric-so3-v1' })` swaps the recorded quaternion error law
for the SO(3) law of Lee, Leok and McClamroch (2010), behind the same estimator, freshness,
inhibition and allocation contract:

- **Attitude error.** `so3AttitudeError` is `vee(Rd^T R - R^T Rd) / 2` in the body frame, which is
  sin(angle) times the axis. The rate command is `-geometricAttitudeGain` times it. That gain is half
  the recorded attitude gain, so the two laws agree at small angles, where the quaternion vector part
  is sin(angle / 2).
- **Gyroscopic moment.** The torque adds `omega x J omega` for the measured rate and the model inertia.

| Case | Recorded quaternion law | Geometric law |
| --- | --- | --- |
| Every recorded scenario | As recorded | Same inhibit time; final error within 0.01 m; same settling time |
| Step with a 1 rad yaw turn | Tilt 0.338 rad, settled 4.6 s | Tilt 0.330 rad, settled 4.2 s |
| Step with a 3 rad yaw turn | Tilt 0.764 rad, settled 7.4 s, yaw within 0.05 rad at 5.0 s | Tilt 0.428 rad, settled 6.0 s, yaw at 7.2 s |

The 3 rad turn shows the law's known property: sin(angle) shrinks toward 180 degrees, so a
near-reversal starts slowly. That keeps the yaw turn from pulling the tilt along with it, at the cost
of 2.2 s. At exactly 180 degrees the SO(3) error is zero, which is why the law is almost global
rather than global. The recorded profile stays the quaternion law.

### LQR attitude law

`simulateMultirotor({ attitudeControl: 'lqr-v1' })` replaces both the attitude P loop and the rate
PID with per-axis state feedback from `controls/lqr.ts`, behind the same estimator, freshness,
inhibition and allocation contract:

- **Design.** The model is the exact zero-order-hold axis plant the margin model uses, [motor torque,
  rate, angle], plus the integral of the angle. `discreteLqrGain` iterates the discrete Riccati
  recursion to convergence with the declared `lqrWeights`: state weights 0, 0.02, 1 and 2, input
  weight 4. Roll and pitch get gains 0.27, 0.23, 0.74 and 0.66.
- **Law.** Torque is `-K [torque model, rate, angle, integral]`. The torque model follows the
  achieved torque through the motor time constant. The integral holds while the allocation clips and is
  bounded by the rate loop's integral limit, and each axis is clamped to the rate loop's output limit.
- **Delay.** The design ignores measurement delay, so `lqrDelayStability` checks the closed loop with
  it. It is stable at every age the controller accepts, up to 60 ms, and `lqrStableDelayPeriods`
  finds it stable up to 7 control periods (140 ms) of measurement age on roll and pitch, 8 on yaw.

| Case | Recorded cascade | LQR |
| --- | --- | --- |
| Every recorded scenario | As recorded | Same inhibit time; final error under 0.1 m; peak rate no higher |
| Step | Settled 3.8 s, peak rate 1.02 rad/s | Settled 5.6 s, peak rate 0.89 rad/s |
| Step, 1.3x inertia, 40 ms added delay | Late roll swing 0.348 rad, never settles | Late roll 0.073 rad, settled 13.8 s |
| Step, 1.6x or 2x inertia | Swings | Swings, somewhat less |

The LQR law is gentler and slower on the nominal airframe, and more tolerant of the inertia and delay
mismatch the [plant parameter mismatch](#plant-parameter-mismatch) sweep found. It takes no rate
excitation or disturbance observer, because it has no rate PID to excite or correct. The weights are
declared, not identified; the recorded profile stays the cascade.

### Constrained MPC attitude law

`simulateMultirotor({ attitudeControl: 'mpc-v1' })` uses the same state and contract as the LQR law,
but each step `controls/mpc.ts` plans 10 moves ahead:

- **Cost.** The LQR stage cost, with the discrete Riccati solution as terminal cost.
- **Constraint.** Every planned torque is within the rate loop's output limit for the axis.
- **Solver.** Accelerated projected gradient (FISTA) on the condensed box-constrained quadratic
  program, 80 iterations, warm started from the previous plan shifted by a step. The step size comes
  from the largest eigenvalue of the Hessian. Each solve is deterministic and bounded in time.

With the limit inactive the first move equals the LQR law, to 4 decimals at 80 iterations and 8 at
400, because the terminal cost is the infinite-horizon cost to go. The recorded scenarios never reach
the torque limit, so `mpc-v1` flies them exactly as `lqr-v1` does.

On the roll design model from 1 rad, where the limit binds:

| Torque limit | Clipped LQR realized cost | MPC realized cost |
| --- | --- | --- |
| 0.6 N m | 35.3 | 35.3 |
| 0.1 N m | 74.4 | 73.4 |
| 0.05 N m | 314 | 237 |
| 0.02 N m | 1278 | 1152 |

The MPC plans for the limit instead of clipping one step at a time, which pays off only when the limit
binds for long. That is model evidence on the linear axis; no recorded flight case binds the limit.

### Rate disturbance observer

`simulateMultirotor({ disturbanceObserver: 'rate-dob-v1' })` adds a disturbance observer to the rate
loop. `torqueStep: { fromMs, torqueNm }` declares a sustained external body torque of at most
0.1 N m per axis to test it. Both are opt-in, and the retained evidence is byte-identical.

**How it estimates**

- Each step it compares nominal inertia times the measured change in body rate with the torque that
  acted while those rates were captured.
- That torque is the allocated torque passed through a first-order model of the 40 ms motor lag,
  looked up at the rate capture time. Sensor delay therefore does not read as disturbance.
- The difference passes through a 2 Hz low-pass, and the result is cancelled within 0.15 N m per axis.

**Disturbance rejection**

| Case | Rate PID | With observer |
| --- | --- | --- |
| 0.05 N m roll step, peak tilt / peak position error | 0.117 rad / 0.39 m | 0.052 rad / 0.071 m |
| 0.08, -0.06, 0.02 N m step | 0.179 rad / 0.80 m | 0.084 rad / 0.14 m |
| 0.05 N m roll step with 20 ms delay | 0.125 rad / 0.39 m | 0.067 rad / 0.084 m |
| 0.4 s torque pulse in the wind scenario | 0.170 rad / 0.56 m | 0.152 rad / 0.55 m |

The estimate settles within 0.2 mN m of the applied step on each axis.

**Margin cost**

The observer costs inertia margin under delay. The table gives the largest swept inertia scale,
from 0.5x up in 0.1 steps, whose last 5 s stay within 0.01 rad of roll:

| Sensor delay | Rate PID | With observer |
| --- | --- | --- |
| 0 ms | 1.1 | 1.1 |
| 20 ms | 1.1 | 1.0 |
| 40 ms | 1.0 | 0.9 |

- With 40 ms delay the observer does not settle even at nominal inertia: it keeps a 0.02 rad roll
  swing.
- At 40 ms and 1.1x inertia the observer still swings 0.11 rad, where the PID swings 0.03.
- A 0.5 or 1 Hz cutoff rejects less and is no more robust.
- An earlier draft compared delayed rates with the current command. It widened the upper inertia
  range, but by accident: it oscillated at nominal inertia with 40 ms delay and at low inertia. The
  timing-consistent form is the one kept.

The observer should be reconsidered once there is a full-rate gyro path with less delay. Until
then the plain rate PID stays the default.

### Gyro notch filters

`controls/notch.ts` designs second-order notch filters with the bilinear-transform coefficients of
the Audio EQ Cookbook. Gain is exactly zero at the center and one at DC and Nyquist, and the
half-power width is within 10% of center over Q.

- **Response:** `notchResponse()` gives gain and phase at any frequency. A notch's phase lag below
  its center comes out of the rate loop's margin.
- **Dynamic notch:** `createDynamicNotch()` moves the center with mean motor speed, at a declared
  multiple of rotation frequency. It holds a floor so a slowing rotor cannot pull it into the
  control band, and keeps its filter state while it moves.

A 120 Hz notch at 1 kHz:

- **Rejection:** it removes a 0.5 rad/s, 120 Hz vibration from a 5 Hz rate signal to under 0.001 rad/s.
- **Tracking:** a dynamic notch keeps a tone at twice rotation under 0.05 rad/s while the motors ramp
  from 50 to 90 revolutions per second.
- **Cost in phase:**

| Frequency | Q 3 | Q 8 |
| --- | --- | --- |
| 10 Hz | 1.53 degrees | 0.57 degrees |
| 20 Hz | 3.11 degrees | 1.17 degrees |
| 40 Hz | 6.75 degrees | 2.54 degrees |
| 80 Hz | 20.46 degrees | 7.96 degrees |

The simulated sensors do not yet produce vibration that scales with motor speed, and the
controlled path does not filter its gyro. Both are needed before the notch is part of a margin
result.

### GNSS-acceleration aiding

`simulateMultirotor({ estimatorAiding: 'gnss-acceleration' })` and `./buddy controls:sweep
--estimator-aiding gnss-acceleration` fly the controlled path on the estimator's
[GNSS-acceleration attitude aiding](estimation.md#gnss-acceleration-attitude-aiding). It corrects tilt
in flight and learns roll and pitch gyro bias. Omitted, the recorded initialization-only estimator
runs, and the retained evidence is byte-identical.

| Step case | Recorded estimator | Aided |
| --- | --- | --- |
| 30 mrad/s gyro noise, 20 mrad/s bias, 30 s | 64.9 m tail RMS | 0.028 m, bias learned to 19.6 and -17.6 mrad/s |
| Combined sensor case from the sweep table, 30 s | 4.47 m | 0.106 m |
| GNSS velocity noise 0.1 m/s alone | 0.051 m | 0.053 m |
| Monte Carlo seed 1, 40 samples | 28 pass, median 0.111 m | 33 pass, median 0.068 m |
| Same 12 draws with the wide draft gyro ranges | 0 pass, median 0.393 m | 9 pass, median 0.061 m |

Yaw bias is not learned: gravity carries no heading. GNSS velocity noise turns into small attitude
corrections, which is why the noise-only case is no better.

To complete #5 and advance beyond this slice:

1. Finish #2/#3/#4 physical timing, calibration, heading and estimator validation. Biased/noisy
   sensors, jitter, delay and plant-mismatch sweeps and a bounded GNSS coast exist above. A
   full-cascade reference brackets the inertia limit, and a seeded Monte Carlo sweep combines them.
   GNSS-acceleration aiding learns roll and pitch gyro bias in flight. Add yaw bias and heading, a
   covariance-weighted controlled estimator, a degraded descent after GNSS loss, vibration that scales with motor
   speed, asynchronous rates and wider parameter studies.
2. Validate full-rate attitude/rate bandwidth and motor/ESC calibration. Add thrust/battery/propeller
   measurements and delay distributions. Linear margins, a declared priority allocation profile and an
   independent rotor-level plant exist above; measure their parameters, margins and saturation on hardware.
3. Port bounded loops to the native scheduler and disabled-prop harness. Keep outputs inhibited
   until #6 supplies independently validated authority, RC override, kill and reset/failsafe behavior.
4. Add recorded manual tuning and guarded identification/autotune, then validate gain scheduling,
   notch filtering, feedforward, jerk-limited trajectories, disturbance observers, LQR/MPC and
   geometric-control variants against the same failure contract.
5. Treat helicopter swashplate/rotor dynamics, governor and autorotation as separate profiles with
   their own allocation, energy model and independent tests. No quad-X result establishes those.

Mathematical context: [PX4 controller diagrams](https://docs.px4.io/main/en/flight_stack/controller_diagrams)
and [control allocation concepts](https://docs.px4.io/main/en/concept/control_allocation).
The implementation, gains, equations and tests here are original; no upstream controller code is
copied or loaded, and no parity, physical flight or disabled-prop hardware validation is claimed.
