# Owned fixed-wing profile

The `fixed-wing` v2 profile is our original aerodynamic trainer simulation on the common owned vehicle runtime. It starts motionless on a level runway, takes off using propeller thrust and elevator rotation, flies a survey waypoint, follows a descending approach and brakes after modeled wheel contact. All actuator outputs remain simulation-only. This is an executable development baseline for issue #12, not flight qualification.

`./buddy air:simulate --scenario nominal --seconds 120` runs the native Stacks command. `crosswind` adds a 2 m/s east wind after startup. `airspeed-loss`, `position-loss`, `host-loss`, `rc-override` and `kill` exercise distinct sensor or authority losses after 12 seconds. Fault inhibition means actuator leases cease or neutralize. An airborne aircraft can continue moving or fall after neutral output; these fixtures do not establish a safe emergency landing.

## Dynamics and control contract

The fictional airframe has mass 2 kg, wing area 0.8 square metres, span 2.4 m, chord 0.333 m and diagonal inertias 0.18, 0.25 and 0.35 kg square metres. Air density is fixed at 1.225 kg per cubic metre. Propeller thrust is bounded at 14 N and electrical power is modeled as 8 W plus 250 W times throttle. None of these constants describes a purchased or identified airframe.

The plant integrates Newton-Euler translation and rotation at a maximum 10 ms step. The common runtime uses 4 ms. Relative air velocity is ground velocity minus wind, rotated into BODY_FRD. Dynamic pressure is half density times speed squared. Lift acts perpendicular to the longitudinal relative airflow and drag opposes it. The pre-stall lift coefficient is 0.25 plus 4.8 times angle of attack, bounded before a declared post-stall loss. Drag includes profile, induced and incidence contributions. This follows the definitions in [NASA's lift equation](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/lift-equation/) and [NASA's discussion of incidence and drag](https://www1.grc.nasa.gov/beginners-guide-to-aeronautics/inclination-effects-on-drag/). The actual polar and moment derivatives are original modeling assumptions, without wind-tunnel identification.

Aileron, elevator and rudder produce dynamic-pressure-scaled moments with angular-rate damping. Positive elevator in this API requests a nose-up moment; its sign is a declared actuator convention, not a wiring or servo configuration. Wheels contribute bounded rolling resistance and braking only during contact. Contact constrains the level runway vertically. The model does not resolve tire suspension, ground damage, propeller wash, surface actuator lag, propeller efficiency, aeroelasticity, spin, gust spectra, full sideslip-coupled lift or compressibility. A control surface has no aerodynamic authority at zero relative speed.

The controller receives owned estimator attitude and LOCAL_NED position and velocity, plus independent modeled pitot/angle/rate/contact observations. It never receives plant truth. A capture-bound packet reports quantized airspeed, angle of attack, sideslip, angular rates, wheel contact and a speed-threshold stopped indication. Its declared transport delay is 60 ms. Policy rejects future, stale, altered, lower-sequence and mismatched boot/reset-reference observations. Identical retained packets are allowed until their age limit of 160 ms. Sensor qualification and flight-envelope faults latch for the controller's lifetime. Restarting a controller does not authorize rearming.

Original bounded specific-energy feedback adjusts throttle using altitude and airspeed deficits. Pitch allocates climb rate while reducing nose-up demand as airspeed falls. Heading error sets a bank target bounded to 0.5 rad. Attitude errors request bounded roll and pitch rates; surface allocation scales requested angular acceleration by inertia and measured dynamic pressure. This keeps takeoff acceleration within the owned estimator's existing innovation gates without weakening them. The nominal target airspeed is 13 m/s; runway rotation begins at 10 m/s. The airborne envelope rejects speed below 8 m/s or above 25 m/s, excessive angle of attack, bank and pitch. This is a simulation envelope, not an aerodynamic certification or complete stall-recovery law. [FAA's flight-controls and aerodynamics reference](https://www.faa.gov/regulations_policies/handbooks_manuals/aviation/phak) explains why stall depends on critical angle of attack, not a single airspeed threshold.

**Turns.** A steady banked turn needs a constant nose-up body pitch rate, the yaw rate times the
sine of the bank. The pitch-rate target carries that as a feedforward. Without it the attitude loop
settled about 0.035 rad nose-low in any sustained turn. A paused loiter then spiralled down and
reached the ground 23 s into a pause, where the mission blocked on estimator loss. With the
feedforward, a 60 s pause holds within 3.5 m of the pause height.

The paused orbit is still a drifting loop that reaches up to about 150 m from its loiter centre,
not a 45 m circle. The roll loop reaches only about 0.05 rad/s, because its aileron gain ignores
roll damping. After a long pause the mission's moving target also restarts from the hold point, so
the remaining waypoint time can run out. Both are tracked as follow-up work.

Landing captures a runway heading, follows a 5.5% along-track descent with vertical-rate feedforward, reduces speed to 10.5 m/s, then closes throttle and brakes after fresh contact. The modeled intercept aims 0.25 m below the contact plane to guarantee a finite crossing instead of asymptotic altitude holding. Overshooting the touchdown goal retains runway heading instead of commanding a turnback. Mission completion additionally requires estimator arrival and qualified contact/stopped evidence in the common runtime. The land goal is 650 m north of startup, so the nominal route has room for departure and approach without an impossible zero-radius turn. A paused airborne mission requests a bounded 45 m orbit. A paused airframe still on the runway closes throttle and holds brakes. Physical and crosswind approach acceptance still require measured aircraft and runway evidence.

## Total energy control

`createAirProfile(scenario, { energyControl: 'tecs-v1' })`, or `./buddy air:simulate --energy-control
tecs-v1`, replaces the recorded airborne throttle and pitch laws with a total energy controller in
`resources/functions/drone/vehicles/air/tecs.ts`. The recorded `bounded-energy-v1` feedback stays the
default, and every retained fixed-wing result is unchanged. Runway, landing rollout, attitude, surface
allocation and envelope checks are shared by both.

- **Throttle** closes the specific total energy rate, gravity times climb rate plus airspeed times its
  rate. Only propulsion changes total energy. A feedforward maps the demand between idle sink
  (1.5 m/s) and full-throttle climb (1.8 m/s) around a declared 0.3 cruise throttle. A damping term
  and a conditionally integrating trim follow it.
- **Pitch** closes the specific energy balance rate between height and airspeed, around the level
  trim angle of attack. Pitch exchanges energy without changing the total.
- **Demands.** The climb demand comes from the existing height and glide-slope guidance. The airspeed
  demand is 0.4 /s times the airspeed error, within 1 m/s².
- **Underspeed.** Below 10 m/s, 2 m/s above the 8 m/s minimum, the balance weight ramps from
  equal toward airspeed only. Climb demands are refused and throttle goes to full, so pitch never
  spends the last margin above stall on height.

| Retained mission | Survey airspeed | Survey climb | Completes |
| --- | --- | --- | --- |
| Recorded feedback, still air | 14.25 to 18.16 m/s | 9.9 m | 51.8 s |
| TECS, still air | 12.90 to 13.39 m/s | 8.8 m | 58.3 s |
| TECS, 2 m/s crosswind | 12.89 to 13.38 m/s | 8.8 m | 59.1 s |

The recorded feedback never slows to its 13 m/s target during the survey. TECS climbs the same leg
within 0.4 m/s of it, which is the decoupling the structure exists for.

A 6 m/s tailwind ramped in over 8 s during the survey shows the underspeed protection:

- TECS keeps airspeed at or above 10.4 m/s and lands.
- The recorded feedback lost its estimate and blocked in the same shear.
- At 8 m/s of shear, both controllers time out the mission. Only the recorded feedback fell to
  6.25 m/s.

A sudden 4 m/s tailwind step still drops airspeed below the minimum before either controller can act,
because the model applies wind instantly. These are declared constants on a fictional airframe. There
is no identified drag polar or propulsion map, and nothing here is flight evidence.

## Thermal soaring

`createAirProfile(scenario, { thermals, soaring: airSoaringConfig })` adds stationary Gaussian
thermals to the plant and lets a paused loiter soar them. Without the options nothing changes:
nominal, crosswind and fault runs are byte-identical.

- **Thermal model:** an updraft of `core * exp(-(r / radius)^2)` at every height. No drift, lean,
  pulsing or surrounding sink.
- **Lift estimate:** total energy rate (climb plus airspeed change as height), minus the
  propeller's work, plus the sink of the trainer's own polar at the current airspeed and bank. In
  the reference run it trails the true updraft by about 0.4 s.
- **Entry:** waits 5 s after the pause for the throttle step to settle, needs 0.4 m/s of lift
  averaged over 1 s, and starts once the lift has passed its peak. The circle is centred where the
  strongest lift was flown, 1.3 s back to allow for the estimate's lag.
- **Circling:** a 24 m radius at 10.5 m/s with the throttle closed and pitch flying the polar glide
  angle. Every step the centre moves, at up to 1.5 m/s, toward the lift-weighted centroid of the
  last full circle.
- **Exit:** at the 70 m ceiling, 5 m below the pause height, or once a full circle averages under
  0.1 m/s after 12 s. The powered loiter then takes over.

Circling needed three corrections that apply only in this mode:

1. **Bank:** up to 0.6 rad, against 0.5 rad elsewhere.
2. **Aileron and elevator:** they also cancel the aerodynamic roll and pitch damping of their
   target rates.
3. **Rudder:** it coordinates the turn instead of the ordinary law's `-0.6 beta - 0.08 r`. That
   law settles a turn with about 0.1 rad of sideslip, whose side force cost a quarter of the turn
   rate and kept the circle wider than the thermal.

[Issue #131](https://github.com/stacksjs/drone/issues/131) tracks applying these to the ordinary loiter.

The trainer's best sink in a 0.57 rad bank is about 1.45 m/s, so only a thermal whose lift on a
24 m circle beats that can be climbed. Over a 60 s pause, with one 40 m radius thermal on the
powered loiter's path (`bun tests/fixtures/air/soaring.ts`):

| Thermal | Powered loiter | Soaring |
| --- | --- | --- |
| None | 7.9 m, 1.37 Wh | identical |
| 1.2 m/s core | 7.6 m, 1.25 Wh | 5.8 m, 1.19 Wh |
| 2.5 m/s core | 7.2 m, 1.13 Wh | 18.9 m, 0.53 Wh |
| 2.5 m/s, 28 m off the path | 7.3 m, 1.15 Wh | 18.0 m, 0.52 Wh |
| 2.5 m/s, earlier on the loop | 8.5 m, 1.13 Wh | 21.6 m, 0.27 Wh |
| 3 m/s, 27 m off the path | 7.4 m, 1.21 Wh | 7.0 m, 1.20 Wh |
| 3.5 m/s core | 7.2 m, 1.06 Wh | 40.5 m, 0.51 Wh |

Each run starts at 10.1 m, and the table gives the height at the end of the pause and the
propulsion energy. In the 3 m/s case the loop only grazes the thermal's edge: soaring enters weak
lift, can't find the core within 12 s and falls back. Weak lift costs height down to the floor but
never below it. These are a declared polar and a synthetic thermal, not a measured glider or
atmosphere.

## Evidence and remaining scope

Public tests cover independent dynamic-pressure force values, lift loss after the declared stall angle, zero-speed surface authority, wind-relative lift, wheel kinetic-energy dissipation, controller energy response, packet replay and reference loss, malformed estimates, stall/bank inhibition, loiter decisions and caller ownership. Common runtime tests additionally exercise the raw IMU/GNSS pipeline through the owned estimator and mission engine. Those tests establish only the scenarios and bounds they execute. The retained nominal and 2 m/s crosswind missions complete after 51.2 and 51.7 seconds of execution, respectively, with fresh modeled wheel contact and stopped indications. Independent truth evaluation places the final nose at 656.382 m and 655.331 m north for a 650 m goal. Maximum altitude is 17.850 m and 17.678 m; maximum estimator position error is 0.071 m and 0.060 m. Qualified airborne airspeed remains at least 11.23 and 11.27 m/s, with maximum absolute modeled angle of attack 0.028 rad in both runs. These are deterministic modeled results, not measured flight or timing performance.

The following issue #12 families remain explicitly unsupported: VTOL transitions and tilt mechanisms, TECS envelope adaptation from identified energy and polar models, airframe identification, soaring with measured polars and real thermals, and spacecraft. Buoyant flight has its own modeled [airship profile](vehicles-airship.md) and rotorcraft a modeled [helicopter profile](vehicles-helicopter.md). Fixed-wing support here does not imply support for those families. Return and loiter guidance are available at the mission/control contract, but a complete wind-aware approach planner, stall recovery, airspeed sensor hardware calibration, identified coefficients, physical servo allocation, SITL comparisons and HIL/flight acceptance remain open. No external ArduPilot or PX4 control code is copied or required.
