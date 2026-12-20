# Owned airship profile

Issue #12 adds a modeled buoyant airship to the shared sensor, estimator, mission,
authority and independent output watchdog pipeline. All physical outputs remain
inhibited. The airframe is fictional and unqualified, and no result here claims
SITL, HIL or flight evidence.

## Run and inspect

```sh
./buddy missions:simulate --profile airship --scenario nominal --seconds 120
./buddy missions:simulate --profile airship --scenario gust --seconds 120 --output /tmp/new-airship-mission
```

The `/missions` workspace also lists the airship. Its mission ascends to 10 m,
crosses `[30, 0, -12]` and `[30, 20, -12]`, and lands at the origin. Coordinates
are LOCAL_NED metres from the declared `0, 0, 100` WGS84 origin. The fence
radius is 120 m, and height runs from 1 m below the origin to 40 m above it. The
longest graph path is 160 s, which needs 6.7 Wh of the 21 Wh usable after the 30
percent reserve.

## Envelope and buoyancy

`plant.ts` models a 4.6 m by 1.75 m non-rigid helium envelope in the ISA
troposphere. The helium mass is fixed. The volume solves the ideal gas law
against an elastic differential pressure,

    (p_air + dP0 + E (V - V0) / V0) V = m R T

for `V`, which is the positive root of a quadratic. `dP0` is 300 Pa at the 7.4 m³
reference volume and `E` is 20 kPa. Buoyancy is `rho_air g V`, so climbing and
helium superheat both expand the envelope and raise lift together with the
pressure.

At the origin the airship is trimmed 0.45 N heavy, as airships are normally
flown. A 50 m climb raises the pressure by about 80 Pa. A 10 K superheat makes it
2.1 N light at 877 Pa. Helium temperature follows a declared superheat schedule
through a 30 s first-order lag.

The model has no ballonet, relief valve or gas venting. Above 1000 Pa or below
120 Pa the controller treats the envelope as out of limits and latches
`airship-envelope-pressure`.

## Dynamics

The body origin is the centre of buoyancy in BODY_FRD:

- **Added mass:** Lamb's prolate spheroid coefficients for fineness 2.6, which are
  0.14 axial, 0.76 transverse and 0.4 rotational, scaled by the displaced air.
- **Munk moment:** unequal added mass in the Kirchhoff form `(m22 - m11) u v`. It
  destabilizes yaw and pitch, and tail fins oppose it at 1.3 times its stiffness.
  With airflow, the hull therefore weathercocks into the relative wind.
- **Pendulum:** weight at a gondola centre of gravity 0.25 m below the centre of
  buoyancy, which restores roll and pitch passively.
- **Drag:** quadratic axial and crossflow drag on the envelope's frontal and side
  areas, plus small linear damping, against the declared wind.
- **Propulsion:**
  - Two side propellers of up to 5 N each, on a shared vectoring servo of up to
    ±90° with a 0.15 s lag and a 2 rad/s rate limit.
  - A stern thruster of up to 1.5 N at 2.3 m aft.

## Control

`controller.ts` validates estimate epochs, the estimate reference, measurement
receipt and replay, as the other profiles do. Any fault latches neutral outputs.
Roll and pitch are pendulum stable, so control covers height, track and heading.

### Height

An adaptive heaviness term learns the static force the hull needs from the
vertical velocity error. A climb starts at once. A descent waits until the
airship is within 3 m of the target horizontally, so a landing ends over the
pad rather than short of it. Near the ground a 0.3 m/s minimum touchdown rate
completes contact.

### Track

The wind is ground velocity minus the anemometer's air velocity, rotated to NED
and filtered over 3 s. In transit the airship flies the air velocity that yields
the commanded ground track, so it crabs into crosswind. Thrust waits on the
heading error, because the fins resist turning against the airflow.

Within 3 m of a target it holds station:

- It points upwind, or keeps its arrival heading in calm air.
- The surge axis trims along-track error.
- The stern thruster trims cross-track error.

### Allocation

The vector angle points the propellers along the requested forward and up
force. Two angles give the same force line with opposite thrust signs. Each
candidate is clamped and scored on direction error plus servo travel, which
gives hysteresis at the ±90° stops.

Differential propeller thrust yaws the hull while the vector leaves at least
0.6 m of lever. Otherwise the stern thruster yaws it. In transit the stern
thruster also nulls measured sideslip, and differential thrust cancels the
moment that adds.

The modeled sensors are a 2-D sonic anemometer, envelope differential pressure,
helium and ambient temperature, a gyro and the vectoring servo encoder. Each
packet arrives 40 ms after capture.

The first version used a surge-only pitot and assumed zero sideslip to estimate
the wind. Sideslip was then unobservable. The stern thruster turned any estimate
error into real sideslip, which the fins resisted, and the airship stalled or
spiralled near targets. Measuring sway airspeed removed that circularity.

## Scenarios

| Scenario | Fixture | Modeled outcome |
| --- | --- | --- |
| `nominal` | Calm air | Lands at the origin at 85 s |
| `headwind` | 1.2 m/s from the north | Lands at 103 s |
| `gust` | 2.5 m/s crosswind from 17 s to 27 s on the north leg | Peak cross-track 4.5 m, lands at 101 s |
| `superheat` | 10 K superheat from 15 s | Peak envelope pressure 844 Pa, lands at 104 s |
| `overpressure` | 25 K superheat from 15 s | `airship-envelope-pressure` at 1001 Pa, neutral outputs |
| `position-loss` | Position dropped at 30 s | `estimator-loss` |
| `sensor-loss` | Vehicle sensor packets dropped at 30 s | `airship-sensor-invalid` |
| `host-loss` | Host stops at 30 s | Independent board expiry, `output-lease-expired` |
| `rc-override`, `kill` | Operator action at 30 s | `authority-revoked` |

The gust exceeds the 2 m/s cruise airspeed. Every completing scenario stays
below 14 m and within 2.5 m of the pad at touchdown.

## Remaining work

- Ballonets, pressure-height logic and relief valves.
- Measured envelope stiffness, permeation, and solar and radiative heating.
- Identified added-mass, fin and drag coefficients.
- Mooring, ground handling and gusts during landing.
- External firmware SITL and HIL comparisons.

ArduPilot's Blimp mode set and PX4's airship attitude controller remain
unsupported as firmware equivalents. This profile is an owned analog with its own
contract.
