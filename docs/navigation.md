# Owned range-backed navigation

Issue #11 adds perception, bounded route planning, selected metric-target intents and a navigation
supervisor above the owned mission/estimator/control/authority physics pipeline. Physical outputs
remain inhibited. The source is under `resources/functions/drone/navigation/`.

```sh
./buddy navigation:simulate
./buddy navigation:simulate --scenario replan
./buddy navigation:simulate --scenario range-loss
bun scripts/navigation-evidence.ts
```

The same command builds into the standalone Stacks CLI. `--seconds` is an integer 8..120. A normal
or replanning run must complete; deliberately faulted scenarios must block, or the command fails.
The public function returns mission and navigation traces; CLI output summarizes their row counts.

The private `createNavigationSession` in `navigation/runtime.ts` adds a retained vehicle
experiment for issue #24. It waits for one explicit `requestStart()`, consumes that attempt
even if refused, and advances on a bounded absolute virtual clock through `advanceTo()`.
The mission trace stops at its first terminal decision while the board, motor dynamics,
raw sensors and estimator continue. `stopHost()` instead stops every host update and
revocation; the independent board expires its last frame while cached host observations
remain explicitly stale. Invalid clocks permanently remove host launch eligibility.
Snapshots are detached copies. This single-attempt interface remains bounded to 120 seconds.

The separate private `createNavigationOccurrenceSession` accepts at most two distinct
`requestOccurrence({ id, issuedAtMs, decision: 'approve' | 'deny' })` attempts over a fixed
180 second experiment. Each fresh approval is bound at request and actual arm time;
refused, denied and overlapping identities remain consumed. Only a completed mission
with fresh grounded/stopped observations can admit another flight. Both flights share
the same body, raw feeds, estimator, controller, supervisor, watchdog, absolute clock
and nominal energy ledger. Completed per-occurrence results remain frozen and replayable.
These are unsigned local fixture decisions. Optional `contact: 'nominal'` adds a modeled
selected-pad contact check after completion. See [the contact model and its limits](patrol-contact.md).
Optional `charge: 'nominal'` additionally requires explicit charge approval and independently
observed isolation before another flight. See [the partial-charge model](patrol-charge.md).
A [finite native recurrence ledger](patrol-recurrence.md) keeps due slots separate from
explicit local reviews. A [finite patrol command](patrol-cli.md) composes this model with
explicit unsigned decision files and separate charge opt-in. Optional [recording and replay](patrol-recording.md)
retains bounded input and an exact summary for a fresh model comparison. The separate
[authenticated review ledger](patrol-review.md) records owner-only intent, decisions and
consumption through native Stacks Auth, Gates and SQLite without runtime handoff or launch
authority. Production scheduling, runtime recovery, a patrol workspace and physical docking remain open.
See [ADR 27](adr/0027-retained-patrol-runtime.md).

## Data flow and references

1. The original synthetic range renderer produces quantized BODY_FRD vectors, capture/receipt epochs,
   sequence/reference identity, three visible arc samples per modeled cylindrical obstacle, three
   terrain samples and an explicitly named landing target. Plant truth is confined to rendering
   and independent evaluation. This is not a complete camera, LiDAR or occlusion renderer.
2. The detector consumes the estimator's capture-time pose, a declared identity mount calibration
   and uncertainty. It fits exclusion cylinders and a local plane, transforms the selected target
   into LOCAL_NED and computes observed virtual capture-to-receipt delay. Degenerate geometry,
   unavailable capture pose, partial coverage and unsupported evidence fail qualification.
3. A bounded visibility graph routes around inflated exclusion columns. A separate navigator checks
   position/authority, reference, origin, monotonic time, sequence and freshness; generates targets;
   and replans against new observations. It never arms or owns actuator IO.
4. The mission engine owns high-level takeoff, survey, return and landing acceptance. The navigator
   consumes the complete task goal, rather than the mission's direct target ramp. Position targets
   still pass the existing authority lease, controller gate and modeled board watchdog.

The mission remains a fixed-origin v1 reference. Navigation explicitly interprets its airborne goal
as a horizontal goal plus a declared terrain clearance. The fixture uses a shallow plane D=-0.03N,
1.2 m clearance and a landing site near the planned origin. The authored origin-relative survey
waypoint is [5,0,-1.35], so mission acceptance and navigation agree on altitude. This is not general
terrain-aware graph compilation.

