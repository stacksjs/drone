# Owned asset inspection

Issue #20 implements a bounded bridge-face workflow on the owned raw sensor, estimator, mission,
authority, quad controller and independent modeled board loop. It plans an asset-relative route,
records visible and synthetic thermal pixels, binds explicit operator reviews to source evidence,
and compares repeat-visit capture geometry. Physical outputs remain inhibited.

```sh
./buddy inspection:plan examples/inspection.json
./buddy inspection:simulate --visit before --output /tmp/new-inspection-before
./buddy inspection:simulate --scenario wind --visit after --output /tmp/new-inspection-after
./buddy inspection:compare /tmp/new-inspection-before/recording.json /tmp/new-inspection-after/recording.json
./buddy inspection:review /tmp/new-inspection-before/recording.json --id review-one --capture capture-0001 --reviewer operator-one --reviewed-at 2026-10-18T12:00:00.000Z --decision needs-follow-up --modality visible --x 48 --y 36 --note 'Operator observation on synthetic example' --output /tmp/new-inspection-reviewed
```

Open `/inspection` to run scenarios, select actual recorded images, inspect camera/quality metadata,
record an explicit local review and compare a second visit with wind. Workspace reviews stay in the
current analysis session and remain attached to their original visit. Native review export persists
them in a new private dataset. It preserves the original source and optionally accepts `--reviews`
to validate and retain an existing `reviews.json` array. Commands also run in the standalone binary
outside the checkout.

## Asset, plan and clearances

The selected asset is one finite, vertical, south-facing bridge face. Face coordinates U=east,
V=up and normal=south are declared as `EAST_UP_SOUTH`. Positions and vehicle quaternions use a
fixed WGS84-origin LOCAL_NED frame with down positive. A revision identifies the registered asset
geometry. Registration is synthetic or operator-declared; there is no authenticated physical scan.

The default face is 1.6 m wide by 1.2 m high, centered at N=3, E=0, D=-1.8 m. Three stations at
U=-0.5, 0, +0.5 m keep the vehicle center 2 m south of their target points. The forward camera
lever is 0.04 m toward the asset, so its nominal optical stand-off is 1.96 m. Its synthetic
pinhole calibration has independent held-out optical/body correspondences and 96 by 72 output.

`createInspectionPlan` validates reference, camera, station, resource and power assumptions, then
compiles takeoff, station waypoint/loiter pairs, return and land into the existing mission graph.
At most three stations fit its retained graph/endurance limits. Every straight segment, including
launch, return and landing, is checked against the finite face and outward half-space. Clearance
inflation includes minimum separation, body radius, declared position/motion envelopes, reaction
distance and braking distance. These declared assumptions do not establish an aircraft's measured
stopping performance. `inspection:plan` and `inspection:simulate` also refuse a route when a leg takes
as long as its fixed time limit at the declared speed. The physics fixture requires origin 0,0,100; other explicitly valid plan
origins remain planning/replay inputs until a matching world is supplied.

Runtime range packets contain three modeled face corners in BODY_FRD. Only the qualified estimated
capture pose transforms them into a measured face center/normal, checking width, height, orientation,
freshness, registration displacement, uncertainty and stopping margin. Plant truth produces raw
synthetic range and image observations. It never supplies capture metadata or mission position.
`minimumObservedSeparationM` is a separate simulation truth diagnostic: normal body-to-face distance
after body radius. It is not the policy range or a physical clearance measurement.

## Power-line span planning

