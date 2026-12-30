# Owned helicopter profile

Issue #12 adds a modeled single-rotor electric helicopter to the shared sensor,
estimator, mission, authority and independent output watchdog pipeline. All
physical outputs remain inhibited. The airframe is fictional and unqualified, and
no result here claims SITL, HIL or flight evidence.

## Run and inspect

```sh
./buddy missions:simulate --profile helicopter --scenario nominal --seconds 120
./buddy missions:simulate --profile helicopter --scenario power-droop --seconds 120 --output /tmp/new-helicopter-mission
```

The `/missions` workspace also lists the helicopter. Its mission:

1. Spools the rotor on the ground.
2. Takes off to 5 m.
3. Crosses `[20, 0, -8]` and `[20, 15, -8]`.
4. Lands at the origin.

Coordinates are LOCAL_NED metres from the declared `0, 0, 100` WGS84 origin. The
fence radius is 60 m, and height runs up to 25 m above the origin.

## Rotors

`plant.ts` models a 4.2 kg flybarless helicopter with a 0.7 m two-blade main
rotor at 150 rad/s. Both rotors use uniform-inflow blade element momentum theory
with untwisted blades:

    C_T = (sigma a / 2) (theta (1/3 + mu^2 / 2) - lambda / 2)
    lambda = lambda_climb + C_T / (2 sqrt(mu^2 + lambda^2))
    C_Q = lambda C_T + (sigma Cd0 / 8) (1 + 4.6 mu^2)

The inflow is solved by bisection on a bracket around the climb ratio. The first
version used a relaxed fixed point. That diverged and drove the tail rotor's
thrust negative once yaw rate pushed the tail into its own wake. The bracket
keeps every step finite and deterministic.

Hover needs about 5° of collective and 292 W. Translational lift lowers that to
216 W at 8 m/s, and a 2 m/s climb raises it to 340 W.

`collectiveForThrust` inverts the same rotor, so the controller and the plant
agree exactly in hover.

## Rotor speed, flapping and the tail

Rotor speed is a state with 0.05 kg m² of rotor inertia:

- **Motor:** throttle scales a 6 Nm current limit, and a declared power limit caps
  it at `P / Omega`.
- **Load:** main rotor drag plus tail rotor drag through the 4.7:1 gear.

The main rotor turns counter-clockwise seen from above. The motor's reaction
therefore yaws the fuselage nose right, and the tail rotor pushes right at the
tail to oppose it.

The tip-path plane follows cyclic through first-order flapping. Its time
constant is `16 / (gamma Omega)`, with Lock number 3, giving about 36 ms. The
plane lags body rates gyroscopically and flaps back in proportion to advance
ratio. Hub moments come from the tilted thrust acting at the 0.22 m mast height,
plus a 25 Nm/rad hub spring. Servos follow a 25 ms lag. Skids hold the airframe
on the ground until the rotor lifts it.

## Control

`controller.ts` validates estimate epochs, the estimate reference, fresh
qualified IMU rates, measurement receipt and replay. Any fault latches neutral
outputs. The runtime passes the helicopter the same capture-time gyro rates it
gives the VTOL and quadcopter controllers. The 40 ms ESC telemetry packet carries
rotor speed and motor torque.

### Rotor speed

On the ground the rotor spools at flat pitch, ramping to 150 rad/s at 40 rad/s².
Lift waits until the rotor reaches 97 percent of nominal. A governor holds speed
with model torque feedforward at the commanded pitches, plus PI on measured
rotor speed. Once airborne, rotor speed outside 85 to 115 percent latches
`helicopter-rotor-speed`.

### Flight

Position feeds velocity, then acceleration, then the thrust vector:

- The thrust vector sets the target roll and pitch, and the heading is held.
- Thrust becomes collective through the inverse rotor model. The vertical loop
  is stiffer than the horizontal one, because the inversion cannot see the wind
  and so misjudges translational lift.
- Attitude error becomes body rates, then angular acceleration, then the disk
  tilt whose hub moment supplies it. That tilt is the cyclic command.
- The tail rotor cancels the motor reaction, plus the yaw acceleration demand.

Descent waits until the helicopter is within 1.5 m of the target horizontally,
holding the approach height it had when the target was set. The first version
held the current height instead, so vertical drift was never pulled back. It
climbed 4 m on an upwind approach. On touchdown the collective returns to flat
pitch with the rotor still governed.

## Scenarios

| Scenario | Fixture | Modeled outcome |
| --- | --- | --- |
| `nominal` | Calm air | Lands at the origin at 39 s, peak height 8.2 m |
| `crosswind` | 3 m/s from the west | Lands at 40 s, peak height 8.4 m |
| `power-droop` | 250 W motor limit from 12 s | Rotor droops to 130 rad/s, about 87 percent, and lands at 39 s |
| `power-limit` | 200 W motor limit from 12 s | Rotor falls below 85 percent, `helicopter-rotor-speed` at 15 s |
| `rotor-sensor-loss` | ESC telemetry dropped at 18 s | `helicopter-sensor-invalid` |
| `position-loss` | Position dropped at 18 s | `estimator-loss` |
| `host-loss` | Host stops at 18 s | Independent board expiry, `output-lease-expired` |
| `rc-override`, `kill` | Operator action at 18 s | `authority-revoked` |
| `power-loss` | Motor power 0 W from 18 s of plant time | Rotor falls below 85 percent, `helicopter-rotor-speed` in the air |
| `autorotation` | As `power-loss`, from a 20 m cruise, with `autorotation-v1` | Unpowered descent and flare, touchdown at 1.3 m/s, then `helicopter-autorotation-landed` |

