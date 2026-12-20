# Owned surface vessel profile

Issue #14 uses the shared owned vehicle runtime, estimator, mission executor, authority lease and independent board gate. Each run allocates a fresh execution session with its own sensor sequence and sampler container ledger; reusing a profile does not reuse live execution state. `surface:simulate` exercises a modeled vector-thrust harbour vessel. No actuator or sampler hardware endpoints are enabled. Run `./buddy surface:simulate --scenario nominal --seconds 120 --survey storage/framework/runtime/harbour-survey.json` to export the modeled survey through native Stacks file storage. Export defaults declare 0.05 m horizontal position sigma, 0.001 rad attitude sigma and 2 ms clock sigma; explicit `--position-sigma`, `--attitude-sigma` and `--clock-sigma` options carry those assumptions into the retained inputs. These are synthetic example budgets, not measured sensor specifications.

The 30 kg planar hull has body surge and sway forces limited to 50 N and yaw moment to 12 Nm. Mass, yaw inertia 8 kg m², linear current-relative drag 30 N s/m and yaw drag 8 N m s are explicit in `surfaceHull`. Weak wind-relative drag is modeled at 0.2 N s/m. Four millisecond integration retains momentum; neutral outputs allow current and wind drift. The retained scenarios have no wave, roll, pitch, capsize or grounding dynamics; see [Waves, attitude and grounding](#waves-attitude-and-grounding) for the opt-in model. There is no propulsion lag or saturation coupling model. The model needs a three degree of freedom vector-thrust actuator allocator; it does not represent every conventional twin-screw boat.

The controller consumes the owned raw-IMU/GNSS estimator and qualified rendered sensor packets, never hull truth. Position control runs at 20 ms, targets 0.7 m/s and uses measured yaw rate. The synthetic range sensor declares complete 360 degree coverage and 60 ms latency. Range includes the nearest circular harbour obstruction. The controller inflates it by hull radius, three range sigmas, reaction distance and a stop envelope assuming at least 0.5 m/s² deceleration. A collision, stale packet, replay, changed reference or scheduler gap latches inhibited output. This is an abort policy, not collision avoidance or COLREGs compliance. Zero thrust does not guarantee a physical stop.

The mission surveys two endpoints, explicitly requests one sample in `harbour-bottle-001`, returns to the declared safe point and settles below 0.25 m/s. Contact and stopped interlocks come from rendered measured quantities. Current and wind fixtures start after the 600 ms stationary estimator alignment. The `harbour-return` fixture inserts an explicit 100 percent energy decision after the first survey line. Consumed modeled energy selects the safe return branch and omits further survey and collection work. Nominal runs return after a successful sample. This deliberately strict authored threshold tests branch behavior; it is not an optimized energy policy. A sampler confirms only with enabled authority, a running payload task and an exact match to the pending event, task, operation, container, reference, issue/expiry epochs and requested position. Authority or task-scope loss during a pending sample latches uncertainty even if it later recovers. Uncertain or missing sample acknowledgement blocks the mission, requiring explicit operator inspection and a new run/container; it does not automatically repeat a collection or pretend the bottle is empty.

## Depth correction and export

The rendered sonar carries a quantized two-way travel time, 1480 m/s homogeneous sound speed, 0.3 m transducer draft and water level 0.4 m above `LOCAL_HARBOUR_MODEL_DATUM`. The bed fixture is 5 + 0.02 north + 0.01 east metres below that datum. `surfacePingFromMeasurement` preserves the capture/receipt epochs and reference. `correctSurfaceSounding` requires a capture-time pose from the same reference with an exactly aligned epoch, receipt latency at most 120 ms and a calibrated identity-mounted beam with capture-time attitude inside a 0.05 rad roll/pitch envelope. Slant range is travel time times sound speed divided by two. Vertical depth applies roll/pitch beam projection, adds draft and subtracts water level above the declared datum. The exported NED bottom position includes the attitude-projected horizontal acoustic footprint and transducer draft; the retained capture pose identifies vessel position separately. This local datum is synthetic and has no relationship to MLLW, LAT, geoid height or a real harbour benchmark.

Uncertainty is one standard deviation with independent travel-time, sound-speed, draft, water-level and residual-motion terms combined by root-sum-square. Vertical uncertainty includes first-order roll/pitch projection sensitivity. Horizontal uncertainty includes position, speed times clock uncertainty and a conservative independent three-axis angular bound. Caller-supplied position and attitude sigmas remain declared simulation assumptions, not estimator covariance: the owned estimator currently reports no attitude covariance. Unknown covariance, refraction, acoustic footprint, bottom classification, beam lever-arm uncertainty and angular correlations are not represented. Roll/pitch above the declared 0.05 rad envelope is rejected. The runtime propagates the last owned attitude to the measurement capture epoch using only a matching qualified BODY_FRD gyro with at most 60 ms extrapolation. Capture-pose provenance retains the original attitude and gyro epochs, original GNSS position epoch and both prediction epochs. Angular sigma must include uncertainty of that extrapolation; no full inertial fusion or absolute heading observation is claimed. Clock budgets must be finite and at least the sensor-declared sigma, which is bounded to 1..5 ms. The raw ping retains that declaration separately from the adopted clock budget so export revalidation rejects an understated budget. The export retains every raw correction input, timestamp, reference, position, local origin, datum, uncertainty convention and single-beam coverage limitation. It is a modeled JSON artifact, not an IHO S-102 product or certified charting survey.

NOAA describes sonar depth as a measured acoustic round trip and ties water-level reductions to a defined datum and benchmarks. Its survey requirements require instrument, sound speed, vessel motion, water level and other uncertainty sources to be evaluated for actual survey systems. These conventions motivate retaining raw corrections and explicit datum metadata here; our simplified budget does not demonstrate compliance with NOAA or IHO standards. Sources: [NOAA hydrographic equipment](https://nauticalcharts.noaa.gov/learn/hydrographic-survey-equipment.html), [NOAA standards and requirements](https://nauticalcharts.noaa.gov/publications/standards-and-requirements.html), [NOAA ellipsoidally referenced surveys](https://www.nauticalcharts.noaa.gov/learn/ellipsoidally-referenced-surveys.html).

## Waves, attitude and grounding

Three opt-in scenarios run the hull with a sea model and a declared bed:

```sh
./buddy surface:simulate --scenario waves --survey /tmp/modeled-harbour-waves.json --skip-tilted-pings --heave-sigma 0.02
./buddy surface:simulate --scenario beam-sea
./buddy surface:simulate --scenario shoal
```

Every other scenario keeps the calm planar hull, and its runs are bit-identical to before.

**Sea model**

- Waves are linear deep-water components. Each declares an amplitude, a period, the direction it
  travels toward and a phase.
- Roll follows the wave slope to starboard and pitch the slope ahead. Each is a damped second-order
  response: roll at a 1.8 s natural period with damping ratio 0.15, pitch at 1.4 s with 0.3.
- Heave follows the elevation at a 1.2 s period with damping ratio 0.4.
- The surface orbital velocity moves the water that the hull drag acts against. Body thrust is
  horizontal only through the cosine of the tilt about its axis.
- `short-chop-v1` combines 0.04 m at 2.6 s with 0.02 m at 1.9 s. `beam-sea-v1` is 0.1 m at 1.8 s,
  at the roll natural period, travelling east across the first survey leg.
- The hull capsizes at 0.9 rad of roll. It grounds when the keel, 0.35 m below the waterline,
  reaches the declared bed. A grounded or capsized hull is held in place; nothing after that
  point is modeled.

**Controller envelope**

The controller aborts with neutral output in two new cases:

- **Attitude:** estimated roll beyond 0.35 rad or pitch beyond 0.3 rad (`surface-attitude-envelope`).
- **Under-keel clearance:** less than 0.4 m (`surface-under-keel-clearance`). It is taken from the
  single beam's slant range projected by estimated tilt, less the 0.05 m of keel below the
  transducer.

The beam looks straight down, so this is an abort on shoaling water, not grounding avoidance.

**Results**

| Scenario | Outcome |
| --- | --- |
| `waves` | Completes in 21.6 s. 919 soundings kept, 132 skipped beyond the 0.05 rad tilt envelope |
| `beam-sea` | Roll passes 0.35 rad on the first leg; aborts at 4.2 s with neutral output |
| `shoal` | Aborts at 4.19 m north with 0.37 m true water under the keel; the bank meets the keel at 5.125 m |

Findings from the runs:

- **Survey export:** the default survey reduction refuses the whole export when any ping exceeds
  the tilt envelope, as a calm survey should. `--skip-tilted-pings` (`tiltedPings: 'skip'`) drops
  and counts them instead.
- **Heave error:** by default heave is not compensated. In `short-chop-v1` it shows up as up to
  0.075 m of depth error against the declared bed (0.037 m RMS), compared with none in calm water.
- **Heave compensation:** `--heave-sigma <m>` (`heave: { source: 'estimated-position', sigmaM }`) adds
  the estimated down position at capture to each depth and that sigma to its vertical uncertainty.
  Each sounding records it. In the chop this brings the error down to 0.008 m (0.003 m RMS).
  - The simulated GNSS fixture is close to ideal, so this shows the correction, not real heave
    sensing. A physical survey needs a measured heave source and its own uncertainty.
- **Sampling limit:** in an earlier, heavier draft of the chop (0.06 m at 2.6 s plus 0.03 m at
  1.9 s), the sample came back uncertain. The sampler's 0.25 m/s capture limit applies to 3D speed,
  and heave rate alone reached 0.29 m/s. That is the conservative outcome, so the policy is kept
  and the declared chop is gentler.
- **Drift amplitudes:** drifting in the declared chop, roll, pitch and heave stay below 0.06 rad,
  0.06 rad and 0.08 m. In the beam sea, roll passes the control envelope but the hull stays upright.
  A steeper 0.25 m beam sea capsizes it.

None of these are hull measurements. The natural periods, damping, keel draft and capsize angle are
declared values for a fictional hull, and there is no wave diffraction, slamming, broaching or
free-surface effect. Added mass is available separately, below.

## Thruster lag and added mass

`createSurfacePlant({ hull })` takes opt-in hull dynamics, and the `hull-dynamics` scenario uses
the declared `surfaceHullDynamics`. Without `hull`, every retained scenario is bit-identical.

- **Thruster lag:** each body axis reaches its command through a first-order lag. The declared
  example uses 0.25 s.
- **Added mass:** surge and sway forces divide by mass plus added mass in the body frame, and yaw by
  inertia plus added inertia. The example adds 3 kg in surge, 24 kg in sway and 2.4 kg m2 in yaw
  (10%, 80% and 30%), since a hull pushes far more water sideways than ahead. Coriolis and Munk
  moments are not modeled.

The declared example completes the survey mission in 21.1 s against 20.6 s, with no waypoint
overshoot. Sweeping the thruster lag on the same mission and hull:

| Thruster lag | Mission time | Furthest east, toward the 2 m waypoint |
| --- | --- | --- |
| 0.25 s | 21.1 s | 1.91 m |
| 1 s | 23.4 s | 2.09 m |
| 2 s | 28.2 s | 2.37 m |
| 3 s | 46.6 s | 2.58 m, oscillating before it settles |

The controller tolerates about 1 s of lag with under 0.1 m of overshoot. Beyond that it overshoots
and the mission slows sharply, so a real thruster's measured time constant decides whether the
gains need retuning. The values are declared, not identified from a hull.

## Remaining evidence

Physical gates remain: hull/allocator identification and stopping trials; waterproof power, RC takeover and independent kill; calibrated GNSS/IMU/DVL/compass and clock synchronization; surveyed sensor lever arms; sonar bar checks and sound-speed profiles; observed water-level datum transfer; uncertainty and coverage assessment; sample pump/valve/container identity, physical sealing and contamination controls; shore-supervised harbour trials and collision rules. Bench, HIL and water trials must be recorded separately. Simulated range and sample acknowledgements are not evidence of real sensing or real water collection.