The authored approach waypoint [2.5,-2.5,-1.275] splits the conservative detour into two legs.
Each leg retains the v1 20-second task limit and 500 ms settling requirement. This budgets the
route without relying on a platform choosing one side of an equal-cost path. The navigator still
computes obstacle clearance and the second detected column changes the return route.

## Constraints and planning

Range packets declare complete 360 degree modeled coverage within 8 m. Incomplete coverage is
rejected, and route vertices must stay inside the observed sphere after inflation. Columns conservatively
exclude all flight altitudes. There is no vertical overflight, unknown-space permission or inference
that missing detections imply a real sensor saw clear space. Up to eight cylinders produce at most
130 graph vertices; Dijkstra searches a circumscribed 16-point boundary around each inflated column.
Every candidate segment is checked against all columns. Horizontal fence and vertical center bounds
are checked separately; the altitude ceiling remains the existing authority/mission convention.
The renderer includes cylinders intersecting the coverage boundary. The navigator checks current
position and each command against the latest coverage on every tick, including between replans.

The clearance envelope is:

```
reaction = speed * (rangeAge + clockUncertainty + controllerDelay)
braking = speed² / (2 * assumedDeceleration)
clearance = reaction + braking + rangeAndPoseUncertainty + bodyRadius + trackingMargin
```

Capture/receipt delay is included in range age, not added twice. The detector adds three times the
sum of declared range and position sigma. The profile uses 0.5 m/s² assumed braking, 250 ms assumed
controller delay, 0.3 m horizontal body radius and 0.2 m tracking margin. Planning also budgets at
least 0.8 m/s and the full 200 ms age window, plus a separate 0.3 m path-following allowance.
Actual measured speed can enlarge that envelope. Targets ramp at 0.6 m/s. Replanning occurs at
least every 200 ms and immediately when the current segment is obstructed or the goal changes.
A 40 ms execution gap, invalid/stale/replayed range, reference/origin change, authority loss, speed
over 1.5 m/s, current braking-envelope intrusion or absent route latches release.
An inflated planning margin above the planner's supported 4 m limit also releases control.