A latched fault gives neutral outputs, which cut the throttle. Outside the
`autorotation` scenario a blocked helicopter is not a claim of a safe landing.

## Autorotation

The retained controller treats a power loss like any rotor speed fault. The
opt-in `createHelicopterController({ powerLossResponse: 'autorotation-v1' })`
flies the unpowered descent instead. Its declared values are
`helicopterAutorotation`.

- **Inflow.** Momentum theory has no solution between hover and the windmill
  brake state, which is where a rotor in autorotation runs. The plant option
  `inflow: 'empirical-descent-v1'` uses Leishman's empirical quartic for the
  induced velocity there, below an advance ratio of 0.05. Hover and climb are
  momentum theory exactly, and the quartic meets the windmill brake branch at a
  descent of twice the hover inflow within 4 percent. With this model the rotor
  at flat pitch needs about 1 N m in hover and is driven by the air at 8 m/s
  descent. Both power loss scenarios use it; the retained scenarios do not.
- **Detection.** ESC motor torque below 0.05 N m while throttle above 0.2 is
  commanded, for 100 ms. Throttle then stays at zero.
- **Descent.** Collective governs rotor speed with PI on its error, cyclic
  brings horizontal speed to zero, and the tail answers only the yaw demand
  because there is no motor reaction to cancel. Rotor speed below 60 percent in
  the air latches `helicopter-rotor-speed`.
- **Flare.** Once height falls below the stopping distance at 7 m/s squared
  plus 1 m, collective follows a constant deceleration profile down to a
  0.5 m/s touchdown, spending rotor energy for thrust.

From a 20 m cruise the rotor dips to 133 rad/s at entry, recovers to 146 rad/s
in a 7.5 m/s descent, and is still at 99 rad/s at touchdown at 1.3 m/s, with
collective at its 0.22 rad limit. From the retained 8 m cruise the rotor has
not recovered before the flare and falls below 60 percent at about 1 m, so the
scenario cruises at 20 m.

The skids can touch and lift off again between two contact samples, and the
position estimate does not see the impact. The flare therefore ends when skid
contact or an estimated height of zero is reported, whichever comes first. The
run stops on `helicopter-autorotation-landed` with neutral outputs, which keeps
the remaining rotor energy from lifting the aircraft again. The scenario also needs
`positionPrediction: 'fixture-imu'`: the GNSS-only prediction rejects fixes
during the hard vertical acceleration of entry. None of this is a measured
autorotation; rotor inertia, blade stall in the flare and skid loads are all
declared model values.

## Swashplate

The controller commands blade pitch: collective, forward cyclic and right
cyclic. `createHelicopterProfile(scenario, { swashplate })` passes those through
a head's servo allocation in `swashplate.ts` before the plant sees them. Without
the option they pass straight through, as in every retained result.

- **Mixing.** Servo outputs are in blade pitch equivalent radians, with azimuth
  measured from the nose toward the right side. The plate height at azimuth psi
  is `collective - forward cos(psi - phase) - right sin(psi - phase)`. The 3x3
  mixing matrix is inverted exactly, and a head whose servos lie on one
  diameter is refused.
- **Declared head.** `ccpm120Swashplate` puts servos at -60, 60 and 180
  degrees, with no phase advance. The throw is -0.2 to 0.37 rad, the blade
  pitch ranges plus full cyclic, and the slew limit is 2 rad/s.
- **Limits.** Collective has priority. When the full command does not fit,
  the cyclic shrinks along its own direction until every servo is inside its
  throw. A collective outside the throw on its own is clamped and the cyclic is
  dropped. The plant receives the pitch the servos actually produce.

Results, against the retained nominal flight:

| Head | Outcome |
| --- | --- |
| Mixing only, no slew limit | Path within 1e-6 m |
| `ccpm120Swashplate` | Completes, path within 6 cm |
| Slew limit 0.3 rad/s | Completes, path within 1.3 m, lands 0.3 s later |
| Throw capped at 0.16 rad | Nominal completes; `autorotation` flare is short of collective and touches down at 2.1 m/s |

The head geometry, phase and servo rates are declared values, not measurements
of a specific head.

## Remaining work

- Autorotation touchdown as a landed state, with forward speed entries and a height-velocity diagram.
- Ground effect, retreating-blade stall, and vortex ring state with forward speed.
- Blade twist, non-uniform inflow and coupled lead-lag dynamics.
- Identified rotor and fuselage coefficients.
- Swashplate link geometry, servo arm nonlinearity and measured phase for a specific head.
- External firmware SITL and HIL comparisons.

ArduPilot TradHeli and PX4 helicopter support remain unsupported as firmware
equivalents. This profile is an owned analog with its own contract.