`planPowerLineInspection(config)` in `inspection/power-line.ts` plans a stand-off pass along one
overhead line span and checks its clearances. A short span can then be [flown and
photographed](#flying-the-pass) in simulation. The [station hold check](#station-hold-beside-the-line)
flies the controller at one station of any planned span.

- **Span:** two towers in LOCAL_NED, modelled as vertical cylinders, and up to eight conductors. Each
  conductor has a lateral offset, an attachment height, a diameter and a weight per metre, and all
  share one horizontal tension.
- **Conductors:** each hangs as a catenary through its two attachments, so spans between towers on
  uneven ground are handled.
- **Wind:** a steady perpendicular wind swings each conductor rigidly about its chord. The swing
  angle has a tangent of `0.5 rho V^2 Cd D` over the weight per metre, and the conductor may sit
  anywhere within that angle either way, since gusts reverse.
- **Route:** stations at declared fractions along the span sit at the stand-off beside the outermost
  conductor on the chosen side, following its sag. The route climbs from launch, flies the stations
  in order and returns.
- **Clearance:** every straight leg, including launch and return, is checked against every
  conductor's swing envelope and both towers. The conductor clearance needed is the operator's
  declared minimum approach distance plus body radius, position bound, reaction distance and
  braking distance. The towers use a separate declared separation.
- **Image detail:** the ground sampling distance (GSD) at each station is the range to the nearest
  conductor divided by the focal length in pixels.

`powerLineStandOffWindow(config)` searches for the least stand-off that keeps every clearance and
the most that still meets the GSD limit. For the illustrative 250 m span in
`tests/fixtures/inspection/power-line.ts` (4.7 m sag, a 7.5 m clearance, 4000 px and a 3 mm GSD limit):

| Wind | Swing | Stand-off window |
| --- | --- | --- |
| Still | 0 deg | 7.50 to 12.00 m |
| 10 m/s | 6.5 deg | 8.04 to 12.00 m |
| 20 m/s | 24.6 deg | 9.44 to 12.00 m |

A 2 mm GSD limit would allow only 8 m, so at 20 m/s no stand-off satisfies both and the planner says
so. A test checks the reported clearance against a brute-force search over the swung conductor to
within 3 cm.

The model leaves out several things:

- **Line state:** thermal elongation, ice, creep and insulator swing.
- **Wind:** dynamic galloping, and any wind not perpendicular to the span.
- **Structure:** cross-arms, insulators and guy wires.
- **Rules and procedures:** the minimum approach distance is operator-declared for the voltage; no
  regulatory table is applied, and nothing here authorises live-line work.
- **Inputs:** every number is declared, not surveyed.

### Station hold beside the line

The clearance budget takes a declared position bound for tracking error. The station hold check,
`checkPowerLineStationHold(plan)` in `inspection/power-line-hold.ts`, tests that bound. It flies the
nominal owned multirotor at hover with the plan's design wind blowing straight toward the conductors,
the worst direction, with gusts of 30% of the wind speed. It reports the largest excursion toward the
line while the wind builds and once it has settled. Any excess over the bound is taken off the
conductor clearance the plan had to spare.

For the fixture span, with its 1 m position bound:

| Design wind | Excursion building | Settled | Clearance spare after excess | Result |
| --- | --- | --- | --- | --- |
| 5 m/s | 0.70 m | 0.15 m | 1.37 m | holds |
| 8 m/s | 1.12 m | 0.55 m | 1.03 m | position bound exceeded |
| 10 m/s | 1.73 m | 1.04 m | 0.24 m | position bound exceeded |
| 12 m/s | 4.82 m | 27.8 m | none | cannot hold the wind |

The fixture's own 10 m/s plan is geometrically clear and still breaks its declared bound, so its
bound should be about 1.8 m or its design wind lower. Turning the span through 90 degrees changes the
excursions by under 5 cm, since the quadcopter is symmetric.

With a GNSS outage the controller coasts on its prediction for up to 1 s, then inhibits its outputs
(`stale-control-observation`): a 3 s outage at a 5 m/s station inhibits 0.9 s in. There is no
GNSS-denied hold to plan with, so the check reports `gnss-outage-inhibits` rather than an
excursion.

The airframe is the nominal owned model, not a measured inspection vehicle, and the wind is a declared
profile. Neither result is flight evidence.

### Flying the pass

`inspection:line` flies a planned pass through the owned sensor, estimator, mission, authority and
quadcopter loop, and photographs the outermost conductor from every station:

```sh
./buddy inspection:line --config examples/inspection-power-line.json --output /tmp/new-line-before
./buddy inspection:line --scenario wind-toward-line --visit line-visit-2 --output /tmp/new-line-after
./buddy inspection:line-compare /tmp/new-line-before/recording.json /tmp/new-line-after/recording.json
./buddy inspection:line-review /tmp/new-line-before/recording.json --id review-1 --capture capture-2 --conductor phase-3 --reviewer operator-one --reviewed-at 2026-12-23T12:00:00.000Z --decision needs-follow-up --modality thermal --x 115 --y 95 --note 'Warm length on the near conductor in a synthetic image' --output /tmp/new-line-reviewed
```

The example is a 50 m span with three conductors about 10 m up, a 3 m declared approach distance and
a 3 m/s design wind. The authority fence is drawn around the planned route. The mission must fit the
runtime's 180 s limit, which rules out the 250 m planning fixture above. Launch must be the local
origin, there can be at most eight stations, and a plan that is not clear is refused.

The same wind pushes the aircraft and swings the conductors. Gusts peak at the design wind. Clearance
is measured from the modeled aircraft's surface to the swung conductors, separately from everything
the flight itself acts on:

| Scenario | Result | Least conductor distance | Largest route error |
| --- | --- | --- | --- |
| `nominal` | three photos, lands | 7.06 m | 0.16 m |
| `wind-toward-line` | three photos, lands | 6.66 m | 0.83 m |
| `wind-from-line` | three photos, lands | 7.04 m | 0.86 m |
| `navigation-degraded` | three photos, lands | 7.03 m | 0.17 m |
| `pause-resume` | three photos, lands | 7.06 m | 0.16 m |
| `camera-loss` | one photo, diverts and lands | 7.06 m | 0.26 m |
| `position-loss`, `rc-override` | two photos, motors stop | 7.06 m | falls to the ground |

- **Position bound:** with a 6 m/s design wind the example is still clear on paper and still lands,
  but strays 1.5 to 1.7 m from its route. That is more than its 1 m bound, so `positionBoundKept` is
  false and the command fails.
- **Missing photos:** a photo that is not confirmed within a second sends the flight to a landing at
  launch. Nothing retries it, and the skipped stations stay listed in `missingStations`.
- **Lost position or authority:** the modeled board stops its motors, as in every owned simulation,
  and the aircraft falls. The recording follows it down. This is not a controlled emergency landing.
- **Navigation errors:** the degraded case adds 5 cm position and 2 cm/s velocity noise with inertial
  biases. It is a usable receiver with errors, not loss of position.

The camera is held level by a modeled mount and has 256 by 192 pixels. Each photo keeps the estimated
position, heading and pitch, visible pixels and a separate synthetic temperature field. Quality covers
image detail, motion blur, distance from the station and how much of the width the conductor fills. The
warm joint is declared image content, not a detection.

A pixel can belong to more than one conductor. In level flight the far outer conductor hides exactly
behind the near one, so `locatePowerLinePixel` returns every conductor within the position bound and
the reviewer names the one they mean. Reviews are tied to a SHA-256 of the image and its metadata.
Reading a recording recomputes its plan, mission and photo quality and refuses a mismatch. The flight
path and clearances are range checked only, and the hashes are unsigned.

Comparing visits needs the same line, stations and camera; the declared wind may differ. Each station
pair must be within 0.7 m, 0.1 rad and a 1.15 image detail ratio. These are fixture tolerances, not an
inspection standard, and the comparison never judges whether a conductor changed.

The conductors swing as a quasi-static response to the wind at each instant, without inertia or
galloping. The sky is plain, so nothing here tests seeing a conductor against a cluttered background.

## Captures and image quality

A settled station loiter can issue one shutter command. Its session, sequence, estimator reference
and issued/captured epochs must match an ACK within 80 ms. There is one pending command and no retry
after an uncertain result. Mapping and inspection use the same owned modeled shutter protocol with
different renderers. Confirmed images retain their exact capture-time position, gyro-predicted
attitude, source epochs, calibration, uncertainty, asset observation and motion quality inputs.

Visible pixels come from calibrated rays intersecting the finite modeled face. A separate ideal
temperature field produces numeric uint16 centikelvin values; zero is background/nodata. These are
neither RGB intensities nor calibrated measurements from a thermal instrument. Emissivity,
reflected background, atmosphere, NUC and NETD are unmodeled. The preview uses one fixed 20..40 C
colour scale across visits. Physical radiometry needs its own qualified instrument and correction
inputs, as described in [FLIR's radiometry guidance](https://oem.flir.com/learn/thermal-integration-made-easy/radiometry-with-lepton/).

Capture qualification recomputes calibrated pixel-to-face GSD, exposure-time translation/rotation
blur, asset pixel fraction, station offset, incidence and pose uncertainty. A confirmed image may
still be unqualified; flight completion alone does not establish inspection coverage or defect
visibility. The default nominal run collects three qualified images and lands in about 30 virtual
seconds. The face texture and heated patch are analytic landmarks, not automatic defect detections.

## Recording and explicit operator review

The browser-safe recording module strictly bounds and detaches input, recomputes the plan, replays
the compact mission decisions and joins captures to running station loiters with identical position
epochs. It checks shutter scope, pose timing, array dimensions, thermal values and recomputable
quality. Limits include 64 captures, 65,536 pixels per image, 64 MiB raw imagery, 8 MiB recording JSON
and 16 MiB manifest JSON. Typed pixels serialize to numeric arrays and reload with strict range
checks. Malformed JSON errors omit private source snippets.

The compact trace does not contain every raw sensor or attitude observation. Its validation proves
decision and declared pose-epoch consistency, not full sensor replay or producer authenticity.
Consistently edited unsigned records are not authenticated evidence.

`createInspectionReview` requires an explicit lowercase reviewer identity, canonical UTC timestamp,
decision, note, modality and integer output pixel. Pixel labels refer to the pixel center
`[x+0.5, y+0.5]`, matching raster rendering. Background pixels and rays outside the measured face
are rejected. The review retains face U/V coordinates and a SHA256 binding of the complete capture
metadata, configuration, RGBA and little-endian thermal bytes. Source changes invalidate that
binding. Reviewer identity is operator-declared and `physicalDefectVerified` stays false. The
framework does not fabricate human reviews or diagnose defects.

## Repeat visits and failures

`compareInspectionVisits` requires distinct visit identities, identical asset revision/geometry,
origin, station coordinates, calibration/exposure and compatible quality semantics. It pairs station
captures, retains missing/unqualified stations, and reports camera displacement, view angle,
conservative uncertainty additions and GSD ratio. The comparison limits are 0.5 m offset upper,
0.35 rad view-angle upper and 1.25 GSD ratio. These are explicit fixture comparability tolerances,
not a registration or inspection standard. Pixel differences are not interpreted as deterioration;
`defectChangeDetermined` is always false.

The authored GNSS dropout and structure movement are transient; healthy data returning does not
revive collection. GNSS loss and RC override block, while movement, camera loss, wrong ACK and
operator abort terminate collection. Wind enters actual rigid-body dynamics and changes the route
and images. Pause/resume uses explicit operator actions. Every terminal fixture revokes modeled
outputs. Abort at height is not a controlled emergency landing. A run ending before an authored
fault cannot count as a successful CLI fault demonstration.

## Private export and remaining acceptance

`writeInspectionDataset` exports lossless visible PNGs, raw little-endian uint16 thermal fields and
their metadata, `recording.json`, `reviews.json`, `quality.json`, and per-file hashes in
`manifest.json`. The shared artifact writer snapshots bytes, uses new private directories/exclusive
files and syncs content/directory entries before publishing the completion manifest. Partial outputs
without that marker are incomplete. Local hard-link/directory-fsync support and operator-controlled
parents are required; storage hardware power-loss behavior is untested.

The power-line pass has its own [commands and dataset](#flying-the-pass).

Issue [#20](https://github.com/stacksjs/drone/issues/20) remains open for registered real asset models,
measured range/pose/visible/thermal calibration, qualified camera/payload hardware, environmental
and dynamic-structure campaigns, human-reviewed real defect evidence, richer assets/occlusions,
HIL and vehicle acceptance. This workflow is owned physics simulation, not an external firmware
SITL run or a completed physical infrastructure inspection. See [ADR 20](adr/0020-asset-inspection.md).