These principles account for sensor and controller delays and prohibit unobserved directions,
consistent with [PX4's collision-prevention guidance](https://docs.px4.io/main/en/computer_vision/collision_prevention#cp-delay-delay-tuning).
This is an original planner and an assumed control envelope, not PX4's implementation or verified
physical stopping performance. On a fault the fixture disarms and zeros modeled thrust. This is
not a physical brake maneuver or emergency landing.

## Follow, orbit, RTL and precision landing

`navigationGoal` supports route/RTL, a fixed metric offset from an explicitly selected target,
and a speed-bounded orbit around that selected metric target. Target identity, reference and age
must match; loss never selects a different person. Image-space boxes are not accepted. Follow and
orbit geometry and loss behavior have public API tests, and the long campaigns below fly them
through the full physics, estimator, controller and range perception path.

Landing requires the selected site ID, less than 0.1 m declared uncertainty, agreement within
0.18 m of the planned site and a terrain slope below 0.07. The landing position is reconstructed
from range, not copied into policy from world truth. Its down target is constrained to D<=0 to
respect the origin-plane fence despite small measurement error. Missing, switched or inconsistent
sites release control. The modeled body contacts terrain through 10 cm landing gear. Physical
landing detection, sensor calibration and general slope-contact dynamics remain unvalidated.

## Evidence and remaining acceptance

The retained [report](https://github.com/stacksjs/drone/blob/main/docs/navigation-evidence.json) contains seven scenarios generated by the public
physics function. Avoidance and replanning runs complete the owned mission, return and land within
3 cm of independent selected-site truth. The replanning case adds a second perceived column and
changes the actual return path. Fault cases verify range/position/site loss, delayed range and RC
takeover with neutral terminal board output. Public tests also cover fitted geometry, analytic
braking values, follow/orbit, terrain/fence conflicts and latched replay/reference/clock faults.

The nominal capture-to-receipt delay is measured as 60 ms on the **virtual fixture clock**. Range
and pose uncertainty, deceleration and controller-delay budgets are declared simulation assumptions.
No physical perception-latency or stopping measurement has been retained. A startup delay scenario
fails closed before a usable packet arrives, without claiming a measured 240 ms accepted stream.

Issue #11 remains open for physical range/camera extrinsic and time calibration, real coverage and
occlusion models, independently measured uncertainty and braking bounds, dynamic obstacle motion,
terrain contact and surveyed terrain, full terrain-aware mission semantics, a measured person tracker, HIL and hardware trials. Nothing
in this release enables physical flight. See [ADR 11](adr/0011-owned-navigation.md).

## Long follow and orbit campaigns

`runFollowCampaign` in `navigation/follow-campaign.ts` flies the owned rigid body, estimator,
controller, synthetic range perception and navigator against people walking declared paths for up
to 600 seconds. Person A walks a 6 by 4 m loop at 0.4 m/s with a 3 s pause at each corner, so the
target stops, starts and turns. People are also range obstacles, at 0.3 m radius and 1.8 m tall.

The person tracker is declared, not measured. It reports one metric position per track every
100 ms, 100 ms late, with 5 cm seeded noise. Two failures are modeled: the `occlusion` scenario
drops the selected track for 3 s, and in `crossing` a second person crosses A's path at right
angles and the tracker swaps the two labels when they pass within 0.4 m.

`createSelectedTargetGuard` sits between the tracker and the navigator. It withholds the selected
track when it is missing, when it jumps further than 2 m/s plus 0.3 m allows, or when another track
comes within 1 m. A jump and ambiguity both latch until the operator selects explicitly, so a swap is
never followed silently. Every navigator block also latches, so after a loss the operator re-engages
explicitly and the vehicle holds its last command until then. Following holds a 3 m clearance, above
head height, 3 m behind the person.

Retained results, 240 s each with seed 1 ([report](https://github.com/stacksjs/drone/blob/main/docs/follow-campaign-evidence.json),
regenerated by `bun scripts/follow-campaign-evidence.ts`):

| Run | Navigating | Error median / p95 / max | Closest to a person | Outcome |
|---|---|---|---|---|
| follow-walk | 234 s | 0.53 / 0.57 / 0.61 m | 2.10 m | never blocks |
| orbit-walk, 2.5 m at 0.15 rad/s | 234 s | 0.12 / 0.21 / 0.25 m radial | 1.96 m | never blocks |
| occlusion | 229 s | 0.53 / 0.57 / 0.62 m | 2.09 m | holds 3 s, resumes on re-engagement |
| crossing, guarded | 224 s | 0.53 / 0.58 / 0.65 m | 2.11 m | holds 9.9 s on ambiguity, no time on the wrong person |
| crossing, unguarded | 76 s | 0.54 / 4.28 / 4.76 m | 1.20 m | follows the other person for 8.6 s, then loses them |

The steady 0.5 m follow error is lag: the navigator moves its command at 0.6 m/s behind a person
walking at 0.4 m/s, with tracker latency and position-loop lag on top. The unguarded crossing is
there to show what the guard prevents; it is not a supported mode.

Building the campaign found a range feed defect. The feed chose people by horizontal distance,
while the detector rejects any point beyond the 8 m range, so above the sampled 1.2 m height a
person near the edge invalidated the whole range map. The feed now returns only points within range.
The retained navigation evidence is unchanged.

These are simulation results. The tracker, its noise, latency and swap model, and the walking
paths are assumptions. No measured person tracker, camera pipeline or flight supports them, and
the authority, board and mission engine are not part of the campaign loop.

## Gridded terrain following

`navigation/terrain.ts` adds a terrain model beyond the single tilted plane. The navigator can use
it as an opt-in; see [In the navigator](#in-the-navigator). The navigation runtime and its physics
still use the plane.

**The grid**

- `TerrainGrid` holds surface down values on a regular north-east grid: 0.5 to 100m cells and up to
  512 samples a side. As elsewhere in LOCAL_NED, down is positive, so higher ground is more negative.
- `terrainGridDownAt()` interpolates bilinearly inside the grid and returns null outside it.
- `terrainGridHighestDown()` bounds the highest ground under a horizontal footprint. A bilinear
  cell never rises above its highest corner, so the least down value of every cell the footprint
  touches is a safe bound.

**The profile**

`planTerrainFollowing()` samples a horizontal path and returns the lowest altitude profile that:

- keeps the declared clearance above the highest ground under the footprint at every sample, and
- never climbs or descends faster than the declared grade per horizontal metre.

In down coordinates the profile is `z(s) = min over s' of (r(s') + grade * |s - s'|)`, computed
exactly by one forward and one backward pass. It therefore starts climbing before rising ground at
the grade limit, instead of reaching it late.

Each requirement is tightened by half a sample at the grade limit. As a result, the straight profile
between samples also keeps the clearance above all ground within the footprint minus half a sample
of the path. A dense check against the true surface over a 10m ridge confirms this.

### In the navigator

`createNavigator({ ..., terrain: { grid, footprintM, maximumGrade } })` gives every replanned route
a terrain-following altitude for the route, return, follow and orbit intents. Landing keeps the
planar map checks.

- **Route altitude:** the planned horizontal route, starting at the current position, is resampled
  every 0.5 m. Each sample takes the profile altitude for the intent's clearance.
- **Origin plane:** ground below the origin plane cannot pull a route under it. The minimum of two
  grade-limited profiles is still grade-limited.
- **Refusals:** a route that leaves the grid blocks with `navigation-terrain-unmapped`. One that
  would rise above the fence ceiling blocks with `navigation-terrain-ceiling`.

Measured with exact command tracking over a 1.5 m ridge, 1.2 m clearance, a 0.5 m footprint and a
0.6 grade:

- **With the grid:** every command keeps 1.200 m over the footprint. The climb starts at the
  origin and reaches 2.85 m above the origin plane, and the route arrives 6 m north in 13.1 s.
- **Plane only:** the route stays at 1.2 m and passes 0.3 m below the ridge top.

This is the decision seam only. Tracking error, vehicle climb limits and terrain contact in physics
are not exercised.

**Limitations**

- The grid is declared, not surveyed.
- Vegetation and obstacles are not represented.
- The footprint is a tracking allowance, not a measured error bound.
- The grade is a planning limit, not a vehicle climb model.

### Terrain campaigns

`runTerrainCampaign` in `navigation/terrain-campaign.ts` flies waypoint routes through the same
owned loop as the follow campaigns (`navigation/flight-loop.ts`). The navigator holds a gridded
terrain model with 1.5 m clearance, a 0.5 m footprint and a 0.6 grade limit, inside a 15 m fence
with a 6 m ceiling. Each leg must fit inside the observed 8 m range with the planner's margin, so
routes are flown as legs of about 5 m.

The plant's own ground is still the flat origin plane, so the vehicle cannot touch the modeled
terrain. Clearance is evaluated from truth position against the highest grid point under the
0.3 m body radius, at every 20 ms host step after takeoff
([report](https://github.com/stacksjs/drone/blob/main/docs/terrain-campaign-evidence.json),
regenerated by `bun scripts/terrain-campaign-evidence.ts`):

| Run | Outcome | Clearance min / mean / max |
|---|---|---|
| ridge: over a 2.5 m ridge and back, four legs | completes in 70 s | 1.52 / 1.99 / 3.59 m |
| rolling: four 5 m legs over 1.6 m hills | completes in 57 s | 1.49 / 1.75 / 2.02 m |
| unmapped: second leg leaves the grid | blocks `navigation-terrain-unmapped` and holds | 1.52 / 1.75 / 3.59 m |
| ceiling: 5 m hill needs 6.5 m, above the 6 m ceiling | blocks `navigation-terrain-ceiling` before climbing | 1.52 / 1.65 / 1.67 m |

The rolling minimum is 7 mm under the planned clearance. That is position-loop tracking error, so
a real clearance should budget for tracking as well as the map. The 3.59 m maximum on the ridge is
the grade limit: the profile climbs early and descends slowly, holding extra height near the slopes.
Both blocks happen at the moment the next leg is planned, and the vehicle holds over the last
waypoint. These are simulation results against declared height maps; no surveyed terrain, terrain
contact model or flight supports them.

## Synthetic environmental collection

The [environment sampling prerequisite](environment.md) runs a two-height mission through this
owned runtime, with capture-time estimated geotags and guarded collection-policy revisions. Site
closure requests native abort; it does not replace the native fence or establish physical wildlife
exclusion distances. The native mission's terminal state remains visible alongside fault qualification.
