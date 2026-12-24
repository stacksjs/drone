# Owned spacecraft profile

Issue #12 adds a modeled spacecraft free-flyer to the shared sensor, estimator,
mission, authority and independent output watchdog pipeline. All physical outputs
remain inhibited. The vehicle is fictional and unqualified, and no result here
claims SITL, HIL, laboratory or space evidence.

## What it models

Laboratories test spacecraft control with a vehicle that floats on air cushions
over a flat floor. It moves without friction in two directions and yaw, and
gas thrusters are its only actuators. PX4's experimental spacecraft support
targets [a vehicle of this kind](https://github.com/PX4/PX4-Autopilot/blob/ddcaad6601be20453ec6acd0f08e567af3a7e1bb/ROMFS/px4fmu_common/init.d/airframes/70000_atmos)
with eight one-way thrusters.

This is not a model of orbit. The shared inertial sensors and estimator assume
gravity and a level reference, which hold on a laboratory floor and not in free
fall. The shared position fixture stands in for the motion capture a laboratory
would use.

## Run and inspect

```sh
./buddy missions:simulate --profile spacecraft --scenario nominal
./buddy missions:simulate --profile spacecraft --scenario thruster-closed --output /tmp/new-spacecraft-mission
```

The `/missions` workspace also lists the spacecraft. It approaches `[3, 0, 0]`,
moves to `[3, 1.5, 0]` while turning to face east, leaves through
`[1.5, 1.5, 0]` and stops at the origin. Every task requires 1 s within 0.15 m
and below 0.06 m/s. The fence radius is 5 m.

## Dynamics

| Quantity | Declared value |
| --- | --- |
| Dry mass and gas | 16 kg and 0.2 kg |
| Yaw inertia | 0.3 kg m² |
| Thrusters | Eight of 1.5 N, 0.12 m from the centre of mass |
| Specific impulse | 60 s |
| Valve and nozzle lag | 6 ms |
| Tank | 0.56 L, about 300 bar when full |

- **Valves are open or closed.** The plant refuses any other command. A ninth
  valve isolates the gas supply and is closed whenever outputs are neutral.
- **Gas is finite.** Every opening uses gas at the declared specific impulse and
  lightens the vehicle. Thrust falls once the tank is below 10 bar.
- **Nothing slows it down.** There is no drag or friction, so closing every
  valve leaves it moving at its last speed.

## Control

The controller tracks position at up to 0.25 m/s and heading with rate damping.
It turns the wanted force and moment into an average opening for each opposing
thruster pair. Turning is served first, up to half of each pair, so a long push
cannot take away heading control.

Each 20 ms step opens a valve fully or not at all. The share a step could not
deliver carries into the next one, and demand in the other direction cancels it.

Only gas can stop this vehicle, so the controller always keeps twice what
stopping from the current speed and turn rate needs, plus 10 g. When the tank
reaches that reserve it abandons the route, brakes to rest and then latches
`spacecraft-propellant-reserve`.

Replayed or stale sensors, a clock gap, a changed estimate reference, more than
0.6 m/s, more than 1.5 rad/s or more than 8 m from the origin also latch a fault
and close every valve.

## Scenarios

| Scenario | Outcome |
| --- | --- |
| `nominal` | Completes in 45 s and uses about a third of the gas |
| `floor-slope` | Completes on a floor 0.003 and 0.002 m/s² out of level |
| `thruster-closed` | Completes with one forward thruster dead from 5 s |
| `thruster-open` | One forward thruster sticks open at 12 s. The opposing one holds position until the gas reserve, then the vehicle stops and the supply valve closes |
| `low-propellant` | Starts with 45 g, reaches the reserve on the second leg and stops |
| `position-loss` | Blocked by `estimator-loss` |
| `sensor-loss` | Blocked by `spacecraft-sensor-invalid` |
| `host-loss` | The independent board closes the valves when the output lease expires |
| `rc-override`, `kill` | Blocked by `authority-revoked` |

**A kill does not stop this vehicle.** The last five scenarios close every valve
while it is moving at about 0.25 m/s, and it then drifts about 2 m in 8 s. A real
test floor needs its own barrier or tether. Completing the route is not a
standstill either: the arrival limit allows a slow remaining drift.

## Remaining work

- Free fall, orbit, attitude in three axes, reaction wheels and star trackers.
- Air-bearing friction, floor unevenness and the gas the bearings use.
- Tank cooling as gas leaves, valve bounce and thruster plume effects.
- Identified thrust, mass and valve timing from a real vehicle.
- Comparison with PX4's spacecraft modules, which this profile does not run or copy.
