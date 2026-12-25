# Aerial survey collection

Issue #18 builds survey planning and image collection on the owned mission runtime. It does not
require ArduPilot or PX4. Open `/mapping` for planned lanes, estimated flight tracks, acknowledged
exposure footprints, playback and the final collection report.

```sh
./buddy mapping:plan
./buddy mapping:plan --config examples/survey.json
./buddy mapping:simulate --scenario nominal --output /tmp/new-survey-dataset
./buddy mapping:simulate --scenario crosshatch
./buddy mapping:simulate --scenario terrain
./buddy mapping:simulate --scenario camera-loss
```

The standalone CLI exposes the same commands outside the checkout. `--seconds` bounds virtual time
and fails if the expected terminal outcome was not reached. The default mission completes in about
55 virtual seconds; crosshatch takes about 95. These are simulator results, not measured endurance.

## Contents

- [Plan from a field boundary](#plan-from-a-field-boundary)
- [Budget several flights for one field](#budget-several-flights-for-one-field)
- [Replay the uploaded PX4 survey](#replay-the-uploaded-px4-survey)
- [Verify a farm survey transfer in PX4 SITL](#verify-a-farm-survey-transfer-in-px4-sitl)
- [Verify a farm survey transfer in ArduCopter SITL](#verify-a-farm-survey-transfer-in-arducopter-sitl)
- [Replay a synthetic camera on a recorded simulator lane](#replay-a-synthetic-camera-on-a-recorded-simulator-lane)
- [Replay all 24 simulated lanes](#replay-all-24-simulated-lanes)
- [Prepare a Pi camera series for registration](#prepare-a-pi-camera-series-for-registration)
- [Register photographs of a flat field](#register-photographs-of-a-flat-field)
- [Plan and geometric contract](#plan-and-geometric-contract)
- [Runtime and exposure provenance](#runtime-and-exposure-provenance)
- [Dataset and quality report](#dataset-and-quality-report)
- [Check an elevation map against held-out points](#check-an-elevation-map-against-held-out-points)
- [Check a survey against real terrain](#check-a-survey-against-real-terrain)
- [Locate low spots for a field walk](#locate-low-spots-for-a-field-walk)
- [Check external reconstruction with COLMAP](#check-external-reconstruction-with-colmap)
- [Check one photo alignment with reserved targets](#check-one-photo-alignment-with-reserved-targets)
- [Check real photos against five surveyed targets](#check-real-photos-against-five-surveyed-targets)
- [Remaining acceptance](#remaining-acceptance)

### Single-flight energy and reserve

Single-flight plans report `routeModel: "vertical"`. Follow the compiled
mission from local ground to the first lane's down coordinate above home,
then from that point through the lanes and back to the same rally point
before descending. On sloping terrain the rally height follows the first
lane. The estimate includes 16 seconds of fixed allowance and the larger
of four seconds or the minimum trigger interval per lane. The mission
compiler separately checks worst-case task deadlines and reserve.

For the default five lanes this gives 14.329 m, 71.82 seconds and 4.788 Wh
at 240 W. A nominal 6.7 Wh pack with a 30% reserve leaves 4.69 Wh and
fails the single-flight check. Use `--sorties` to assess complete lanes
across multiple packs. A campaign models each takeoff above its local home
at the requested height above terrain. Review its simulator blockers separately.

Older untagged recordings used diagonal connectors from ground and back.
Replay checks their original plan and arithmetic against the recorded
trace. Replan from the configuration before comparing a historical run
with a new pack.

### Collect a field across two batteries

The [two-pack example](../examples/survey-two-packs.json) changes only the
available energy of the five-lane fixture. Use new output directories.
In the installed Linux companion substitute `./drone` for `./buddy`.

```sh
./buddy mapping:plan --sorties --config examples/survey-two-packs.json
./buddy mapping:simulate --sorties --config examples/survey-two-packs.json --output two-packs
./buddy mapping:simulate --sortie 2 --config examples/survey-two-packs.json --scenario camera-loss --output failed-second
```

The nominal sequence runs lanes 1 to 3 and then lanes 4 to 5. The owned
simulator starts with fresh power, a new shutter session and a separate
clock each time. It lands before restarting. The default fixture collects
19 and 13 images. All 4096 sampled centres have at least two estimated
views across the flights. This cannot establish continuous coverage, real
geolocation accuracy or successful reconstruction.

Open `manifest.json` for the combined report. `flightsCompleted` means
every motion plan completed and ended with neutral modeled motors.
Check captures, lane gaps and sampled coverage separately. The numbered
records under `flights/` retain the plans, traces and exposure metadata.
Each quality report considers one flight against the full field. The
shared `images/` and `geo.txt` use distinct names per sortie. Monotonic
timestamps are local to each flight. Content hashes are unsigned.

The sequence accepts only the nominal scenario and recomputes the raw
campaign from the supplied configuration. Each flight must pass all
simulator checks before the sequence starts. A terrain offset at home
conflicts with the simulated ground at local down zero. The rally point
over home uses the requested AGL, including on a slope. Disk series and
recorded timing partitions are separate planning studies. The sequence
stops on a failed flight or non-neutral board and returns failure with
the attempted flights. The time limit applies per flight. Aggregate limits
are 512 captures, 64 MiB each for raw and encoded images and 16 MiB of
flight records and quality JSON. A resource rejection publishes no dataset.
Even without `--output`, campaign rehearsal encodes each flight and checks
the same byte limits. `flightMetadataBytes` counts the numbered manifests
and quality reports. `photoPngBytes` counts the encoded camera images.
The heading comparison alone cannot predict those exact sizes.

Use `--sortie N` to inspect a single numbered flight or inject a camera
failure. The failed second flight above retains three confirmed photos
from lane 4. It cannot substitute for a complete second flight.

### Inspect the photos behind the map

Open `two-packs/map.svg` in a browser with the `images/` directory beside
it. Select a mapped cell to open the photo that supplied its color. Use
Back to return. Tab visits one link per contributing photo. The blue and
red targets in this example are synthetic landmarks. Orange marks missing
views. Yellow marks single views. Select a yellow cell to inspect the only
source photo. Gray covers points outside the field and in holes.
The planner, footprint report and image map share one north-up grid.
A centre on the outer boundary counts toward the field. A centre on
the rim of a hole stays excluded, even when the ring order is reversed.
The perimeter review still checks both rings independently. Excluding a
map cell does not prevent a source photo from showing that location.

The command samples the same 64 × 64 grid twice. The coverage report
counts four-corner footprints. The map separately projects each included
ground point on the declared terrain plane into each calibrated camera
using the estimated exposure midpoint pose. These counts can differ near
distorted image edges or outside calibrated depth. The closest optical
center supplies the pixel. Equal distances keep the earlier capture in
flight order. The map uses the containing pixel with no color blending,
gap filling or rolling shutter correction. Two views can come from one
flight. Adjacent cells can sample the same source pixel.

- `map.png` stores the selected RGBA colors. Gaps and exclusions are transparent.
- `map.pgw` places the pixel centers in local east and north metres. The
  upper left center comes last in the six-line world file. Use this with the
  declared local origin. The coordinates are not longitude and latitude.
- `map.csv` gives the status, projection count and local coordinates for
  every cell, including gaps. Map and source pixel addresses start at zero
  at the upper left. Flight numbers start at one.
- `map-gaps.geojson` contains one WGS84 point per included sample centre
  with zero or one projected view. Match `row` and `column` to `map.csv`.
  Only single views have a source flight and photo. An empty collection
  means every included centre has multiple views. These synthetic points
  use the same origin tangent plane as the planner. They are distinct
  from its predicted edge and grid gaps. Never navigate to these points.
- `map-edges.geojson` contains every sampled perimeter point. Ring 0 is the
  exterior. Rings 1 onward follow the holes in input order. Each zero-based
  segment has steps 0 to 31, starting at its first vertex and ending one
  step before the next. Each point records projected views and the nearest
  source photo and pixel, or nulls when unseen. Orange and yellow dots in
  `map.svg` mark missing and single-view edge points. The dots leave grid
  photo links accessible. Use the GeoJSON for the edge photo references.
- `manifest.json` contains map counts and file hashes. Each flight's
  `mapAfterFlight` includes projections from all flights so far, including
  partial captures if collection stopped. Sample spacing is a
  display choice. It does not establish ground resolution or positional accuracy.

A failed sequence can still have a useful map. Read `flightsCompleted`
and each flight status before comparing coverage. A running or paused
mission cut short by `--seconds` reports `simulation-time-limit` unless
a camera or other collection issue already explains the stop. Neutral
outputs at the end of simulation do not establish a landing.
To check links in both
the complete and interrupted examples offline on desktop and mobile, run
`bun scripts/qualify-campaign-map.ts` in the checkout.

### Inspect a narrow strip between grid columns

The [synthetic 36.105 m² plot](../examples/survey-strip.json) extends
3.5 m north of a 6 m square along a strip only 30 mm wide. No grid centre
lands in the strip. Compare the original sweep with the best ranked
direction while keeping the same camera, polygon, power and origin.

```sh
trial=$(mktemp -d)
./buddy mapping:plan --sorties --compare-headings --config examples/survey-strip.json
./buddy mapping:simulate --sorties --seconds 120 --config examples/survey-strip.json --output "$trial/north"
jq '.headingDeg = 90' examples/survey-strip.json > "$trial/east.json"
./buddy mapping:simulate --sorties --seconds 120 --config "$trial/east.json" --output "$trial/east"
```

| Heading | Captures | Grid centres with multiple views | Edge missing | Edge single | Edge multiple |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 0° | 154 | 2,560 | 67 | 2 | 187 |
| 90° | 160 | 2,560 | 0 | 0 | 256 |

Each run finished three simulated flights. Both grid gap files were empty.
At 0° the planner predicted 69 unseen edge points. Two actually projected
to pixel (47, 70) of the same simulated image, `sortie-2-photo-0001.png`.
The whole tip, segment 3, was unseen. Check `map.edge` after each flight
under `flights[].mapAfterFlight.edge` and in the combined map. Edge counts
are separate from area. A clear result still leaves untested space between
points and cannot establish independent pixel support or field accuracy.

At 45° the planned direction met the geometric and mission checks. On
macOS, flight 3 brought the recorded metadata to 17,237,847 bytes, above
16,777,216. The rehearsal and export both reject it. Only the two
successful exports above should be used for this comparison.

## Plan from a field boundary

On **Mapping**, under **Plan a field survey**, select the
[synthetic field](../examples/field.geojson) and
[survey configuration](../examples/field-survey.json) together. The page works
offline once loaded. The gold lines are planned imaging passes. This example
leaves a hole in the middle, giving eight separate passes and 74 planned
photos over 369.3 m². Choose **Download lane map** to inspect the passes in
an offline GIS alongside the original polygon. **Clear field** removes the
preview. The separate synthetic recording below it never flies the import.

To take the planner alone to a disconnected laptop, run
`bun scripts/export-farm-demo.ts Field-planner.html --mapping` from the
checkout. Open the new HTML file directly in Chrome. Keep the two inputs
alongside it. The HTML contains the application, with no field data embedded.

On the Pi use the installed `./drone` in place of `./buddy`.

```sh
./buddy mapping:plan --field examples/field.geojson --config examples/field-survey.json --sorties
```

For a private field, export a single [GeoJSON Polygon](https://www.rfc-editor.org/rfc/rfc7946#section-3.1.6)
in WGS84 longitude, latitude order. A Feature or a single-feature FeatureCollection
also works. Keep the file under 256 KiB. Use two numbers per position, explicitly
close every ring and omit legacy CRS declarations. Export one parcel at a time.
Properties do not supply planning settings. The first ring is the boundary.
Up to eight interior rings exclude imaging lanes. Each ring can have 3 to 64
vertices apart from closure, with 128 total. The existing topology checks apply.

Set the configuration's fixed origin explicitly, including WGS84 ellipsoidal
height in metres. Omit both `boundary` and `holes` when using `--field`.
The importer projects the vertices at the origin height into LOCAL_NED and
keeps north and east. Each must be within 500 m of the origin along each
axis. Use a local field away from poles and the date line. Set terrain,
camera, overlap, speed, power and reserve separately. The example values
are synthetic. Do not combine an imported field with retained SITL timing.

The command records the exact boundary file digest in `field.sha256` and
the two-dimensional lane FeatureCollection in `field.lanes`. Each line
has two endpoints in traversal order rounded to nine decimal places.
Precision of the file does not establish geographic accuracy. Verify the
outline, local origin, exclusions and scale independently. Keep coordinates
private. The export omits transit, takeoff, return and altitude. Footprints
and transit can cross exclusions. It provides no obstacle or flight clearance.

### Compare survey directions and costs

On **Mapping**, load the [strip outline](../examples/field-strip.geojson)
and [settings](../examples/field-survey.json). Pink dots mark sampled
locations with no modelled view. Blue dots mark a single view.
Choose **Compare 24 directions**.
The original plan stays on screen until you select a direction or press
**Preview best**. The 0° example misses 70 of 1,430 grid points and
85 of 256 edge points. At 15° every point has a view, but 36 grid
points and 61 edge points have only one.
The 90° preview takes longer and covers every sampled point at least twice.
Check the map before saving. **Download lane map** exports the current
preview. **Save settings** writes its configuration, including the local
origin and selected heading. Keep the original polygon separately and
reopen it with the saved settings to repeat the plan.

```sh
./buddy mapping:plan --sorties --compare-headings --field examples/field-strip.geojson --config examples/field-survey.json
```

The comparison checks the requested direction and 23 more in clockwise
15° increments, including reverse starts. A lane count, image budget,
empty sweep or whole-lane energy failure applies to that direction alone.
Shared input errors such as invalid calibration, an incompatible camera
cycle or a mismatched pack still stop the comparison.
Directions are relative to north. Negative values turn west. A crosshatch
keeps both sweeps. Every direction repeats lane clipping, station placement,
whole-lane battery partitioning and the same 64 × 64 coverage check.
The planner also samples 32 equally spaced points per segment of the
outer boundary and each hole. Each segment contributes its start and
midpoint. The next segment contributes the end. This adds at most 4,096
points. The screen rounds the largest spacing up to the next centimetre.
Edge points carry no area weight. Try the [narrow field](../examples/field-narrow.geojson)
with the same settings. Its 5 cm wide extension falls between every grid
column. At 0° all 1,344 grid points have two views or more, yet 85 edge
points have none. Select 90° to see both checks pass in the model.

Only directions with at least one in-field grid point and two or more
modelled views at every grid and edge sample enter the ranking.
This rule screens sampled gaps.
It cannot certify actual overlap, resolve features between samples or
establish flight feasibility. Review the field edges and camera assumptions.

**Download coverage gaps** appears when the selected direction has missed
or single-view samples. In Buddy, use `--field` and `--sorties` and extract
`field.gaps` from the JSON. Each nonempty group is a WGS84 GeoJSON
`MultiPoint` with `sample` (grid or edge), `views` (0 or 1), `count`
and `headingDeg`. The download describes the current plan, including
when the comparison recommends another direction. Keep these coordinates
private. They identify places to review before collection, not flight paths.

By default fewer flights win, followed by lower total energy rounded to
0.001 Wh. With a budget, only schedules inside the declared window qualify,
and lower total pack and crew cost takes priority. Exact ties retain the
first direction tested. The search compares a finite set and uses the
existing lane partition for each direction. It does not optimise over all
possible routes, purchase schedules or charging arrangements.

For a priced example, set `power.availableWh` to 74 in a private copy of
the settings. Select the [survey-packs.json](../examples/survey-packs.json)
file along with the other two inputs, retaining that filename, or pass
`--packs examples/survey-packs.json` to Buddy. In this example the original
direction would cost $90.59 across ten visits but misses the strip. The
90° direction costs $105.00 including one pack and crew time. These are
synthetic estimates and exclude the aircraft, travel, charging equipment,
wear and electricity.

Open **Lanes by flight** below the total energy in the field planner.
Read each flight's first and last lane, photo count and estimated energy
left above the configured reserve. A positive margin below 0.01 Wh has
its own label. Zero means the model uses every Wh available before the
reserve. Each flight assumes a fresh pack. A margin does not establish
loaded endurance, actual battery condition or flight clearance.

The field planner and `mapping:plan --sorties` use the same fixed arithmetic
for GeoJSON import and for turning each campaign heading into north and
east components. Both the field vertices and the origin's local tangent
axes use this calculation. Supplying a boundary already in local metres
skips the GeoJSON conversion. The calculation
reduces angles to within 45 degrees of a cardinal axis before evaluating
sine and cosine. This avoids platform-specific trigonometry moving a whole
lane across a pack boundary. Strict energy comparisons use the original
numbers before display rounding. A regression with the synthetic field plot
at 120 degrees, the 768 MiB series and 30% reserve places the first split
after lane 9 for 58.444738270638304 Wh and after lane 12 for
58.44473827063832 Wh. These artificially close values test a numerical
boundary. They do not describe battery measurement precision.

The browser and native installer checks also import a synthetic rectangle
at 52 degrees north, 5 degrees east. With the example camera at 165 degrees,
the same series and 30% reserve, 69.4209603904005 Wh needs five flights and
69.4209603904007 Wh needs four. The second flight ends at lane 12 and lane
15 respectively. This checks that the projection preserves a strict pack
cutoff away from the equator. It does not establish field accuracy.

Single-mission v1 plans and retained SITL pass replays keep their original
projection because the recordings bind exact endpoints. Replan existing
geometric campaigns from the original inputs before comparing results
across software versions. Do not substitute a replan for a recorded pass.

When the original campaign fits, the command keeps it and its lane export. Read
`headings.options`, `headings.rejected` and `headings.best` to compare.
Set `headingDeg` in a copy of the input to replan a different direction.
Exit 2 retains the report if no candidate qualifies or the original pack
schedule misses the time window. Recorded SITL timing and bench
receipts describe specific passes. Compare directions before testing a
chosen configuration against those measurements.

### When the first direction fails

Load [the plot](../examples/field-plot.geojson), [camera settings](../examples/field-camera.json)
and [limited survey-series.json](../examples/limited/survey-series.json)
together, then choose **Compare 24 directions**. The equivalent Buddy command is

```sh
./buddy mapping:plan --sorties --compare-headings --field examples/field-plot.geojson --config examples/field-camera.json --series examples/limited/survey-series.json
```

The synthetic 41 MiB series allows just ten photos per flight. The first
northbound lane needs 23. Six directions fit and 18 are rejected. Buddy
returns exit 2, the requested angle, the reason, the field digest and the
comparison. It exports no lanes or flights for the rejected direction.
With `--packs`, `packBudget` keeps your declared costs and lists what could
not be priced.
Without `--compare-headings` this request still stops with exit 1.

Choose **Preview best** to inspect 90° and save its settings. No replacement
map is selected automatically. Keep the original field and series files
with those settings. This example needs 19 flights for 190 images on just
0.1 ha. It illustrates a binding limit and would be an impractical service
offer. Each option lists its `simulatorBlockers`. Ranking checks coverage
and any supplied budget and does not authorize simulation or flight.
If all directions fail, review the reasons under **Unavailable directions**.

Add [the 90-minute visit budget](../examples/visit/survey-packs.json) to
the same three files. Six directions still produce plans, but none fit
the window. Preview 90° manually to see the 4,885 second overrun. Now
replace only the 41 MiB series file with [the 768 MiB version](../examples/survey-series.json).
At 15° the predicted visit has 29 seconds spare. Include only one
series file at a time. Each limit is a storage allowance per flight.
Actual camera timing, disk performance and loaded endurance remain unverified.

### Compare directions with a disk budget

On Mapping, select all four files below together. Keep the two survey
filenames unchanged. Compare directions and choose **Preview best**.

```sh
./buddy mapping:plan --sorties --compare-headings --field examples/field-plot.geojson --config examples/field-camera.json --series examples/survey-series.json --packs examples/survey-packs.json
```

Each direction uses the same 768 MiB per flight and 3,000 ms maximum
camera cycle. Check the recomputed storage under `headings.best.series`.
The synthetic 0.1 ha plot starts at 0° with 184 photos and 738 MiB.
At 15° it needs 178 photos and 714 MiB across two flights. The estimate
for packs and crew over ten visits drops from $209.00 to $207.59.
Without survey-series.json, the in-memory limit gives a different best
direction (90°, four flights, $367.00). Without survey-packs.json, the
comparison ranks by flights and energy.

Keep the budget files and polygon with saved settings for a repeat run.
Allow extra filesystem space. A plan cannot verify write speed, sustained
capture timing or usable battery energy. Measure these before field use.

### Rehearse a direction in the simulator

Open the offline planner with [the tiny synthetic plot](../examples/field-simulation.geojson)
and [its settings](../examples/field-simulation.json). Choose **Compare 24 directions**.
The one-flight 0° plan ranks first but exceeds the simulator duration limit.
Choose **Preview simulation candidate** to inspect the 165° split, then
**Save settings**. Keep the original field polygon alongside the download.
The exported lane map cannot replace the polygon.

```sh
./buddy mapping:plan --sorties --compare-headings --field examples/field-simulation.geojson --config examples/field-simulation.json
./buddy mapping:simulate --sorties --seconds 120 --field examples/field-simulation.geojson --config survey-settings.json --output rehearsal
```

The CLI reports `headings.best` and `headings.simulatorCandidate` separately.
The latter applies the same ranking to eligible directions with zero
simulator blockers on every flight. A null candidate leaves the original
selection intact. The simulator takes raw campaigns only. Its optional
`--field` requires boundary-free settings and `--sorties` or `--sortie N`.

Open `rehearsal/map.svg` with its images folder in place. Inspect
`manifest.json` for completed flights, actual simulated captures and
combined overlap. This example produced 147 captures against 148 planned
and multiple views at all 4,096 sampled cells. Individual flight reports
can show gaps because they evaluate one pass over part of the field.
This checks synthetic imagery only. No real-world accuracy or flight
readiness follows from a clear simulator check.

#### Keep the requested heading for rehearsal

On the same tiny plot, return to the original 0° preview and select
**Try shorter flights at 0° for simulation**. This clears the previous
ranking and recalculates the flights at that heading. **Save settings**
retains `"simulatorSplit": true`. Select the original files again to
restore the standard ranking. For a command-line comparison use a fresh
directory and the original polygon.

```sh
trial=$(mktemp -d)
jq '.simulatorSplit = true' examples/field-simulation.json > "$trial/settings.json"
./buddy mapping:plan --sorties --compare-headings --field examples/field-simulation.geojson --config "$trial/settings.json"
./buddy mapping:simulate --sorties --seconds 120 --field examples/field-simulation.geojson --config "$trial/settings.json" --output "$trial/map"
```

The standard 0° plan exceeds the mission deadline. The rehearsal keeps
the same six lanes and 138 planned pictures. Each flight has nine tasks
with deadlines totalling 87,468 ms and an estimated 6.50 Wh draw against
10.50 Wh available after reserve. Both simulated flights completed.

| Flights included | Captures | No views | One view | Multiple views |
| --- | ---: | ---: | ---: | ---: |
| Lanes 1 through 3 | 69 | 52 | 2 | 4,042 |
| Both flights, lanes 1 through 6 | 138 | 0 | 0 | 4,096 |

This option is for raw campaigns only. Omit it for a single mission,
recorded timing or disk series. Each proposed flight must pass the
existing simulator checks, including launch, connectors, return and
landing, before it can enter the minimum-flight comparison. A lane
that takes too long on its own cannot be shortened by changing packs.
The planner also checks the combined image budget of 512 images and
64 MiB of raw pixels across all flights. A direction exceeding either
limit cannot be a simulation candidate, even if every flight fits alone.
Actual captures, encoded size and metadata still have separate checks.

To see why a feasible rehearsal can still miss a visit, copy
[the one-pack budget](../examples/limited-visit/survey-packs.json) and
set `packWh` to 15 for this synthetic camera exercise. Keep the name
`survey-packs.json`. At 0° the original one-flight estimate takes 4,358 s.
The two-flight rehearsal takes 9,076 s with one pack or 4,576 s with two.
Only one is available in this example. The 5,400 s window therefore
excludes the rehearsal from pricing. The declared pack price and charging
times are illustrative.

### Rehearse a 640 by 480 survey

In the offline mapping page select [the small plot](../examples/field-simulation.geojson)
and [the VGA configuration](../examples/field-vga.json) together. The preview
estimates 36 photos on three lanes at 3 m above the synthetic 6 m by 2 m plot.
To run the controller and collect the images, use a fresh output directory.

```sh
./buddy mapping:simulate --sorties --seconds 120 \
  --field examples/field-simulation.geojson --config examples/field-vga.json \
  --output survey-vga
```

Check `flightsCompleted`, the landing reason and `boardNeutral` before
reviewing coverage. Open `survey-vga/map.svg` in a browser and select a
location to inspect its source photo. The reference run landed with 36
images and multiple views at all 4,096 interior and 128 perimeter samples.
Changing the altitude to 2.6 m and heading to 45 degrees produced 54 photos
but ended in a task timeout. Treat that run as incomplete.

To compare the same diagonal route with a separate landing allowance,
select [the diagonal configuration](../examples/field-diagonal.json)
and the same plot or run

```sh
./buddy mapping:simulate --sorties --seconds 120 \
  --field examples/field-simulation.geojson --config examples/field-diagonal.json \
  --output survey-diagonal
```

Both runs reached ground contact at 105.04 s. The original deadline
stopped the controller at 105.44 s after just 400 ms of contact.
The diagonal example sets `deadlineModel` to `ground-settle`. It
budgets the engine's 500 ms contact requirement separately from travel
and tracking on every landing. The controller confirmed landing at
105.52 s, counting the first contact observation as one 20 ms tick.
The run covered all ten lanes with 54 images and a neutral board.
At 240 W the added allowance costs about 0.033 Wh per flight. With
11.66 Wh available and 30% held in reserve the planner now requires
two flights. In the simulator both landed. Lanes 1 through 4 yielded
20 images and left boundary gaps. The last six lanes added 34 images.
The combined collection had multiple views at every sampled location.

The model applies to raw campaigns only. It accepts no custom duration.
Omitting it retains the original deadlines and energy calculation for
replay. Both models require the same ground contact and still enforce
the 20 s task and 120 s mission limits.

### Reproduce the same export on macOS and Linux

The two VGA examples select `simulationMath: "scaled-tilt-v1"` for raw
campaigns. Keep that field when creating the 11.66 Wh variant. Omission
selects the original arithmetic so earlier inputs retain their meaning.
Do not change a recorded configuration or round a saved pose to compare
two exports.

At 1,720 ms in the original diagonal simulation, the controller computed
the length of `[-0.001707035045797889, 0, 10.235942978494283]`. Bun
1.4.4 on macOS and Linux ARM64 gave different last bits with native
`Math.hypot`. This changed the requested collective thrust. The new
profile scales components by the largest absolute value, accumulates
their squares in order and restores the scale after the square root.
It computes the desired tilt by composing pitch and roll half-angle
quaternions directly. The geotag calculation uses a bounded arctangent
series only in the fixed equatorial simulation world.

Run `./buddy test tests/unit/survey-math.test.ts` for the numerical
checks. The [installer check](../scripts/check-survey-replay.ts)
compares all three manifest hashes with the same Bun 1.4.4 references
and checks the files they name. These checks cover the three example
exports. Derived Euler angles displayed during estimation may still
differ in their last bits. The controller and exported poses use
quaternions. Other processors, camera modes and fields need separate
verification.

Only the built-in synthetic midpoint renderer supports this larger frame.
It caches calibrated body rays and projects them again at each pose. The
36 raw frames use 44,236,800 bytes. The 64 MiB raw image budget allows 54
VGA frames across the collection, even with fresh packs. The ray table
uses another 7,372,800 bytes outside the image budget. Exposure integration
and injected cameras retain the 65,536 pixel limit. Disk series remain
planning only. The altitude and radius limits still block the larger
12 m survey. This exercise provides no evidence of physical camera timing,
map accuracy or flight readiness.

### Price the whole visit

Select the same polygon, camera and disk profile as above with
[the visit budget](../examples/visit/survey-packs.json). Keep its filename
and omit the original pack file. To reproduce it from the command line run

```sh
./buddy mapping:plan --sorties --compare-headings --field examples/field-plot.geojson --config examples/field-camera.json --series examples/survey-series.json --packs examples/visit/survey-packs.json
```

The original direction leaves 12 seconds. At 15° the survey takes 1,171 s
including one swap. Setup and packing bring time on site to 2,071 s.
Two 20 minute drives and 15 minutes of processing bring the visit to
5,371 s, just 29 s inside the 90 minute window. Over ten visits the model
counts two packs once ($110), crew ($447.59) and vehicle expenses ($120).
No pack is reused within a visit, so no charging supervisor is needed.
Set `visit.returnSeconds` to 1260 in a copy and repeat. No sampled direction
fits. The command returns 2 with a report and no best heading.

With `survey-packs-v2`, the window starts at departure. All visit fields
are required whole numbers, including explicit zeros. Enter each phase in
seconds, vehicle expense per round trip in cents excluding labour, and
the independent supervisor rate in cents per hour. The flight timeline
and `elapsedSeconds` still start after setup. Read `visit.totalSeconds`
for departure through processing and `visit.onSiteSeconds` for setup through
packing. One supervisor covers the union of intervals from each pack
landing through readiness when recharging for reuse. This includes
preparation and queue time. Labour rounds up separately for crew and
supervisor across all visits. A visit starts with fully charged packs.

### Price a simulated visit

Use `--packs` with `mapping:simulate --sorties` to check a whole visit
against the images actually produced by the owned simulator. The pack file
must use `survey-packs-v3` and match the survey energy. This example uses
a fictional 15 Wh pack and a 36.105 m² shape. These figures cannot be
extrapolated to a 10 ha farm or a loaded aircraft.

```sh
./buddy mapping:simulate --sorties --seconds 120 --config examples/survey-strip.json --packs examples/survey-strip-packs.json
./buddy mapping:simulate --sorties --seconds 120 --config examples/survey-strip-east.json --packs examples/survey-strip-packs.json
```

The first command exits 2. All three flights finished. All 2,560 included
grid centres had multiple views, but 67 edge samples were missed and two
had just one view. Both the planned and simulated edge checks failed.
The second command exits 0. At 90 degrees all 256 edge samples also had
multiple views. Read `visit.selected` for the modeled schedule and price.

| Ten visits with the east sweep | USD |
| --- | ---: |
| Three charged packs bought once | 165.00 |
| Crew for 4,886 seconds per visit at $30/hour | 407.17 |
| Ten round trips | 120.00 |
| Independent charging supervision during visits | 0.00 |
| Total | 692.17 |

For each flight, `visit.timing` compares the planned duration with the
last simulator observation in milliseconds from that flight's own zero.
The longer duration drives both the constant-power reserve check and
the pack schedule. Each flight rounds up to whole seconds for scheduling.
Crew time includes travel both ways, setup, swaps, packing and processing.
The model excludes aircraft, charger, electricity, wear and recovery
between visits. No recharge is needed on site in this example.

Review `visit.blockers` before comparing prices. Pricing requires a complete
neutral finish, multiple planned and simulated views across sampled interior
and edges, no missing planned images per flight, no empty lanes or observed
spacing violations, and at most one pixel of modeled translation during
exposure. The schedule must fit the visit window and departure inventory.
A completed but blocked visit exits 2 with a null selection. Interrupted
campaigns exit 1 and never price the completed portion. Invalid requests
also exit 1. Add `--output` with a fresh directory to retain the assessment
in the same manifest as the simulated photos and map. Omitting `--packs`
preserves the original collection and exit behavior.

A priced simulation cannot establish reconstruction accuracy, acceptance
by a grower, real camera throughput, loaded endurance or permission to fly.

### Compare simulated visits before choosing a sweep

To test the cost ranking against collected images, use the owned
simulator with `--compare-headings`, `--sorties` and a whole-visit
`--packs` file. Start with synthetic calibration. Use a fresh private
directory for each output. The settings contain the field geometry.

```sh
./buddy mapping:simulate --sorties --compare-headings --seconds 120 \
  --config examples/survey-strip.json --packs examples/survey-strip-packs.json \
  --output directions
```

Begin at the requested heading. Turn 15° for each of 24 independent
alternatives, including reverse starts. Read `directions/manifest.json`.
Each direction appears once across these four lists.

- `rejected` contains geometry or partition failures from the planner.
- `skipped` shows planning gaps, schedules that could not fit and simulator
  blockers. These options have no simulated photo evidence.
- `overBudget` lists collections that exceeded an image, encoded PNG or
  metadata bound. Image counts use frames. Both size limits use bytes.
  A codec or unexpected runtime error stops the comparison.
- `results` contains the remaining attempts. Check the stop reason,
  blockers, coverage and cost selection together. An interrupted attempt
  has no price. No photo or pack from another sweep fills a gap.

`plannedCandidate` is the heading preferred before simulation. `best`
ranks only complete eligible simulations by total modeled cents, then
fewer packs, shorter whole visit and finally test order. Exit 2 means
none qualified. The comparison retains requested settings and the input
pack budget even then. Exit 1 means the comparison failed. Without
`--output` only the report goes to standard output.

On the 36.105 m² example, eight directions were skipped and twelve
exceeded 16 MiB of flight metadata. In particular, 45° reached 17,237,847
bytes during flight 3. Four sweeps qualified on the tested Mac build.

| Heading | Photos | Visit seconds | Ten visits | With one full repeat |
| ---: | ---: | ---: | ---: | ---: |
| 75° | 155 | 4,896 | $693.00 | $745.80 |
| 90° | 160 | 4,886 | $692.17 | $744.89 |
| -90° | 160 | 4,886 | $692.17 | $744.89 |
| -75° | 155 | 4,895 | $692.92 | $745.71 |

`oneFullRemap` models a rejected trip followed by another full visit
using the same schedule. It counts the pack purchase once. Travel,
crew and independent charging supervision recur. Labour rounds up once
per category across all attempts. No rejection frequency is inferred.
This comparison stays null for a blocked sweep or at 1,000 visits, the
schedule limit. It does not add all the alternative simulations together.

If there is a winner, compare `requested.json` and `selected.json`.
Only the heading changes. The report digests cover the exported JSON
bytes. Keep the pack file and use the same duration and optional
`--readout-us` when explicitly replaying the selection. A null
`readoutUs` means omit the option. The exported config includes any field
imported with `--field`. Do not add that field a second time.

```sh
./buddy mapping:simulate --sorties --seconds 120 --config directions/selected.json \
  --packs directions/survey-packs.json --output selected-map
```

Review `selected-map/map.svg` and its linked frames. The comparison
selects a simulation for inspection. It cannot establish physical
accuracy, real endurance or field acceptance.

### Check the charged packs available at departure

Use [the one-pack visit](../examples/limited-visit/survey-packs.json) in
place of the visit budget above. In the field planner select it with the
same polygon, camera and disk profile. Compare all 24 directions.

```sh
./buddy mapping:plan --sorties --compare-headings --field examples/field-plot.geojson --config examples/field-camera.json --series examples/survey-series.json --packs examples/limited-visit/survey-packs.json
```

Eight directions would fit the time window with two charged packs.
One pack and the declared charging bay leave no eligible direction.
The planner exits 2 and withholds the best heading and price. In a copy
set `chargedPackLimit` to 2 to recover the 15° forecast. The simulator
still rejects every direction.

`survey-packs-v3` adds a required nonnegative whole-number limit to v2.
Count charged packs available to this aircraft at departure, excluding
packs assigned elsewhere. Each visit starts with the same inventory.
`minimumPacksInWindow` is the time requirement before applying the limit.
A null minimum means even one pack per flight misses the deadline.
Compare `meetsWindow` and `withinInventory` for each option. Recharging
allows reuse during a visit. Costs include the modeled purchase of the
packs used once across all visits, even if already owned.

The original `survey-packs-v1` window only covers the survey, waits and
swaps. No profile includes the aircraft, charger, electricity, wear,
maintenance, downtime or recharging between visits. Check those costs
and compare accepted work before deciding whether ownership pays.

### Replay a published grassland outline

The [Dutch BRP crop parcel registry](https://www.pdok.nl/ogc-apis/-/article/basisregistratie-gewaspercelen-brp-)
provided this 2025 outline. Only the geometry comes from the registry. The
origin is a calculation reference. It does not designate a launch location.
From a checkout with curl and jq, reproduce the December 17 comparison with
the original bytes. Stop if the provider has revised the file.

```sh
(
  set -eu
  sample=$(mktemp -d)
  curl -fsSL 'https://api.pdok.nl/rvo/gewaspercelen/ogc/v1/collections/brpgewas/items/b922602a-cbc5-5c52-a144-f3b4bccd0673?f=json' -o "$sample/field.geojson"
  echo "f6d325d6c38089a7ae29d0c2605fef3d57ad6b0c9ea94f7831fc940002a8010f  $sample/field.geojson" | shasum -a 256 -c -
  jq '.origin={latitudeDeg:51.9526,longitudeDeg:5.6407,ellipsoidHeightM:0} | .id="brp-benchmark"' examples/field-survey.json > "$sample/config.json"
  ./buddy mapping:plan --sorties --config "$sample/config.json" --field "$sample/field.geojson" > "$sample/plan.json"
  jq '.field.lanes' "$sample/plan.json" > "$sample/lanes.geojson"
  echo "$sample"
)
```

The 35 vertices produced 3,199.9 m², 34 lanes, 558 planned photos and three
modelled flights. All 1,873 in-field sample centres fell in at least two
modelled views. The estimate was 46.5 minutes in the air and 185.9 Wh total.
No aircraft collected imagery here. Neither parcel accuracy nor battery
performance was measured.

To isolate the effect of the optical center, set `sample` to the directory
printed above. Keep the image orientation and altitude unchanged. Move
the synthetic camera and its synthetic reference points 105.5 mm forward.
Real installations require independent measurements.

```sh
jq '.calibration.id="brp-offset-brown5" |
  .calibration.extrinsics.translationM[0]=0.1055 |
  .heldOut[].bodyPointM[0] += 0.1055' "$sample/config.json" > "$sample/offset.json"
./buddy mapping:plan --sorties --config "$sample/offset.json" --field "$sample/field.geojson"
```

| Synthetic mounting on the same outline | Spacing | Lanes | Planned photos | Flights | Time | Energy |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Centered | 2.194 m | 34 | 558 | 3 | 46.5 min | 185.9 Wh |
| Forward 105.5 mm | 2.147 m | 35 | 589 | 3 | 47.3 min | 189.1 Wh |

Both plans cover all 1,873 sampled centers and all 1,120 boundary samples
at least twice. The maximum edge spacing is about 2.155 m. The additional
31 planned images affect storage and processing even with the same flight count.

## Budget several flights for one field

```sh
./buddy mapping:plan --sorties --config examples/survey-farm.json
```

The optional mode keeps every clipped lane in order. It finds the fewest
flights that fit the declared energy after reserve, 256 exposures per flight
and 64 MiB of raw RGBA per flight. For equal flight counts it chooses the
lowest estimated energy. Each flight starts with a fresh pack, climbs from
the terrain surface at local home, travels to the first lane, follows the
lanes and connectors, returns over home and descends. The calculation uses
constant survey speed and hover power, 16 seconds per launch and recovery,
and the greater of four seconds or one minimum trigger interval per lane.
It excludes wind, recharge, turnaround and changes to airframe mass.
A whole lane that cannot fit stops planning. Buddy and the offline field planner
identify the first failing lane and report each exceeded limit for a flight
containing just that lane. Energy includes travel from home and back. The Wh
limit already excludes reserve. Image counts use the raw memory or disk series
limit, including the exposure cap. A larger disk cannot resolve an energy
shortfall. Earlier geometry or campaign errors can prevent this check.
See the [camera comparison](open-farming.md#compare-camera-and-storage-limits).
The campaign limit is 2048
predicted images. The original single-flight command still rejects plans
that exceed its energy budget.

For a [pack inventory and crew cost comparison](farm-companion.md#compare-pack-inventory),
run `./buddy mapping:plan --sorties --config examples/survey-74wh.json --packs examples/survey-packs.json`.
The optional `packBudget` adds ground time after the airborne partition is fixed.

Use [sequential storage planning](farm-companion.md#compare-sequential-storage)
to compare an explicitly budgeted Pi capture series with the default memory limit.
This changes only the planning partition. The simulator still checks the original
camera, mission and raw dataset limits.

The original 40 by 24 m example uses 150 Wh, 240 W and a 30% reserve. The older
geometry estimate of 294 images budgets both endpoints at maximum spacing.
This report predicts 336 images at fixed distances from each lane start. It places
one at each lane start, then every 80% of the maximum spacing or the
distance traveled during the minimum shutter interval, whichever is greater.
It assumes steady travel, immediate acknowledgement and no pose error.

| Lanes | Images | Minutes | Energy | Margin above reserve |
| --- | ---: | ---: | ---: | ---: |
| 1 through 16 | 248 | 19.31 | 77.22 Wh | 27.78 Wh |
| 17 through 24 | 88 | 8.27 | 33.07 Wh | 71.93 Wh |

The report projects a 64 by 64 grid through the calibrated level camera on
the terrain plane, excluding holes and points outside the field. All 4096
example centres have at least two predicted views. Missing centres are
listed in local north and east metres. A grid with no eligible centres
returns a null fraction. These predictions cannot certify continuous
coverage or achieved overlap. The [single-lane replay](#inspect-the-field-map-and-missing-coverage)
has separate evidence and its own sampling resolution.

**Both example flights exceed the owned simulator's limits.** Inspect
`flights[].ownedSimulator.blockers` for origin, fence, task, timing,
camera and mission validation problems. An empty list is a preliminary
check only. This planning command does not issue commands, capture photos
or establish physical battery endurance. The same aircraft can make multiple
flights with pack changes or recharging between them.

## Replay the uploaded PX4 survey

The [retained tracks](https://github.com/stacksjs/drone/blob/main/docs/px4-sitl-crosshatch.json)
come from two independent Linux ARM64 runs of the same
[PX4 1.18.0 SIH build](driver-protocols.md#disarmed-px4-survey-transfer).
Each isolated loopback simulator received the ordered waypoint list
for its partition, returned it for exact comparison and reported a valid
mission. The app started each mission from row zero. Resume remains
unsupported in the tested path. Both simulations returned home,
landed and disarmed. Neither captured images.

| Lanes | Endpoints reached | Minimum simulated charge | One-metre sections with position evidence |
| --- | ---: | ---: | ---: |
| 1 through 16 | 32 | 48% | 527 of 528 |
| 17 through 24 | 16 | 79% | 192 of 192 |

A separate single-flight attempt reached all 48 endpoints but dropped
to 29% during return. The test stopped before landing because it requires
30% reserve. The table uses the existing whole-lane partition with
the same fictional 150 Wh pack, 240 W hover draw and 0.6 m/s survey
speed request. The simulator used a 2,250 second linear discharge with
a zero floor, 0.25 m waypoint acceptance and 12 m return altitude.
These figures cannot establish X500 battery life or carrying capacity.

Run `bun test tests/unit/px4.test.ts` from the checkout to replay the
recordings without a simulator. The [checker](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/drivers/px4-survey-replay.ts)
rebuilds the partition, checks waypoint progress, reserve, frame
continuity, arrival gaps and disarmed return. The initial frame zero
is a baseline. Subsequent trace rows contain position frame number,
host elapsed milliseconds, local north, east and down in metres,
battery percent, armed flag and normalized mode. The simulated local
origin is near the launch point. These positions include estimator
error. Host time can run faster than the simulated vehicle clock.

For each lane the checker brackets travel from the last poll before
the start waypoint was reported through the first report of the end
waypoint. It counts each metre at most once, using actual armed
Mission samples less than one metre from the line and less than
one metre from the planned altitude. No interpolation fills gaps.
On lane 5, samples from 34 to 35 m along the lane fell outside the
lateral limit. The evidence supports 719 of 720 metres. It establishes
neither photographic coverage nor field accuracy.

A missing coordinate invalidates the replay. For example, frame 2189
has east about -1.056 m on lane 5, whose centre line is east zero.
Treating a missing reading as zero would falsely close the only gap.
The checker requires finite position and time values, the full planned
partition including simulator blockers, and agreement between the last
position packet and the final position. The later disarmed status can
have a different battery reading. These checks establish consistency
within the recording, not the origin of the telemetry.

## Verify a farm survey transfer in PX4 SITL

The [disarmed PX4 run](driver-protocols.md#disarmed-px4-survey-transfer)
returned the same 24 lanes described below. The first row is already
a planned endpoint. All 48 rows use relative altitude. The driver
verifies every row against a new plan and rejects an extra home entry.
PX4 refused mission resume. The transfer produced no imagery.

## Verify a farm survey transfer in ArduCopter SITL

The [disarmed firmware test](driver-protocols.md#disarmed-arducopter-firmware-qualification)
runs the agriculture planner on two synthetic parcels in a 40 by 24 m
rectangle. The [fixed fixture](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/drivers/synthetic-survey.ts)
uses a level plane, synthetic calibration and a declared power budget.
The planner produces nine north-south and fifteen east-west lanes.
Each lane has two ordered endpoints. Consecutive lanes in each pass
alternate direction. A separate [Guided simulation](driver-protocols.md#isolated-guided-survey-pass)
flies lane 17 and samples each metre. It uses the planner directly. Execution of the
uploaded mission and camera coverage remain unverified.

The driver uses the fixed simulator home at latitude 1°, longitude 1°.
Row zero is reserved for firmware home in the MSL frame. Its nominal
10 m altitude is independent of the synthetic WGS84 ellipsoid height
of 100 m used for local coordinate conversion. Each of the 48 following
rows uses the home-relative frame. In this level fixture the NED down
component is -12 m, so the transmitted height is +12 m.

The test downloads the mission, rebuilds the expected plan and checks
every endpoint, altitude reference and waypoint field in order.
See `surveyTransfer.returned` in the
[firmware report](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-evidence.json).
The maximum horizontal error compares encoded coordinates converted
back to the local frame with the original planner coordinates. The
8 mm bound covers coordinate rounding in this fixture only.

This is a geometry transfer test. There is no launch, turn control,
speed command, camera trigger or landing sequence. The planner estimates
294 images and the test collects zero. Physical accuracy, actual coverage,
endurance and flight execution remain unverified. The owned simulator's
separate mission limits below still apply.

## Replay a synthetic camera on a recorded simulator lane

From the checkout, choose a new directory on local storage.

```sh
bun scripts/replay-survey-camera.ts /tmp/new-survey-replay
```

The [recorded pass](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-survey-pass.json)
contains 210 sampled positions. Each row in `observations.trace` holds
the local position frame counter, elapsed observer milliseconds and
north, east and down in metres. These timestamps describe the test
observer's clock. There is no camera clock synchronization or UTC mapping.

Replay selects the first recorded sample at or beyond each planned position,
starting at zero along the directed lane. No positions are interpolated.
The planned step is 80% of maximum spacing or the minimum shutter interval
times planned speed, whichever is larger. A delayed sample leaves subsequent
positions unchanged. Each image reports its target distance in `stationM`
and actual projected distance in `progressM`. Missing a position or violating
the minimum shutter interval fails the replay. The live owned simulator still
triggers relative to the last accepted position.
The replay rejects a 3D step between exposures above the planned
2.743 m limit, reversed travel between exposures, stale samples, missing
metres and missing or mismatched modeled acknowledgements.

The current trace produces 11 synthetic PNGs at 96 by 72 pixels. The
manifest links each PNG to a frame and includes SHA-256 hashes, model
timing, the calibration, the camera optical centre in local NED and WGS84
ellipsoid coordinates, and four projected ground corners in north/east
metres. The camera assumes a level body aligned with north over a flat
synthetic field. The trace contains no measured attitude. RTK, PPK and
ground control are unavailable.

The firmware run itself captured zero images. This offline replay tests
trigger spacing, image association and export. It cannot establish camera
latency, reconstruction accuracy, crop condition or complete field coverage.

### Inspect the field map and missing coverage

The same command exports a version 2 replay manifest with a `map` section.
It records the parcel totals and SHA-256 hashes for four additional files.

| File | Interpretation |
| --- | --- |
| `field.png` | North-up RGB samples on a 96 by 160 grid. Transparent pixels have no projected view. |
| `field.pgw` | PNG world file in **local** east and north metres. The top-left pixel centre is at east -11.875 m and north 19.875 m. |
| `sources.csv` | Zero-based row and column, number of views, chosen exposure sequence and zero-based source pixel. Empty references mean no view. |
| `gaps.geojson` | Unobserved grid cells grouped into rectangles per parcel, with WGS84 longitude and latitude at the synthetic origin. |

For each 25 cm grid centre, the calibrated camera projects the ground
point into each modeled frame. The nearest optical centre wins, as in
the agriculture layer. One sample represents 0.0625 m² in the totals.
Multiple views never increase the supported area. No gap is filled.

In the retained lane 17 run, each 480 m² parcel has 168 m² of supported
centres and 312 m² missing. The combined sampled fraction is 35%.
The two uncovered strips span local north -20 to -7 m and +7 to +20 m.
These figures describe the sampling grid. They do not establish continuous
coverage, crop health, ground accuracy or a reconstructed orthomosaic.
The local world file has no projected EPSG code. Do not assign the PNG
a latitude/longitude coordinate system or navigate to the synthetic gaps.

## Replay all 24 simulated lanes

```sh
bun scripts/replay-survey-camera.ts /tmp/new-crosshatch --crosshatch
```

The [Guided campaign](driver-protocols.md#guided-crosshatch-campaign)
uses twelve independent simulator starts. The [retained traces](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-crosshatch.json)
cover 720 m of imaging lanes, excluding connectors, climbs and returns.
The simulator captured no pictures. The offline camera uses recorded
positions and assumes a level body aligned with north throughout.

All twelve pair records must pass before the exporter renders the first
image. Landing and return coordinates must be finite numbers. The minimum
and final battery readings must be whole percentages, with the minimum
at least 30 and no higher than the final reading. Numeric strings are
invalid. A trace row has exactly five entries giving the frame, lane
elapsed time in milliseconds, north, east and down in metres.

Both the paired ArduCopter replay and the PX4 replay check the reported
heartbeat, local position and system status rates against their frame
counts and elapsed milliseconds. Keep the original unrounded values.
These checks cannot establish how old a position was before receipt.

Use `pair` and `frame` together to look up a position. The model clock
restarts on each lane. Each image has a lane-scoped session and
`shutterSequence`. The dataset-wide `sequence` links each source row to
the manifest. The map includes `bothAxesM2` for grid centres with a
projected view from at least one north/south lane and one east/west lane.
This describes the flight tracks. It does not measure camera heading.

The retained run has 6225 position samples. All 15,360 grid centres
have modeled views along both axes. Fixed positions produce 336 synthetic
PNGs, 19 on each 40 m lane and 11 on each 24 m lane. The previous
last-exposure policy produced 327 because sampling delays accumulated
along each long lane. The largest observed overshoot is 0.123 m rounded
up. The shortest interval between requests on a lane is 3,421.829 ms.
These figures describe recorded simulator positions only. Use the
[replay timing comparison](farm-companion.md#check-the-plan-against-recorded-passes)
to check the pack split and camera cycle against those observations.

The twelve starts do not test the two-flight endurance estimate. No
uploaded mission was executed. Simulated coverage does not measure real
terrain, blur, camera synchronization, reconstruction quality or farm
outcomes.

## Prepare a Pi camera series for registration

Use a completed [corrected bench series](payloads.md#measure-a-series-on-the-bench)
and the `manifestSha256` from the original successful capture receipt.
The example below assumes the session folder is `../test-series`.
Keep the worksheet alongside that folder. The folder name must start
with a lowercase letter and contain only lowercase letters, digits
and hyphens, up to 64 characters. Use a fresh file for each worksheet.

```sh
umask 077
./drone mapping:series route.json ../test-series "$INDEX_DIGEST" > ../survey.json
```

Use `./buddy` in the Drone checkout. This offline command never requests
a new exposure. It checks the saved index, files, timing and optional
health observations. It decodes each JPEG and reapplies the recorded
lens correction. Every corrected PNG must match byte for byte. The
maximum and RMS calibration errors can differ by up to twice machine
epsilon times the recomputed value to allow for floating-point rounding
on different systems. Other manifest fields must match exactly.

The generated form is deliberately incomplete. Fill these fields only
when you have the evidence.

1. Set `geometry` to `declared-flat-undistorted` and `independence` to
   `declared-held-out` only if those assumptions hold. Supply the agreed
   integer `toleranceMm` and `maxVisitSpanMs` for the survey.
2. For each frame, match its request ID with an independent exposure log.
   Enter the first-row exposure time as `exposureUtcMs` in 13-digit Unix
   milliseconds. Never use the file time, command issue time or local
   monotonic clock as UTC. Within one session the timestamps must admit
   a common offset from the acquisition clock, allowing the recorded
   uncertainty plus half a millisecond for rounding. This consistency
   check cannot establish the absolute epoch.
3. Enter `registration` with four surveyed controls and separate checks
   measured on the **corrected** PNG. Use the same object format as
   [the flat-field example](../examples/registration/campaign.json).
   Preserve the generated identifiers, hashes and `healthReview`. A true
   value calls for reviewing the Pi warnings. Null means no health log.
4. For additional sessions generate one worksheet each against the same
   route. Append each session object to the visit's `series` array in
   acquisition order. For another visit append a new visit with a unique
   `visitId` and increasing `sequence`, beginning at zero. Use every frame
   exactly once. All sessions must use the identical calibration file.

```sh
./drone mapping:register route.json ../survey.json ../registered
# Use the registration receipt's manifestSha256 as MAP_DIGEST.
./drone mapping:verify ../registered "$MAP_DIGEST"
./drone mapping:trace ../registered "$MAP_DIGEST" visit-0 0 0 ../trace
```

Registration rechecks the series and correction before publishing a
version 2 map. The pixel trace's `point.photo.origin` identifies the
series index, frame manifest, frame number, camera request, calibration
and health review state. A gap has no source photo. The archived
`images/campaign.json` records those links on its triggers. Keep the
original session folders, completed form and independently saved
digests. Map replay uses the archived PNGs without opening the source
folders. It cannot authenticate who supplied the originals, timestamps
or controls. To recheck those files, register the completed worksheet
again into a fresh destination.

The ARM64 Linux rehearsal uses a simulated camera, simulated UTC and
three two-frame visits. It exercises the installed commands through
registration, a trace and a single growing-patch alert. It does not
establish flight timing, field accuracy or Pi camera compatibility.

### Import exposure times and surveyed points in bulk

Use this path when camera requests, UTC observations and measured photo
coordinates are already available as tables. You can reuse each surveyed
point across many photos. It has one role throughout the campaign.

From the private parent folder of a completed series named `session-0`,
run the installed CLI with the index digest saved at capture. In a source
checkout use `./buddy` with the same arguments.

```sh
umask 077
./drone mapping:series route.json session-0 "$INDEX_DIGEST" --bulk > field-log.json
./drone mapping:series route.json session-0 "$INDEX_DIGEST" --catalog > catalog-0.csv
```

The first command generates an `imx500-field-log-v1` worksheet without
frame entries. Fill in geometry, independence, tolerance and visit span
as above. For more sessions, use new output files and add the generated
series objects in capture order. Group sessions by visit. Do not change
the recorded health state. The second command lists request IDs, corrected
image digests and relative photo paths. Join the catalog with your marking
tool's export by photo path. The catalog contains no UTC estimates.

Place these three files beside `field-log.json`. Use the exact headers
shown. The format accepts printable ASCII fields without spaces, quotes
or embedded commas. Use LF or CRLF, one row per observation, ordinary
decimal notation and no blank rows. Row order is immaterial.

| File | Header | Required evidence |
| --- | --- | --- |
| `exposures.csv` | `requestId,exposureUtcMs` | One independent first-row UTC observation per request. Use 13-digit Unix milliseconds. |
| `ground.csv` | `pointId,role,crs,eastMm,northMm,boundMm` | One surveyed position per ID. Use `control` or `check`, the exact route CRS such as `EPSG:32611`, and nonnegative integer millimetres including the error bound. |
| `marks.csv` | `requestId,imageSha256,pointId,x,y` | One measurement per visible point and request, bound to the catalog digest. Measure pixels on the corrected PNG from the upper left outer edge. The first pixel centre is (0.5, 0.5). |

Point IDs are lowercase letters, digits and hyphens, beginning with a
letter, up to 64 characters. Use the recorded camera request ID exactly.
For each photo supply four controls and 3 to 128 independent checks.
The importer orders controls clockwise around their ground centroid
and keeps each image observation paired with its point. Registration
still tests the polygon, orientation, residuals and check distribution.
The CSV limits are 384 KiB for exposures, 8 MiB for ground points and
16 MiB for marks. The expanded campaign must also fit the 6 MiB limit.

```sh
./drone mapping:register route.json field-log.json registered
./drone mapping:verify registered "$MAP_DIGEST"
```

Set `MAP_DIGEST` to the receipt's manifest SHA-256. Duplicate positions,
unmatched requests, inconsistent digests, unused survey points and
unobserved photos stop publication. Preserve the original tables, logs
and series separately. The map retains normalized evidence. It does
not certify the field measurements or identify markers automatically.

### Register corrected full stills

Use this path for small flat plots photographed with the IMX500 in
`--full-still --rectify lens.json` mode. Keep each complete capture directory beside
`stills.json`. Give each directory a unique lowercase ID such as `still-a`.
Use a single calibration for the whole campaign. Replace both placeholders
with the route file SHA-256 and the original `corrected.manifestSha256`
from the capture receipt. Add a frame entry for each additional exposure.

```json
{
  "profile": "imx500-still-log-v1",
  "routeSha256": "<route digest>",
  "geometry": "declared-flat-undistorted",
  "independence": "declared-held-out",
  "toleranceMm": 20,
  "maxVisitSpanMs": 3000,
  "visits": [{
    "visitId": "field",
    "sequence": 0,
    "frames": [{"directory": "still-a", "manifestSha256": "<corrected manifest digest>"}]
  }]
}
```

Choose tolerance and visit duration from the survey requirements. Put
`exposures.csv`, `ground.csv` and `marks.csv` beside the worksheet using
[the headers above](#import-exposure-times-and-surveyed-points-in-bulk).
For each request use the corrected manifest's `imageSha256` and measure
four controls and at least three independent checks on the 4056 by 3040
corrected image. Exclude transparent areas. Marker review candidates
cannot supply independent survey evidence. Order frames and visits by
strictly increasing observed UTC. Single captures start separate sessions,
so their monotonic clocks cannot establish this order.

```sh
./drone mapping:register route.json stills.json new-map
./drone mapping:verify new-map "$MAP_DIGEST"
```

Save the returned manifest SHA-256 as `MAP_DIGEST` before verification.
Registration replays correction from each JPEG and checks the saved mask
and pixels. The portable map keeps corrected images and links to the
request, frame, calibration, capture and JPEG digests. Keep the original
capture folders and tables separately to repeat acquisition checks.

The 576 million pixel budget allows **46 full stills across all visits**.
The 32 MiB per PNG and 2 GiB archive limits also apply. Separate maps
cannot establish a single campaign. The ARM64 Linux simulation checked
two overlapping stills against 864 expected source selections, verified
the archive and traced one sample. The portable format is independent of
the linked format below. Camera hardware and field accuracy remain unverified.

### Map complete visit archives

Use this format when you need to keep original calibration and camera
records with a larger survey. It processes up to three complete
[visit archives](#archive-one-full-still-visit), each with at most 640
full stills and 26 GiB of source files. It reads the archives in place.
Keep the entire folder together, including the sibling `visits` directory.
A map alone cannot be verified.

```text
survey/
  route.json
  linked.json
  exposures.csv
  ground.csv
  marks.csv
  visits/
    field/
      manifest.json
      plan.json
      ...
```

In `linked.json`, replace both placeholders with the SHA-256 digest of
the exact route file and the independently saved `manifestSha256` from
`mapping:archive-visit`. Use the archive folder name as the visit ID.
Set the tolerance and span from the survey requirements.

```json
{
  "profile": "imx500-archive-log-v1",
  "routeSha256": "<route digest>",
  "geometry": "declared-flat-undistorted",
  "independence": "declared-held-out",
  "toleranceMm": 20,
  "maxVisitSpanMs": 600000,
  "visits": [
    {"sequence": 0, "visitId": "field", "archiveSha256": "<archive digest>"}
  ]
}
```

Use [the three field tables](#import-exposure-times-and-surveyed-points-in-bulk)
with full-resolution corrected image coordinates. Every exposure needs
four surveyed controls and at least three held-out checks on opaque pixels.
Use one calibration. The independent UTC observations must strictly
increase in plan order across all visits. Additional visits need distinct
IDs, distinct archives and increasing sequence numbers. Survey roles and
ground coordinates apply to the entire campaign. Marker detections do
not populate the tables.

From the checkout, create a new output folder beside the worksheet.
Save the returned `manifestSha256` as `MAP_SHA256` before replay.

```sh
./buddy mapping:register survey/route.json survey/linked.json survey/maps
./buddy mapping:verify survey/maps "$MAP_SHA256" --checkpoints
./buddy mapping:trace survey/maps "$MAP_SHA256" field 0 0 survey/trace
```

Registration checks free space before it creates the output folder and
stops with a clear message if the finished map would not fit. It keeps no
reserve, and free space can change after the check. If registration is
interrupted, the folder has no `manifest.json` and cannot be verified or
reused. Register again into a new folder. The same inputs give the same
digest. Tests stop the real command with SIGKILL at three points of the
write. They do not cover power loss.

The `plane-archive-v1` map keeps the route, worksheet and original field
tables, plus the map outputs and per-frame acquisition evidence. It uses
the same 16-bit source indices as version 2. The receipt lists archive
digests and combined source bytes. Map file counts exclude the linked
originals. Each replay verifies the entire archive, including frames that
never win a pixel, and rechecks it before returning. Keep the sources
private and stationary throughout processing. Missing or changed sources
invalidate replay. To rebuild a linked map, use the original worksheet
and tables beside `visits` and choose a fresh sibling output directory.

Registration consumes one full correction at a time directly from JPEG
replay. It compares the regenerated image and mask with the original
corrected PNG. Consecutive identical JPEG and calibration hashes can
reuse one correction raster. Every request, receipt, PNG and survey fit
is checked independently. The most interior opaque source wins. On
linked maps, differences up to 0.0000001 sensor pixel are treated as
roundoff and the earlier entry wins. The full campaign shares the same
32 million projection work limit, 6 MiB expanded campaign limit and
128 MiB map artifact limit. The portable map budgets are unchanged.


#### Linked survey qualification

Run `bun scripts/qualify-archive-map.ts` from the checkout. It generates
one 250 by 400 metre flat field with seven strips of 80 exposures. The
560 capture records use seven different constant grey JPEGs, one per
strip. Each record has its own request and surveyed correspondences.
The original test inputs are removed after archiving. The standalone
CLI then builds and verifies one map using the archive and field tables.

An independent calculation using rectangular footprints checked all
400,000 half-metre positions. Every source index and strip colour matched,
including 348,368 tied positions. The test allows two digital levels of
JPEG colour variation. Changing a byte in the last corrected PNG caused
verification and a new registration to fail without publishing a map.

The Mac run with `BUN_JSC_forceRAMSize=536870912` read a 220,478,360-byte
archive. Registration took 26.97 seconds and replay took 25.34 seconds.
The whole qualification including fixture generation and failure checks
took 85.91 seconds. `/usr/bin/time -l` reported peak RSS of 1,251,950,592
bytes. The repeated scenes exercised correction reuse. A real flight
with 560 different JPEGs requires 560 correction calculations. These
measurements cannot predict field throughput, Pi memory or accuracy.

#### Distinct full-resolution survey

The [Linux ARM64 qualification](https://github.com/stacksjs/drone/actions/workflows/survey-arm64.yml)
runs on changes to the two survey scripts or its workflow. To repeat it
locally use Bun 1.4.4, jq and a private working directory.

```sh
set -eu
work=$(mktemp -d)
export BUN_JSC_forceRAMSize=268435456
bun --smol scripts/qualify-distinct-visit.ts "$work/visit" > "$work/receipt.json"
digest=$(jq -er '.sha256' "$work/receipt.json")
bun --smol scripts/qualify-archive-map.ts --distinct "$work/visit/plan.json" "$digest"
```

The generator stages each photograph separately. After interruption,
reuse the same work directory for the unfinished generation step. It
checks the saved capture hashes, session IDs and uniqueness before
publishing the plan. Keep the completed receipt with its plan. Only
use generated fixtures here. The mapping script works on a private copy
and deliberately damages its last image after replay.

Append `--retain` to the distinct mapping command for diagnostics.
It prints the private directory on stderr and keeps the working copy,
including any incomplete output. A successful registration prints its
manifest hash after the independent pixel checks. If replay stops, use
`./buddy mapping:verify "$directory/maps" "$manifestSha256"` with those
two printed values. Verification starts from the beginning. An interrupted
registration has no validated result. Discard that temporary directory
and repeat registration from the pinned source. The destructive test
restores the copied image on normal exit, but an abrupt stop can leave
the copy damaged. Only trust a successful verification.

The synthetic field has colour gradients and crop-like bands. All 560
JPEGs and 560 corrected PNGs must be distinct. The test checks source
selection, opaque coverage and three colour channels at every half-metre
sample. The allowed error is eight digital levels per channel after JPEG
compression. Peak process memory and elapsed time include codec work.
The memory environment variable guides garbage collection and does not
cap resident memory. The flat scene uses ideal survey coordinates and
does not measure plant health, marker detection or physical accuracy.

On December 21, 2026 the macOS run read 317,971,022 bytes and selected
all 400,000 expected sources, including 348,368 ties. The largest colour
error was four levels. Registration reported 926,711,808 bytes peak RSS.
Replay received SIGKILL at a reported 1,001,177,088 bytes. A second run
received SIGKILL during registration after 555 seconds and left no
published map. Neither run establishes reliable replay on this Mac.

The [hosted Linux ARM64 run at 0eaed82c](https://github.com/stacksjs/drone/actions/runs/50865479744)
independently generated the same plan SHA-256 as the Mac,
`570fdf8359ac642e75e5ae60ff80cf133eb6043afbe532026b88eca93334ce44`.
The inputs comprised 207,945,167 JPEG bytes, 108,414,055 PNG bytes and
1,611,800 metadata bytes. Generation took 1,001.13 seconds. This is
synthetic rendering time, separate from capture cadence.

| Linux ARM64 stage | Seconds | Mean seconds per exposure | Peak process RSS in bytes |
| --- | ---: | ---: | ---: |
| Register | 717.09 | 1.281 | 713,572,352 |
| Verify | 714.08 | 1.275 | 712,933,376 |

The independent check matched all 400,000 source IDs with 348,368 ties
and a maximum channel error of four. Full replay passed. A changed last
PNG then failed both commands and the attempted registration published
no map. The complete mapping test took 1,440.90 seconds. This run
measures a hosted CPU on a smooth field. More textured images can occupy
more space. Measure the actual Pi, camera and field before sizing storage,
setting a turnaround promise or estimating cost per hectare.

## Register photographs of a flat field

Use `mapping:register` to make a north-up RGB map from overlapping,
undistorted photographs of one plane. You need surveyed control points
visible in each image and separate held-out checkpoints. This offline
command computes the projective transforms, checks their horizontal
residuals, selects a source per map pixel and prepares a repeat-visit
history for [pest scouting](agriculture.md#find-canopy-changes-for-pest-scouting).
It does not estimate camera poses, undistort a lens, recover a terrain
surface or correct parallax from tall crops. Use a terrain-aware
reconstruction for relief. The synthetic `mapping:simulate` collection
lacks surveyed controls and cannot establish field accuracy.

```sh
umask 077
trial=$(mktemp -d)
./buddy mapping:register examples/pests/route.json examples/registration/campaign.json "$trial/maps" > "$trial/receipt.json"
digest=$(bun -e 'console.log((await Bun.file(process.argv[1]).json()).manifestSha256)' "$trial/receipt.json")
./buddy mapping:verify "$trial/maps" "$digest"
./buddy farming:scout "$trial/maps" "$digest" 1796518500000 "$trial/scout"
cp -R "$trial/scout/blind" "$trial/field-copy"
```

Keep the original receipt separately. On the standalone companion use
`./drone` with the same arguments and copy the receipt's `manifestSha256`
into `digest` manually if Bun is unavailable. Open
`maps/visit-2.tif` as a raster layer in QGIS and `scout/inspection.svg`
in a browser. The [example camera](../examples/registration/generate.ts)
projects six synthetic photos independently of the registration code.
Two photos per visit cover 12 by 8 m with a 4 m overlap. Each map has
36 by 24 pixels. The loss screen finds two growing patches and one
threshold crossing. This tests a known image pattern, not real pest
detection. No images or field coordinates are sent to a service.

### Locate checks without revealing predictions

Give the independent scout only the private `field-copy` directory.
Use an offline GIS to open `locations.geojson` and label points by
`sample`. Each point marks the centre of one grid cell. Every sample
appears, including cells with incomplete coverage. The matching
`checks.csv` starts with every reference set to `unchecked`. Keep the
originals in `scout` unchanged. The example's synthetic coordinates
are for software checks only.

The location key includes the original UTM metres, cell size, source
and survey digest. WGS84 longitude and latitude use the inverse
[Transverse Mercator projection](https://proj.org/en/stable/operations/projections/tmerc.html#mathematical-definition).
The exporter rejects centres outside 80° S to 84° N. Confirm the UTM
zone and hemisphere independently. Decimal precision does not measure
survey or receiver accuracy. Use surveyed markers to identify small
cells and leave any ambiguous location unchecked.

Agree on the condition and inspection window with the grower. Follow
the [ground check procedure](open-farming.md#compare-scouting-samples-with-ground-checks)
and compare the returned copy with the original survey.

```sh
./buddy farming:compare "$trial/scout/survey.csv" "$trial/field-copy/checks.csv"
```

### Field preparation

1. Freeze the [RGB route](../examples/pests/route.json) and
   [campaign](../examples/registration/campaign.json). Set the actual
   source, field, revision, crop and stage. Give the route file's exact
   SHA-256 in lowercase hex. The grid uses WGS84 UTM millimetres. Specify
   the EPSG code, west and north outer edges, cell size and pixels per
   cell side. The result has the requested spacing regardless of source
   detail. Choose it to suit the images and intended observations.
2. Supply lossless, already undistorted 8-bit RGB or RGBA PNGs beside
   the campaign, named `<captureId>.png`. Use plain non-interlaced PNG
   with IHDR, IDAT and IEND chunks only. There is no colour conversion.
   Retain original camera files, exposure records, calibration, preparation
   steps and ground survey records under their private IDs. Use the same
   optics and colour calibration throughout. IDs start with a lowercase
   letter and contain up to 64 lowercase letters, digits or hyphens.
3. Begin at sequence zero. Give distinct visit, trigger and capture IDs.
   Bind each exposure to a trigger with the exact PNG hash and matching
   Unix millisecond exposure time. Captures in each visit must fit
   `maxVisitSpanMs`. The latest exposure represents the visit. Supply
   all planned matches. Missing or conflicting records fail the campaign.
   The command checks internal consistency, not the declared log's origin
   or completeness against the aircraft.
4. Mark four controls around each area in convex perimeter order. Enter
   ground easting and northing in integer millimetres. Image x increases
   right, y down, starting at the upper left outer edge. The first pixel
   centre is (0.5, 0.5). The [projective transform](https://docs.qgis.org/testing/en/docs/user_manual/working_with_raster/georeferencer.html)
   is fitted only to these four controls. No pixel is filled outside the
   fitted ground quadrilateral. Use 3 to 128 separate check locations
   inside it. A triangle using the most distant check pair must span at
   least 1% of the control area. A control location cannot be a check
   anywhere in the campaign. Reused point IDs must retain their location.
5. Declare a horizontal tolerance before processing. Each check's inverse
   projection error plus its declared bound and the largest control bound
   must fit the tolerance. The tolerance must be less than a quarter cell.
   It is passed to the screening history as a declared registration budget.
   This is a rejection rule, not a propagated uncertainty bound. Passing
   at sampled points cannot guarantee accuracy between them. Record image
   marking uncertainty in the ground bounds and independently measure
   field performance.

### Check the projection against published image marks

The [Sheffield Cross file](https://github.com/pierotofy/drone_dataset_sheffield_cross/blob/143f556ea3128835ab46cd694714f8f78319699b/gcp_file.txt)
contains five ground locations marked on the same five photographs.
See the [OpenDroneMap coordinate convention](https://docs.opendronemap.org/map-accuracy/).
The benchmark reads the pinned table only. It uses the first four groups in
file order as corners and reserves the fifth across all photos.

```sh
sample=$(mktemp -d)
curl -fsSL https://raw.githubusercontent.com/pierotofy/drone_dataset_sheffield_cross/143f556ea3128835ab46cd694714f8f78319699b/gcp_file.txt -o "$sample/gcp_file.txt"
bun scripts/benchmark-sheffield.ts "$sample/gcp_file.txt"
```

The inverse projection misses the fifth mark by 0.952 to 1.176 m.
The observation RMSE is 1.010 m. The largest difference between two
projections is only 0.252 m. The photos agree with each other more closely
than with the reserved ground position. Repeated views can share an error.

This tests the projective calculation using published pixel coordinates.
It cannot identify the cause of the discrepancies. Lens correction,
survey uncertainty, surface relief and original control use are unverified.
There is only **one** reserved location. Registration requires at least
three distributed checks per photo. The diagnostic creates no map,
registration evidence or scouting input. For a farm trial, survey separate
checks before fitting, retain measurement bounds and verify the actual
photo footprint against the field preparation rules above.

### Reading the output

The output directory must be new with a private, trusted parent. Keep
the returned manifest digest. Each visit includes a standalone
[GeoTIFF 1.1](https://docs.ogc.org/is/19-008r4/19-008r4.html) with the
route's WGS84 UTM EPSG code, metre spacing and north-west outer corner.
The example spans eastings 500000 to 500012 and northings 4099992 to
4100000 in EPSG:32611. This 96 m² rectangle includes any coverage gaps.
Transparent pixels are unknown. Check the map against independent field
landmarks before using it for scouting. Each preview `.png` has a matching
[world file](https://pro.arcgis.com/en/pro-app/3.3/help/data/imagery/world-files-for-raster-datasets.htm)
with metre spacing, negative row step and upper-left pixel centre.
Select the EPSG code from `manifest.json` when opening it in a GIS.

Output pixel centres project to the containing source pixel. For overlap
the largest distance to an image edge divided by the longer image side
wins, with campaign order breaking ties. Only opaque pixels contribute.
The `plane-registration-v1` profile writes one byte per pixel to `.sources`.
For `plane-registration-v2` and `plane-archive-v1`, `.sources16le` stores unsigned 16-bit
little-endian numbers. Both files run row-major from the
north-west, indexing that visit's image evidence starting at 1. Zero
means no source. The PNG shows these gaps as transparent. No blending,
inpainting or colour adjustment occurs.

Exit 0 means full raster coverage with distinct source samples within
each scouting cell and no loss withheld by the colour check. Exit 2
preserves the map for review when pixels are missing or reused within
a cell or when a loss lacks supporting colour measurements. Exit 1 means invalid evidence, failed
checks, a visit with no usable samples or a write failure. The manifest
is published last.

#### Check for repeated pixels before comparing visits

After choosing the winning photos, registration checks each cell separately.
Two points in one cell that read the same row and column of the same
capture supply only one sample. The preview and trace retain the observed
colours. In the scouting history the first occurrence stays valid and each
repeat has validity zero. This leaves the cell unknown for that visit.
Too few comparable cells can withhold the entire loss screen. The blind
worksheet still includes every location without revealing predictions.

When present, `reusedPixelCells` counts affected cells across visits.
A cell affected on three visits counts three times. The map manifest
lists zero-based row-major `reusedCells` per affected visit. A trace in
one of those cells includes `point.reusedSourcePixel`. Check these even
when `unknownPixels` is zero, since that counts missing photo coverage.
Older bundles with reused samples will fail exact replay. Register the
original inputs into a new directory and keep the old evidence separate.

After the blind walk, include the scout directory's `registration.json`
alongside `manifest.json`, `survey.csv`, `locations.geojson` and the
returned `ground-checks.csv` in Scout review. Keep registration with the
operator. The review checks the file against the original manifest.
When replay finds repeats, the verified receipt includes the ordered
`reusedCellsByVisit` lists. The screen counts unique cells affected in
the baseline or latest visit and shows which image to inspect for the
selected cell. Intermediate visits do not supply the current comparison.
An older receipt with just a total cannot identify affected cells.
No warning does not establish adequate image detail.

The [unchanged stripe fixture](../tests/fixtures/agriculture/unchanged-stripes)
reproduces an apparent five-to-six cell crossing despite exact landmark
alignment. Registration finds 48, 44 and 44 affected cells on the three
visits. The baseline and latest visit share 32 affected cells, so the
review identifies 60 unique cells with repeated pixels. Only four remain
for a comparison requiring 54. The screen withholds all 64 cells and emits no alert. Distinct
pixels can still change colour with sampling position. This check does
not establish adequate resolution or a real crop change. Track remaining
field and sampling work in [#130](https://github.com/stacksjs/drone/issues/130).

To rehearse the unchanged case, use fresh output directories and run each
command separately. Registration and scouting both exit 2 for this
partial result. Check each receipt before continuing. Use the registration
digest as `REGISTRATION_SHA256` for scouting and the scout digest for the offline review.

```sh
fixture=tests/fixtures/agriculture/unchanged-stripes
./buddy mapping:register "$fixture/route.json" "$fixture/campaign.json" stripe-maps
./buddy farming:scout stripe-maps "${REGISTRATION_SHA256}" 3000 stripe-review
bun scripts/export-farm-demo.ts Scout.html --scouting
```

For this synthetic exercise only, copy `stripe-review/blind/checks.csv`
to a separate `ground-checks.csv` without editing the rows. Open
`Scout.html` with the five files above. Choose `cell-0` and check that
both images reused pixels. All ground checks remain unchecked.

#### Check the colour behind an apparent loss

A shift in the photo grid can take samples from one side of a row to
the other. Even if all centre samples use distinct pixels, thresholding
them can turn a small colour difference into an apparent loss of cover.

For each centre, register 24 additional points from its winning photo.
The first four move a quarter of the grid pitch along each axis in all
four combinations. The next sixteen sample a finer grid. Four more vary
their position with the centre’s row and column within the cell.
These points can share pixels. They check colour direction and never
increase the count of distinct samples. The check applies to registered
campaigns, including exact replay, before computing the field score.

When the original cover drop reaches the route's absolute loss threshold,
compare the cell means of `2G - R - B` at those extra points against
the baseline. Each 8-bit channel rounded to the nearest integer can
contribute up to half a unit of rounding error. With weights 2, −1 and −1
that allows two units per visit, so subtract four from every drop.

In all four measurements the remaining drop must then reach both:

- the route's loss share of the baseline colour. With `minLossBp: 4000` that is 40%.
- the colour of the smallest reportable loss, which is that share of `excessGreenDn`. With a
  threshold of 35 that is 14 units.

Removing 40% of a cell also removes that share of its colour. A smaller drop means the centres
moved across the rows, so the cell stays unknown.

The same test works the other way. If the centres report no loss while all four measurements
dropped this far, the rows may have fallen between the centres. The cell is then unknown and
not clear, and its trace says **Loss may be hidden** with `lossMayBeHidden: true`. Brightness
can still explain the drop, but only if the darkest factor at a centre also accounts for the
missing colour. Centres on bare soil do not change, so they explain nothing.

1. Read the pixel containing each of the four quarter-pitch points.
2. At the same location, interpolate excess green between the adjacent
   pixel centres, weighting linearly along each axis. For the comparison
   only, round the baseline sum down and the follow-up sum up to whole
   units before dividing by the number of points. The preview shows the
   means before this conservative rounding.
3. Divide each grid square into sixteen equal squares. Read the pixel
   containing each small square's centre. These offsets are ±1/8 and
   ±3/8 of the pitch along each axis. A decline must also hold across
   this finer grid.
4. Divide the pitch into halves on both axes. Take one point in each
   quadrant, staggering the east offset by the centre's row and the
   north offset by its column. For an n × n cell, number the rows and
   columns from zero. A row i uses east offsets of (i + 0.5) / (2n)
   and (i + 0.5) / (2n) minus 0.5, in pitch units. Use the column
   number in the same expression for north. This samples 2n positions
   along each axis of one tile across the cell, without randomizing
   the result between visits.

Every pixel with positive weight must be available, opaque and free of
clipping. Never extend the image at an edge or fill from a different
photo. The interpolated values can veto an apparent loss. They never
create a new observed centre or add votes. All four checks use the same
photo, so their agreement is not independent confirmation.
This margin covers the rounding model only. It cannot
correct illumination, sensor noise, registration or differences in scale.

A missing, transparent or clipped extra point on either visit also
withholds a candidate loss. The history marks every centre in that cell
invalid for that follow-up. Other cells still need enough comparable
coverage and contrast. Registration preserves the original photos,
preview and trace. `unsupportedLossCells` counts withheld cell visits.
Use `unsupportedCellsByVisit` from verification or `point.unsupportedLoss`
from a trace to locate them. The offline operator page reads the latest
visit from `registration.json`. Keep it separate from the blind walk.
Re-register older affected campaigns from the originals into a new folder.
Standalone histories without the original images cannot run this check.

#### Check whether brightness alone fits a loss

For each registered cell that reaches the minimum cover decline, compare
all unclipped RGB channels at the original sample centres. A single
multiplier may explain a drop in both excess green measurements. For
baseline channel value `a` and later value `b`, allow half a digital unit
of rounding uncertainty on each visit. The possible factors range from
`(2b - 1) / (2a + 1)` through `(2b + 1) / (2a - 1)`. If those intervals
overlap across **every channel and centre in the cell**, keep it unknown.
If a single factor fails, check whether every centre still admits its own
factor shared by its red, green and blue channels. This also keeps the
cell unknown. If some centres do change colour, exclude any green-to-nongreen
transition for which a local multiplier still fits. Subtract all newly green
centres from the remaining losses. The net count must meet the original
loss threshold using the entire cell as the denominator. With a 40% cutoff
this requires four of nine or fifteen of 36 centres. No pixel values are
corrected. The surrounding samples and the survey
checks still apply before a loss can be flagged.

In the operator exercise below open `dimming-3x3` or `dimming-6x6`.
Both use a fixed grid. The later images halve the channel values and
remove a separate patch. At cell-18, a solid interior sample changes
from (100, 130, 100) to (50, 65, 50). Excess green falls from 60 to 30
and crosses the threshold of 35. The cell trace shows **Brightness change
fits** and `commonGainPossible` is true. At cell-42 the patch disappears
and the later sample is grey. With both grids the six unchanged cells
previously flagged become unknown, six known removals remain flagged and
52 cells remain clear. No patch alert is issued.

Now open `bands-3x3` or `bands-6x6`. The multiplier cycles from 0.40 to
0.50 in steps of 0.02 across six pixel columns. Before the local check,
each grid flagged six unchanged cells alongside the six removals. Now
cell-18 shows **Uneven light fits** in its trace. `commonGainPossible`
is false and `varyingGainOnly` is true. Cell-42 still shows a removal.
The blind worksheet contains neither prediction. The six ambiguous
cells stay outside the 58 comparable cells.

In `speck-3x3` and `speck-6x6` the lighting bands remain, but one pixel
in each unchanged northern cell gains six red units on each follow-up.
This rules out a brightness-only explanation at that centre. Previously
both grids flagged all six unchanged cells. The trace now says **Light
may explain loss**. For cell-18 on the smaller grid, `partialGain`
reports eight ambiguous losses, one remaining net loss and four required.
The cell stays unknown. Cell-42 in the removed patch still flags.
If new green centres offset more changes than remain, the net count
can be negative. The blind worksheet never includes these counts.

These synthetic controls test digital scaling. They cannot identify the cause
of a change, handle all shadows, camera processing or channel-specific
shifts, or exclude true changes with proportional colours. Check both
photos and compare independent field observations. Preserve original
receipts and re-register affected older campaigns in a fresh directory.

#### Test a shift in the photo grid

Run `./buddy test tests/unit/mapping-sampling.test.ts` to generate synthetic
photos, register them, replay the retained inputs, scout and compare the
blind worksheets against the known scene. All fourteen runs pass the alignment
check with full image coverage and distinct source pixels within each cell.

For a standalone operator rehearsal, run
`bun scripts/seed-scouting-review.ts Sampling` with a new directory.
Open `Sampling/START.txt` and `Sampling/scouting.html` offline. Use the
receipt for each folder with that folder's five files. Keep this completed
exercise separate from blind walks.

The [fixture](../scripts/seed-scouting-review.ts) averages a 25 mm
square per pixel. Except in the dimming, bands and speck exercises the pixel origin moves 21 mm east. Within
a six-cell rectangle, each green stripe is 15 mm wide with a 50 mm period.
Only the starting position within that period differs between the first
two scenes. Each route covers 64 cells of 150 mm per side.

| Scene | 3 × 3 samples per cell | 6 × 6 samples per cell |
| --- | --- | --- |
| Unchanged stripes starting at 10 mm | 6 withheld, 64 unknown overall | 64 unknown |
| Unchanged stripes starting at 20 mm | 64 unknown | 6 withheld, 64 unknown overall |
| Solid green rectangle removed | 6 found, 58 clear | 6 found, 58 clear |
| Stripes plus a separate solid removal | 6 unknown, 6 found, 52 clear | 6 unknown, 6 found, 52 clear |
| Uniform dimming plus a separate removal | 6 unknown, 6 found, 52 clear | 6 unknown, 6 found, 52 clear |
| Uneven light plus a separate removal | 6 unknown, 6 found, 52 clear | 6 unknown, 6 found, 52 clear |
| Uneven light, one red disturbance per unchanged patch cell and a separate removal | 6 unknown, 6 found, 52 clear | 6 unknown, 6 found, 52 clear |

The [earlier screen](https://github.com/stacksjs/drone/blob/6a4ef598/docs/mapping.md#test-a-shift-in-the-photo-grid)
flagged the six withheld cells in each affected stripe case. The remaining
cells alone have no contrast in cover loss, so the relative score is
unavailable. Counting these unknowns as correct negatives would hide
the loss of coverage. The mixed controls use the adverse stripe placement
for each grid and remove a separate patch farther south. Compare cell-18
with cell-42. Keep the field check independent and compare both clear and
flagged cells. These controls measure synthetic colour changes only.

#### Check a false flag on maize

A numerical comparison used the test and validation splits of
[WeedsGalore](https://doidata.gfz.de/weedsgalore_e_celikkan_2024/) by
Ekin Celikkan, Timo Kunzmann, Yertay Yeskaliyev, Sibylle Itzerott, Nadja Klein
and Martin Herold ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
Each split supplied 26 images. Average rounded RGB over 10 × 10 source
pixels. For each of 100 grid origins shift five source pixels horizontally,
vertically or both, wrapping the origin modulo ten. This gives 7,800 pairs
and 499,200 cell comparisons per split at 25 mm per pixel. The numerical
harness computed the additional samples and called the Drone loss screen.
It did not reconstruct a field or replay all pairs through the image codec.

| Unchanged scene, 3 × 3 | Flags before colour check | Flags with nearest pixels | Unknown before | Unknown with nearest pixels |
| --- | ---: | ---: | ---: | ---: |
| Test | 165 | 0 | 20,992 | 21,157 |
| Validation | 84 | 1 | 3,456 | 3,539 |

The compiled registration and scouting commands reproduced the remaining
false flag at cell-43 on validation image `2023-06-15_0462`, using origins
(4, 6) and (4, 1) in source pixels. Mean excess green fell by 6.78 units
despite an unchanged scene. The result produced no patch alert. With
interpolation, the decline was only 0.48 units (2.156 to 1.671 before
display rounding). The cell now requires a ground check. The registration
still covers all pixels, and 63 other cells remain comparable.

Reproduce this with `./buddy test tests/unit/mapping-sampling.test.ts`.
The [two derived photos](../tests/fixtures/agriculture/maize-offsets)
use a common 1 mm translation of the synthetic control coordinates to
avoid exact pixel boundaries. This is a repeat processing test on one
published image. It cannot establish performance across flights.

In a separate challenge, replace the annotated group with grey in its
densest cell if the group occupies at least 40% of that cell. The 3 × 3
screen found the same 142 of 600 maize edits and 30 of 600 weed edits
in validation before and after the check. Only two validation images
qualified. These are correlated placements. Neither an unflagged cell
nor this experiment establishes absence of damage. See
[issue 130](https://github.com/stacksjs/drone/issues/130) for field work.

#### A shifted camera over unchanged rows

Run `./buddy test tests/unit/mapping-row-phase.test.ts`. This synthetic
40 m square has 5 m cells, 100 sample centres per cell and 125 mm
camera pixels. Each pixel averages its square footprint. Only the camera
moves over the northern rows, shifting east 95 mm between the baseline
and first revisit. The rows are 100 mm wide and 500 mm apart, the same
spacing as the sample centres. All five repeat marks still align.

In cell 19 the 100 distinct centres all appeared to lose green cover.
The quarter-point mean fell from 48 to 41 and the interpolated mean
fell from 39.67 to 34.53. Both drops exceeded four. The finer grid
measured 34 on each visit. The six unchanged row cells that were falsely
flagged now remain unknown through the blind comparison. In the same
images a separate simulated removal grew from four to eight cells.
That patch still produced one alert. All 58 comparable cells matched
the synthetic labels. Never count the six unknowns as correct.

The second case uses 50 mm pixels. Unchanged 110 mm rows start 285 mm
into each 500 mm period. The camera moves 30 mm west. All 100 centres
in cell 19 again appear to lose green cover. The nearby, weighted and
fine means fall by 34, 15.394 and 16.5 units. With those checks alone,
six unchanged cells passed as losses on each revisit. The staggered
mean is 37.4 on both visits. All six now require ground checks, and
the same expanding removal still crosses the alert threshold.
Run `bun scripts/qualify-cell-review.ts` to check both examples and
their source links offline at phone and desktop widths.

These are constructed examples. A finer grid can still miss narrow
features or repeat a different row spacing. More sampling adds work
at each winning projection. A previously accepted loss may now be
withheld on replay. Keep the originals and regenerate the map and
scouting report in new directories if verification differs.

#### Lose part of a striped crop

Run `./buddy test tests/unit/mapping-striped-loss.test.ts`. Rows 50 mm apart, with plants 15 or
30 mm wide, are photographed at 25 mm per pixel. The sweep uses four row positions, three camera
shifts and both grids. Six cells lose plants and six matching cells never change. The table
counts the 288 changed cells of each case, before and after the rule above.

| Loss | Flagged | Unknown | Wrongly clear |
| --- | ---: | ---: | ---: |
| Every row removed | 270 → 270 | 6 → 18 | 12 → 0 |
| Two of three rows removed | 194 → 194 | 6 → 94 | 88 → 0 |
| Every plant thinned by 75% | 237 → 237 | 30 → 51 | 21 → 0 |
| Every plant thinned by 50% | 98 → 94 | 150 → 192 | 40 → 2 |

Two unchanged cells were flagged in each case before. None is now. Losing one row in three stays
clear, because it is below the 40% limit. The two cells still wrongly clear lost 50% and fell
inside the four-unit rounding allowance. An unknown cell needs a ground check and never counts
as a correct result.

#### Published imagery, measured with the earlier rule

The tables from here to the landmark section, and the maize table above, predate the rule that
the colour drop must match the loss. That rule can only turn a flagged or clear cell into an
unknown one, so unknown counts can rise and flags can fall. They have not been rerun, because the
dataset is not kept in this repository.

#### Interpolation check across all three splits

The numerical harness compared nearest pixels alone with the additional
interpolation check on 104 training, 26 validation and 26 test images.
Each grid used 100 origins and three offsets per image, giving 46,800
unchanged pairs and 2,995,200 cell comparisons. Counts below run from
nearest alone to both checks together.

| Grid | Unchanged flags | Unchanged unknowns | Maize targets found of 5,100 | Weed targets found of 5,700 |
| --- | ---: | ---: | ---: | ---: |
| 3 × 3 | 3 → 0 | 73,228 → 73,231 | 3,756 → 3,756 | 3,542 → 3,542 |
| 6 × 6 | 0 → 0 | 24,960 → 24,960 | 3,652 → 3,652 | 3,386 → 3,386 |

The three flags became unknowns. The 3 × 3 screen still missed 3,502 of
10,800 artificial edits. These are correlated resamplings of the same
scenes, including the case used to develop the check. They cannot measure
field accuracy or identify a cause of damage.

#### Recheck the brightness rules on the original photos

From the repository root, supply the original WeedsGalore ZIP described
above. The script verifies its checksum and reads individual planes with
`unzip`. It generates a numerical grid over the central 480 × 480 pixels,
then runs the same repeated-pixel, colour, interpolation, fine grid, staggered, brightness and
scouting checks as the application. It skips camera geometry and registration.
The artificial edits replace each selected pixel with its rounded RGB mean
before box averaging. Ties for densest cell use the first cell in row order.

```sh
for split in train val test; do
  bun scripts/benchmark-scouting.ts "$archive" "$split" || exit 1
done
```

| Split | Grid | Unknown unchanged cells | Maize edits flagged | Weed edits flagged |
| --- | --- | ---: | ---: | ---: |
| Training | 3 × 3 | 48,534 | 2,447 / 3,300 | 2,051 / 3,600 |
| Validation | 3 × 3 | 3,540 | 142 / 600 | 30 / 600 |
| Test | 3 × 3 | 21,157 | 1,167 / 1,200 | 1,461 / 1,500 |
| Training | 6 × 6 | 12,160 | 2,462 / 3,300 | 1,999 / 3,600 |
| Validation | 6 × 6 | 0 | 50 / 600 | 15 / 600 |
| Test | 6 × 6 | 12,800 | 1,140 / 1,200 | 1,372 / 1,500 |

Rerunning all three splits with the finer grid preserved every table count.
Both grids had zero unchanged flags and zero flags outside the edited
cell. The mixed brightness check marked 38 unchanged cell comparisons
on the 3 × 3 grid and none on the 6 × 6 grid. Total unknowns and target
hits matched the earlier interpolation study. No edited target was
unknown, so missed edits would look clear to a reviewer. Keep checking
unflagged locations on foot. The labels select where to edit a photo.
They do not establish that the software can distinguish weeds from maize,
diagnose pests or decide where to spray.

#### Compare the same landmarks across visits

Read `checkpoints` in the output of `mapping:register`. Recompute it
from retained inputs with the command below. The standard verification
receipt used by scouting and the original map manifest stay unchanged.

```sh
./buddy mapping:verify "$trial/maps" "$digest" --checkpoints
```

The example has 18 image observations at six distinct ground locations.
All six recur across three visits, giving 18 cross-visit pairs. Locations
match by exact surveyed millimetre coordinates, even if renamed. Two
photos from one visit alone give no cross-visit comparison. With no
pairs, `largestShift` is null. Routes with an optional
[landmark distance limit](agriculture.md#limit-scoring-to-cells-near-shared-landmarks)
also report a `withinReach` mask for each comparison. This describes
local support for scouting. Photo coverage is measured separately.

- `observationRmseMm` is the square root of the mean squared horizontal
  residual over image observations. A frequently photographed point
  contributes more often. `maxErrorMm` is the largest observed residual.
  Neither includes the bounds added for the tolerance check.
- `largestShift.distanceMm` compares the inverse projections of the
  same landmark in every pair of photos from different visits and
  reports the greatest separation. The `from` and `to` entries give
  zero-based visit, image and check indices in the campaign arrays.
  Their east and north offsets are projected minus surveyed position
  in millimetres. Positive values mean east and north respectively.

For example, offsets of (+9, +12) and (-9, -12) mm each have a 15 mm
residual but differ by 30 mm. Both can pass a 20 mm tolerance with
small enough bounds. Check those photos before interpreting a change
near a crop boundary. This diagnostic leaves the per-photo acceptance
rule intact. It measures agreement at marked points, excludes raster
sampling effects and cannot detect a common error in the survey.

### Check the joins in a registered map

Before using a stitched visit, inspect the places where the selected
source photo changes. Use the original survey directory and manifest
digest. Choose a maximum distance to a shared held-out landmark in
millimetres before reviewing the map. The example radius of 3 m is
fictional. It cannot establish a suitable radius for a farm.

```sh
umask 077
trial=$(mktemp -d)
./buddy mapping:register examples/pests/route.json examples/registration/joins.json "$trial/maps" > "$trial/receipt.json"
digest=$(bun -e 'console.log((await Bun.file(process.argv[1]).json()).manifestSha256)' "$trial/receipt.json")
./buddy mapping:joins "$trial/maps" "$digest" visit-0 3000
./buddy mapping:joins "$trial/maps" "$digest" visit-1 3000
./buddy mapping:joins "$trial/maps" "$digest" visit-2 3000
```

The [synthetic example](../examples/registration/joins.json) uses the
same six photos as the original registration exercise. All three maps
have 34 pixel edges between different source photos. The check replays
the entire campaign and verifies every retained file before releasing
the selected visit's report.

| Visit | Common checks | Largest separation | Edges beyond reach | Exit |
| --- | ---: | ---: | ---: | ---: |
| visit-0 | 3 | 0 mm | 0 | 0 |
| visit-1 | 3 | 30 mm | 0 | 2 |
| visit-2 | 0 | Unknown | 34 | 2 |

The middle visit has opposite 15 mm marking errors on the same landmark.
Both fit the 20 mm individual tolerance, including the declared bounds.
Their separation exceeds 20 mm. In the last visit, check locations
differ between photos. A null `largest` means there is no common check.

- The report counts shared edges of horizontally or vertically adjacent
  raster pixels. It skips gaps, diagonal neighbours and unchanged sources.
  It counts each edge once. An edge spans one `pitchMm` on the map grid.
- The `first` and `second` indices identify photos in the selected visit's
  image array, starting at zero. Only identical ground coordinates in
  both photos' held-out checks count. Names may differ. Controls and
  observations from other photos or visits do not contribute.
- One common landmark must reach both ends of each edge. The radius
  accepts whole millimetres from 1 to 500000. `firstBeyondReach` gives
  a zero-based map column and row plus the direction of the neighbouring
  pixel. Use `mapping:trace` on both pixels to inspect the original photos.
- `largest` identifies the two zero-based check indices with the greatest
  separation between inverse projections. All shared checks for an adjoining
  pair count toward this maximum, including marks farther from the join.
  The comparison uses the declared campaign tolerance. It does not
  propagate measurement uncertainty or prove positional accuracy.
- `sinceEarlierVisits` compares held-out marks near a join with the same
  surveyed locations in every earlier visit. A mark counts if it alone
  reaches both ends of a joined edge. It is null on the first visit.
  `compared: 0` means the shift at the joins is unknown. In the example,
  the 30 mm separation in visit-1 is two opposite 15 mm shifts.

Exit 1 indicates invalid inputs or failed verification. Exit 2 means
there were no joins to assess, an edge lacked a nearby common check,
a pair or a shift since an earlier visit exceeded tolerance, or the
campaign had an existing map warning.
Exit 0 only covers the stated tests. This separate operator check does
not change the map, the scouting score or the registration receipt.
Keep suspect boundaries out of farm decisions pending independent
inspection. Join review supports up to 4,096 distinct adjacent photo
pairs. Exceeding that limit stops the review.

### Replay the seven-strip map

Use a fresh output directory. The script generates the ideal camera
footprints from the seven-centre plan and projects 560 synthetic 640 by
480 PNGs onto a 250 by 400 m field in one visit.

```sh
bun scripts/qualify-strip-map.ts ./strip-example
# Use the manifestSha256 printed by the generator for DIGEST.
./buddy mapping:verify ./strip-example/maps "$DIGEST"
./buddy mapping:joins ./strip-example/maps "$DIGEST" field 20000
./buddy mapping:trace ./strip-example/maps "$DIGEST" field 0 0 ./corner-trace
```

Open `maps/field.png` and `corner-trace/trace.svg`. The north-west
pixel comes from image-510, source number 511. Each 5 m cell contains
100 sample centres. The script checks all 400,000 pixel colours and
requires every image to contribute. All 105,949 edges between different
sources have a common held-out check within 20 m and no pair exceeds
the 20 mm tolerance in this ideal geometry. The radius measures proximity,
not accuracy. Fixture timestamps only establish ordering. The controls,
flat terrain and coloured patches are synthetic. This tests registration
and replay, without demonstrating camera calibration, flight, crop
diagnosis or a repeat visit.

### Compare shared survey markers

Use fresh directories. The first command makes a small offline presentation.
Open `markers/inside.svg` and select **Compare**. The other two commands
generate the full synthetic campaigns for the same seven strips.

```sh
bun scripts/qualify-control-layout.ts ./markers
bun scripts/qualify-strip-map.ts ./field-only --repeat inside
bun scripts/qualify-strip-map.ts ./extended --repeat extended
```

| Per 10 ha visit | Original | Field only | Extended |
| --- | ---: | ---: | ---: |
| Distinct fitted positions | 2,240 | 322 | 312 |
| Distinct independent checks | 368 | 286 | 276 |
| Image observations | 8,520 | 5,774 | 4,592 |
| Marking at an assumed 5 seconds each | 11 h 50 min | 8 h 01 min | 6 h 23 min |

Each ideal image uses the four outer visible grid corners at least 0.5 m
inside its bounds. Separate checks sit halfway between grid lines inside
the fit. The field-only grid divides 250 × 400 m into 13 × 22 rectangles.
The extended grid divides it into 10 × 21 and adds a ring up to 25 m east
and west and 19.048 m north and south. It needs access to 70 controls and
66 checks beyond the rectangle. Neither grid accounts for terrain, crops
hiding markers, setup time or measured ground accuracy.

Both grids cover all 100,000 m² with at least six fitted views. Remove
one control in the model and every image using it becomes unavailable.
Eight field-only controls can each leave a gap of up to 349.66 m².
Orange areas show alternative losses. The extended grid retains at least
four views everywhere. In separate synthetic campaigns without images
using the southwest field corner, the field-only replay had 554 images
and 1,368 unknown half-metre pixels (342 m² by pixel centres). Extended
had 559 images and zero unknown pixels. The continuous polygon area and
sampled area differ at edges. Never discard real observations to pass review.

Independently, losing one check can leave up to five field-only or four
extended 5 m cells without a single check within 20 m of all four corners.
These loss calculations do not requalify fits, joins or repeat scouting.

With all markers available, each three-visit replay verified 1.2 million
pixel colours, checked 8,000 repeat cells and flagged one growing patch
from 100 to 400 m². Of 560 images per visit, 559 and 556 respectively
contributed winning pixels. The first maps had 93,560 and 94,670 changes
of source across neighbouring pixels, all within the 20 m reach and
20 mm agreement limits on ideal data. The generator supplies exact point
correspondences. Detecting markers in real photographs, timing the work
with growers and confirming the cause of a patch remain open in
[issue 135](https://github.com/stacksjs/drone/issues/135) and the field trials.

### Compare twelve narrower survey strips

Keep the flat 250 by 400 m rectangle, 60 m height, 60% overlaps,
0.6 m/s speed, 259 W load and 30% reserve from the seven-site model.
At twelve centres the strips are 33⅓ m wide. Each centre serves two
125 m half strips, one flight per side. In the synthetic planner all
4,096 interior samples and 128 boundary samples per half have multiple
views. The joins grow from 1,900 to 3,150 m. Each side has at least
six views before a loss. Losing one flight removes two-view support
on 158.33 to 283.33 m of joins, depending on the strip.

```sh
bun scripts/qualify-control-layout.ts ./twelve-markers --twelve
bun scripts/qualify-strip-map.ts ./twelve-inside --twelve --repeat inside
bun scripts/qualify-strip-map.ts ./twelve-outside --twelve --repeat extended
```

Open `start.svg` in either campaign directory. Both runs registered
1,440 synthetic 640 by 480 images across three visits. For each run,
1,200,000 output colours matched the generated field and the source
indices repeated across visits. Both checked all 8,000 revisit cells
and detected the same change from 100 to 400 m². The field-only run
matched all three seven-site output PNGs byte for byte.

| Per visit | Field only | Extended |
| --- | ---: | ---: |
| Image observations | 4,770 | 3,936 |
| Ground positions | 608 | 588 |
| Positions beyond the boundary | 0 | 136 |
| Photos contributing pixels | 479 | 474 |
| Adjacent source changes on the first map | 93,884 | 103,870 |

All first-map source changes had a shared check within 20 m. No pair
exceeded the 20 mm synthetic tolerance. These ideal marks do not test
camera capture, physical accuracy, image alignment in crops or pest
diagnosis. Simulator limits still block the campaign. The separate
full-resolution archive benchmark used the seven-site layout.

### Repeat one missed flight at the same launch site

```sh
bun scripts/qualify-strip-map.ts ./retry-survey --twelve --repeat inside --recover 16
```

Choose a fresh folder and one flight from 1 to 24. The last visit loses
every photo on that flight. In the example, flight 16 at site 8 uses a
pack and returns without any images. After review and a battery change,
a second simulated pass covers the same 20 locations with new capture
and trigger IDs. The original 20 triggers have null capture IDs in
`attempts.json`. This journal includes the SHA-256 of the exact campaign
input. Keep both alongside the output receipt. Only received pairs go
into registration. The fixture knows which photos failed. It cannot
detect or diagnose a camera fault in the field.

The timing model uses planned travel at nominal speed, half the fixed
16 seconds before departure and lane overhead before shooting. It adds
60 seconds after each landing, 180 seconds between packs and three
minutes between sites. A regular visit uses 24,288 seconds. The retry
adds 937 seconds. The 545-minute net window allows the resulting
24,910,420 ms between first and last photo. The script verifies that
removing the 20 replacement photos while retaining their triggers, or
shortening the permitted capture span by one millisecond below that
observed span, produces no map.

For flight 16 the three synthetic map PNGs and source-index files matched
the ordinary twelve-site replay byte for byte. This assumes identical
ideal views after the delay. Field lighting, wind, battery reserve,
operator checks and actual shutter timing remain untested. See the
[trip cost comparison](hardware.md#can-a-spare-pack-save-a-return-trip).

### Replay a growing patch over three visits

```sh
bun scripts/qualify-strip-map.ts ./three-visits --repeat
# Set DIGEST to the top-level manifestSha256, not the scouting digest.
./buddy farming:scout ./three-visits/maps "$DIGEST" 1796174479000 ./independent-scout
./buddy mapping:trace-cell ./three-visits/maps "$DIGEST" cell-1474 ./independent-cell
```

Open `three-visits/start.svg` in a browser. Select the visits in order
and follow the sample link to see baseline and latest source photographs.
Keep the SVGs and the `compare` directory together. The replay checks
1,200,000 pixel colours across 1,680 photos. It tests common ground
checks within 20 m and compares all 4,000 cells on each revisit to an
independent list of expected grid positions. The two original brown
patches remain unflagged. A new patch grows from four cells (100 m²)
to sixteen (400 m²), crossing the six-cell threshold once. The alert
asks for inspection. It cannot establish a cause or authorize treatment.

The same ideal camera stations repeat across all visits. This exercise
does not measure robustness to moving camera positions, changing sunlight,
terrain, wind, or crop development. Measure the actual corrected frame
sizes, field accuracy and Pi processing time before setting a price.

### Measure photo storage with published crop imagery

Use the pinned [WeedsGalore dataset](https://doidata.gfz.de/weedsgalore_e_celikkan_2024/)
by Celikkan et al. ([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
The generator checks the archive digest and reads all 156 images.
It takes the middle 480 rows of each 600-pixel-wide RGB image, converts
the planes to eight bits and uses the corrected-still PNG encoder with
opaque alpha. These are 600 by 480 crops. The Pi preview is 640 by 480.
The invented control points, trigger times and tiling only test storage.
Do not interpret the result as a map of an actual field.

```sh
bun scripts/benchmark-photo-storage.ts "$archive" ./storage-input
./buddy mapping:register ./storage-input/route.json ./storage-input/campaign.json ./storage-map
# Set DIGEST to the manifestSha256 printed by registration.
./buddy mapping:verify ./storage-map "$DIGEST"
```

The PNGs totaled 111,435,266 bytes, ranging from 636,540 to 765,024
bytes. Their mean was 714,329 bytes. The previous 64 MiB limit rejected
this set. The Mac ARM64 CLI registered the set in 2.36 seconds with
123.6 MiB peak resident memory and verified 163 files in 1.46 seconds.
The output grid was only 39 by 36 samples. These timings do not predict
performance on a Pi or a full 10 ha grid.

At the measured mean, 560 frames would take about 381 MiB and 1,680
about 1.12 GiB for the PNGs alone. Budget space for **both** the input
and its independent archive copy, plus the raw captures, maps, reports
and free space for the operating system. Measure local imagery first.

Keep the source directory stationary throughout registration. Version 2
retains file sizes and digests instead of a second in-memory photo set.
It reopens each regular file, copies it through a 128 KiB buffer, checks
its length and digest, and syncs each output before publishing the
manifest. A failed copy can leave an incomplete directory. A missing
completion manifest means the directory is unusable. Retain the input,
resolve the failure and retry in a fresh destination. Verification still
replays the entire survey. A cell trace then reloads only winning photos,
checks their hashes again and limits the selected originals to 64 MiB.

### Inspect a scouting cell across two visits

Use the cell ID from the operator's scouting report. This command
replays the registered campaign against the original receipt, including
the intermediate visits. It displays the baseline and the latest visit.
The first and last must both exist. Keep this material off the blind
scout's device.

```sh
./buddy mapping:trace-cell "$trial/maps" "$digest" cell-42 "$trial/inspection"
```

Open `inspection/cell.svg` in a browser. Select an observed color to see
the complete source photo. Keep the `images/` folder beside the SVG.
For the registration fixture, nine samples on each visit come from two
photos per visit. The first and last visits each have nine green samples.
A green sample can represent crop, weeds or other vegetation.

Run `bun scripts/qualify-cell-review.ts` from the checkout to regenerate
ten reviews. It opens the exports offline at desktop and phone
widths, checks the labels for dimming, uneven light, isolated colour changes, unchanged stripes, removal, repeated samples
and overlapping photos, checks both weighted means on the maize image,
and follows links to the original images.

Registered field and fence sampling reuse the validated PNG scanlines.
The reader reverses the five PNG filters in place and preserves RGB or
RGBA channel order. This avoids inflating a second full raster and keeps
the original files intact for replay. The [companion memory test](farm-companion.md#measure-companion-memory)
compares full-resolution runs.

The preview shows unmodified center colors even when the screen withholds
the cell. Gold outlines mark repeated or clipped source pixels. Missing
samples have no photo link. **Nearby excess green** is the mean of
`2G - R - B` at four quarter-pitch offsets per center in the winning
photo. **Weighted excess green** uses the same points with bilinear
interpolation. **Fine grid excess green** uses the sixteen smaller squares
around each center. **Staggered excess green** moves the sampling points
with the row and column to check for repeating patterns.
A measurement is unavailable when its readings or the
centers lack usable support. A [decline that is too small](#check-the-colour-behind-an-apparent-loss) in any
measurement cannot corroborate an apparent
loss. A withheld visit has a null green count. These are sample checks
only. They do not establish a pest, a cause of change or a treatment.

Use `samples.csv` for the winning capture ID, zero-based map and source
pixel addresses, observed RGB, view count and sample status. The
`lossWithheld` column reports the separate color gate. See
`manifest.json` for the registration receipt, source photo hashes,
threshold, cell center in UTM metres and file hashes. For a marked source
pixel use the command below with the visit, column and row from the CSV.

Exit 2 keeps the result when either displayed visit has unknown cover or
the registered survey has gaps, repeated samples or withheld losses,
including elsewhere in the survey. Exit 1 means the operation failed.
An exit of zero cannot establish crop health, verified photo provenance
or agreement with the grower. This check does not replace the age,
alignment and coverage gates in `farming:scout`.

### Trace a map pixel to the original photograph

Use the original receipt and the visit ID from the survey. Count columns
from the left and rows from the top of the registered raster, starting
at zero. Use raster pixels, even when the viewer is zoomed.

```sh
./buddy mapping:trace "$trial/maps" "$digest" visit-2 19 10 "$trial/trace"
```

Open `trace.svg` offline. The rings mark the map pixel and the selected
source pixel. In this synthetic example two photos cover the location.
The selected image is `images/frame-2-0.png` at column 80, row 47.
The map location is the centre of `cell-42`. To check a different cell,
divide the numeric cell ID by the route width. The remainder is the
cell column and the whole quotient is the cell row. Multiply each by
`samplesPerSide` and add the desired offset within the cell.

The command verifies the entire survey before writing. The trace
manifest includes the original receipt, sample ID, UTM pixel centre,
source timestamp, trigger ID, photo digest and preview digest. A gap
has zero views and a null photo. Exit 2 indicates a gap anywhere in
the survey, even if this pixel has a source. Exit 1 indicates failure.
One pixel cannot establish the condition of a whole cell or the cause
of a change. Keep the trace private. It embeds the complete map and
selected photograph and can bias a blind ground check.

### Verify before scouting

Keep an unmodified survey in a private directory with no concurrent
writers. Use a copy for GIS work because tools can add sidecar files.
`mapping:verify` replays the registration from the saved photos and
controls, compares the complete manifest with the original digest and
checks every file. Unknown files, symbolic links, missing data and byte changes
fail verification. Exit 2 preserves genuine coverage gaps. The digest
checks consistency with a trusted receipt. It cannot authenticate who
created it or establish that the declared controls were surveyed.

`farming:scout` repeats verification itself, screens the regenerated
history in memory and saves the receipt in `registration.json` with
the inspection files. It accepts the same optional `--review` decisions
as `farming:pests`. Exit 2 also covers incomplete screening. Use
`farming:pests` for separate route and history inputs without photo
verification. For a new portable registration with a different software version,
reprocess using
`maps/route.json` and `maps/images/campaign.json` in another new directory.
One visit supports mapping. Scouting requires at least two visits, and
a growth crossing requires at least two revisits after the baseline.

Both portable profiles allow 64 visits. Version 1 allows 64 frames per visit,
256 total, 64 million decoded pixels, 64 MiB of input PNGs and 2 MiB of campaign JSON.
Version 2 allows 640 frames per visit, 1,920 total, 576 million
decoded pixels and 6 MiB of campaign JSON. Its photo archive can contain
up to 2,304 entries. Up to 2 GiB of original PNGs across all visits
are copied separately from the 128 MiB map and manifest budget.
Version 2 limits projection work to each control polygon's bounding
box padded by one raster pixel and clipped to the map. The same polygon
test and winner order apply. Both allow 16 million pixels per frame
and 32 MiB per PNG. The route is limited to 32 KiB. Output is limited to 500,000 pixels per
visit, 2.5 million total, 32 million pixel-to-frame comparisons and the
[scouting history bounds](agriculture.md#image-and-timing-contract).

#### When scouting stops

Exit 1 from `farming:scout` reports the operation and a short reason on
standard error. For example, `[publication/ENOSPC]` means the filesystem
reported insufficient space while writing the review. Keep any partial
directory separate. Choose a fresh destination once the problem is fixed.

| Operation | What to check |
| --- | --- |
| assessment-time | Timestamp syntax in milliseconds |
| review-input | Read access to the optional decisions file |
| map-replay | Original receipt, retained photos, map files and `mapping:verify` result |
| assessment | Survey history, assessment time and decisions |
| publication | Destination, disk space and sync support |
| receipt-output | The review was already written. Inspect the saved manifest and check the output pipe before planning another run. |

The diagnostic omits farm paths and raw exceptions. A category alone cannot
identify which input failed. Exit 2 still returns a review. Inspect the
coverage, timing, alignment and sample support before using the result.

## Plan and geometric contract

A version 1 configuration declares an unclosed simple polygon and optional disjoint holes in
fixed LOCAL_NED north/east metres, a WGS84 ellipsoidal origin, body altitude above a declared terrain
plane, camera calibration and held-out validation points, front/side overlap, maximum ground sample
distance, heading, speed, shutter timing and power/reserve. The planner clips alternating transects
against concave boundaries and holes. Crosshatch adds a second sweep at heading+90 degrees.

The terrain plane is `D=d0+gradientNorth*N+gradientEast*E`, with gradient magnitude at most 0.1.
Body lane altitude follows this plane at the requested AGL. The camera looks straight down.
Its optical right, down and forward axes rotate into body forward, right and down axes.
The default optical center is 4 cm below
the body, so body AGL 1.5 m gives camera AGL 1.46 m. Down is positive; ellipsoid height is never AGL or MSL.
Exact fixed-NED/ECEF/WGS84 conversion is used for exported optical-center positions.

Camera geometry shares the Brown5 inverse, explicit crop/scale and held-out validation used by
calibrated target vision. The planner uses a conservative central square and analytic lens derivative
and terrain bounds to constrain GSD and overlap. A crop is applied once. The nadir mounting, image
mode and calibrated depth envelope must be compatible. Unknown fields, unsupported topology,
folding lenses, impossible trigger cadence, excessive GSD and insufficient reserve are rejected.

### Plan with an offset camera

Use the calibrated optical center relative to the body reference in metres, in forward,
right, down order. The image center must point down. Rotation about that axis is allowed.
For a pure yaw of angle a, use the unit quaternion [cos(a/2), 0, 0, sin(a/2)] at full
precision. The synthetic example puts the lens 105.5 mm forward and 60 mm down with the
image width along the body. These are illustrative dimensions. The manufacturer drawing
does not establish the body reference, actual lens position or unobstructed field of view.
Measure the assembled mount and acquire independent validation points for the chosen
focus, crop and mode before relying on any real calibration.

```sh
trial=$(mktemp -d)
./buddy mapping:plan --config examples/survey-offset.json
./buddy mapping:simulate --config examples/survey-offset.json --output "$trial/collection"
```

The 1.6 m square fixture produces six lanes at 1.5 m body AGL. The estimate of 42
photos uses the planned spacing. The simulator captured 48 images because it requests
the next image at 80% of that distance, subject to the minimum shutter interval.
Inspect the observed gap and coverage report. The raster
is synthetic and only 96 by 72 pixels. No physical survey precision is implied.

For horizontal lever length L, slope magnitude s and vertical separation h from the
terrain directly under the body to the lens, terrain under the lens can vary by sL.
The planner includes both extremes in its depth checks. For certified optical radius R,
a ground point at radius r from the body is at most r + L horizontally from the lens
and at least h - sr below it. Requiring r + L ≤ R(h - sr) gives a body-centered disc
of radius (Rh - L)/(1 + Rs). The square inside that disc determines spacing for any
mounting yaw. Planning fails if the radius is nonpositive. Actual capture projection
uses the rotated lever once, including when computing exported camera positions.

AOI holes clip imaging lanes. They are not no-fly regions. Connectors can cross holes and complete
image footprints can extend outside the AOI. The owned mission validates every endpoint and straight
connector inside its convex fence. It does not implement obstacle avoidance for this collection run.

Planning limits are 128 total vertices, eight holes and 128 lanes. Execution compiles only plans that
fit the existing 32-task, 120-second quad mission budget and its 12 m radius and 5 m altitude fixture fence.
It rejects unsupported plans before flight simulation rather than silently dropping lanes. The
physics world is fixed at origin 0,0,100; arbitrary valid origins remain available for planning and
coordinate conversion. Terrain is a declared optical surface; the existing flat ground contact model
still owns launch and landing. This is not a general DEM or terrain collision simulation.
Use the [terrain check](#check-a-survey-against-real-terrain) to compare a plan with real elevation data.

## Runtime and exposure provenance

Every collection uses the existing raw wire-like IMU/GNSS feed, owned estimator, versioned mission,
multirotor controls, authority leases and separately ticking modeled board watchdog. The explicit
fixture operator arms and engages; the mapping policy cannot arm. Optional mission speed is bounded
to 0.05..0.6 m/s and recorded in the plan for exact decision replay. Older plans preserve 0.6 m/s.
Launch and landing deadlines cover their commanded distance divided by speed plus two seconds for
tracking and settling. The optional [ground contact budget](#rehearse-a-640-by-480-survey)
adds the required contact dwell to landing. A vertical task needing more than the existing 20-second limit is rejected
before execution. Owned collection requires synthetic calibration and clock uncertainty at most 5 ms;
the generic planner retains its separate calibration capabilities.

Camera triggering uses current estimated travel, a minimum shutter interval and active imaging-lane
scope. One request is pending at a time. A scoped ACK must arrive within 80 ms; no ambiguous shutter
is retried. Accepted records retain request, exposure and ACK times, session/sequence/reference,
calibration ID, pixel dimensions and actual rendered RGBA data. The shutter setting is declared in
microseconds and the timestamp is a synthetic exposure midpoint on the fixture monotonic clock.
There is no UTC conversion or measured hardware synchronization claim.

The deterministic `ned-checker-landmarks` renderer, version 1, has no random seed. It traces calibrated
pixel-center rays against a textured ground plane with fixed red and blue landmarks. Only rendering
consumes plant truth. Geotags use the owned estimator with qualified raw-gyro capture-time prediction,
calibrated lever arm and an explicit initial-simulation-north assumption. The estimator does not
observe absolute heading. Declared attitude uncertainty includes the fixture drift assumption and
35 rad/s times clock error, using the qualified raw-gyro ceiling. Optical-center position uncertainty
sums estimated body covariance sigma, mount translation sigma, speed times clock error, and lever
length times attitude uncertainty. These are retained bounds, not calibrated field accuracy.

Camera loss, mismatched ACKs, raw IMU/position loss and manual takeover stop collection. Healthy data
returning does not restart it. Cancellation and faults release modeled thrust; this is not an
emergency landing. A truncated run is incomplete even when its modeled board is neutral. Normal
completion requires the owned landing task to finish. Scope/metadata checks cannot authenticate an
unsigned recording against an editor who consistently replaces all inputs.

### Compare shutter timing

On `/mapping`, select **Synthetic shutter** and run the same scenario
with the instantaneous, global and rolling options. Each change clears
the old recording. During playback the image preview uses the most
recent acknowledged raster at the selected time. The rolling example
uses a fictional 12 ms first-to-last row delay. The following commands
export all three runs for comparison.

```sh
study=$(mktemp -d)
./buddy mapping:simulate --output "$study/midpoint"
./buddy mapping:simulate --readout-us 0 --output "$study/global"
./buddy mapping:simulate --readout-us 12000 --output "$study/rolling"
```

Omitting the option preserves version 1 and its instantaneous midpoint.
Specifying zero integrates the declared exposure simultaneously for all
rows. A positive integer in microseconds offsets successive output rows
from top to bottom. The distinction between first and last row exposure
times is described in [Basler's timing note](https://docs.baslerweb.com/knowledge/exposure-end-event-on-ace-and-ace-2-rolling-shutter-cameras).
The example timing does not represent a specific sensor.

Version 2 uses nine equally weighted midpoint samples of each row's
exposure. For output row y of height H, its midpoint offset from frame
time is `readoutUs * (y / (H - 1) - 0.5)`. The virtual shutter request
indexes the frame midpoint, so the reconstruction samples both sides
of that instant. This is a synthetic rendering convention. The elapsed
time from the start of the first exposure to the end of the last cannot
exceed the minimum trigger interval or 40 ms. The latter keeps the final
sample window within the 20 ms modeled acknowledgement delay.

For each sample, advance the body at constant LOCAL_NED velocity and
constant body angular rate from the simulated state at the frame midpoint.
Rotate the optical lever arm and calibrated ray at that sample, intersect
the terrain plane and average the synthetic scene channel values. The
model excludes acceleration during the window, radiometric response,
sensor noise, lens blur, mechanical vibration and crop movement. Fast
motion can exceed the resolution of this fixed sampling scheme.

Compare `manifest.json` and `quality.json` under `renderer` and the
per-image `readoutUs` and `exposureTimeUs`. Version 2 requires matching
timing on each photo and rejects overlapping or prematurely acknowledged
windows. The geotags, footprint estimates and pose uncertainty still refer
to the frame midpoint. Coverage can look complete even when imagery
is unsuitable for matching. The translation metric uses planned GSD
and excludes rotation. Neither a small value nor the simulated pixels
establish sharpness or positional accuracy for a farm camera.

## Dataset and quality report

A fresh private output directory contains:

```text
images/photo-0001.png
images/...
geo.txt
quality.json
README.txt
manifest.json
```

The exporter checks bounded memory, unique identities, raster/metadata consistency, calibration,
pose/lever/geodetic transforms, capture/ACK timing and trace decisions before IO. It writes images
using the `ts-images` PNG codec and hashes the encoded bytes. Every exclusive image and metadata file
receives an fsync barrier, followed by image/root/parent directory barriers. A synced pending manifest
then receives the exclusive `manifest.json` hard link, and the root directory is synced before return.
Existing directories are never overwritten. A partial directory without a complete manifest is not
a complete export. Parent directories must be operator-controlled. Local hard links and directory
fsync are required; storage hardware power-loss durability has not been tested.

ODM expects an `images/` directory and accepts PNG inputs. `geo.txt` begins with `EPSG:4326`; rows are
`filename longitude latitude ellipsoidHeight`. The manifest separately declares the horizontal CRS,
longitude/latitude ordering, metre units and WGS84 ellipsoid height datum. AGL and MSL are never
substituted for ellipsoidal Z. See the [ODM geo format](https://docs.opendronemap.org/geo/) and
[PNG input extension support](https://github.com/OpenDroneMap/ODM/blob/77439b1f45ceb4775b826f900916c64f03736331/opendm/context.py).
This is format interoperability, not an executed ODM reconstruction campaign.

Full native Brown5/crop/mount calibration remains in the manifest. An ODM camera override is not
emitted because camera identity and conversion need a tested importer. RTK, PPK and GCP status is
explicitly unavailable for every image. No GCP file, fixed solution or carrier-phase observations are
fabricated. Actual GCP export needs independently surveyed coordinates and corresponding image pixels
in a common vertical datum. Geoid conversion and correction processing are not implemented.

The report distinguishes planned coverage/GSD/overlap/endurance from observed captures, timing,
spacing and sampled estimated-footprint coverage. Coverage is a bounded grid estimate of four-corner
footprints, with sampling and distorted-boundary limitations. Collection completeness is not
reconstruction quality, stockpile accuracy, an orthomosaic, or a point cloud. Mission completion can
coexist with quality warnings or an incomplete image dataset.

## Check an elevation map against held-out points

Use this after an external tool has produced an elevation grid. The command
samples the existing grid directly. It cannot reconstruct a map from photos,
estimate horizontal accuracy or decide where to irrigate.

```sh
./buddy mapping:checkpoints examples/field-map/field.asc examples/field-map/metadata.json examples/field-map/checkpoints.json --format asc
```

The same arguments work with the compiled `drone` executable. The fictional
[grid](../examples/field-map/field.asc) contains two rows, north first. The
four map heights are 8, 6, -2 and 3 metres in checkpoint order. Subtracting
the [reference heights](../examples/field-map/checkpoints.json) gives +0.125,
-0.125, 0 and -0.0625 metres. The signed mean is -0.015625 m and the root
mean square error is 0.09375 m. These values test the calculation only.

### Prepare a private comparison

1. Before making the map, agree on a vertical tolerance and reserve a set of
   surveyed points. Keep these points out of control, fitting and tuning.
   Check that the surveyed feature and the mapped surface describe the same
   ground and period. Keep field notes, survey method and land cover alongside
   the files. See [USGS checkpoint guidance](https://www.usgs.gov/ngp-standards-and-specifications/lidar-base-specification-data-processing-and-handling-requirements)
   for the independence principle. This command does not certify conformance.
2. Use the [existing grid profiles](volumes.md) for corner-origin ASCII
   (`--format asc`) or the supported GeoTIFF (`--format geotiff`). Supply
   [surface metadata](../examples/field-map/metadata.json) for ASCII or the
   full wrapped GeoTIFF declaration. Include the grid SHA-256, declared ground
   classification and matching report ID. For operator-imported maps, identify
   both external acquisition and reconstruction sources.
3. Prepare the checkpoint JSON using the example layout. Set `metadataSha256`
   to the digest of the exact sidecar bytes from `shasum -a 256 metadata.json`.
   Supply the survey's own full reference, including epoch and vertical datum.
   A mismatch stops the comparison. Positions are east, north and elevation
   **up** in metres. No vehicle NED, reprojection or datum conversion applies.
4. Use `declared-held-out` only for points excluded from map creation. Use
   `operator-declared-survey` for field evidence and `synthetic` for examples.
   Give each point a unique opaque ID and position. Include nonnegative
   horizontal and vertical measurement bounds in metres. A zero means an
   asserted zero bound. Do not enter zero for an unknown measurement.
   Limits are 4,096 points, 1 MiB of checkpoint JSON, 32 KiB of metadata
   and 8 MiB of grid data.

### Read the result

Rows use zero-based checkpoint order. A positive residual means the grid
is higher than the survey. A position outside the grid, a horizontal bound
touching a cell edge, or a missing elevation produces `outside`, `ambiguous`
or `nodata`. These rows have null residuals. No interpolation or filling
occurs. If no points remain, all three summary statistics are null.

For each measured point, the command compares the absolute residual plus
and minus the survey's vertical bound with the agreed tolerance. The result
is `within` when the upper end is at most the tolerance, `exceeds` when
the lower end is greater, and `uncertain` otherwise. This uses checkpoint
uncertainty only. Map bias, registration, sampling and terrain variation
remain part of the observed differences. All measured residuals contribute
to the summary, including failures.

Exit 0 means every supplied point was within tolerance. Exit 2 returns the
report with at least one unresolved or excessive difference. Exit 1 indicates
invalid input or an I/O failure. Retain the JSON and all three original files
privately. Hashes detect changes. Independence and physical accuracy remain
unverified.

## Check a survey against real terrain

The planner assumes the ground is one flat plane, which can be tilted. Before flying a real site,
check the planned survey against an elevation grid of it:

```sh
site=examples/survey-terrain
./buddy mapping:check-terrain $site/surface.asc $site/metadata.json $site/request.json --format asc --config examples/survey-farm.json --sorties
```

This fictional site returns **exit 2**. The ground rises 2% to the east and one 7 m tree stands on the
field. The survey flies 12 m up, so eight lanes pass 4.9 m above the tree, less than the 5.5 m asked
for. Raising the survey by 0.64 m would clear it and still meet the image detail limit.

Use the survey JSON from `mapping:plan`, with `--field` and `--sorties` if you plan with them. The grid
needs a WGS84 UTM reference and the metadata file described for
[elevation checkpoints](#check-an-elevation-map-against-held-out-points). Use `--format geotiff` for the
supported GeoTIFF profile. Set these in the request:

- `surface`: `highest-object` if trees and buildings are in the grid, `bare-ground` if they were
  removed. A bare-ground grid can only ever give `ground-only`, never `clear`.
- `clearanceM`: height to keep above everything in the grid.
- `horizontalM`: half the aircraft's width plus the horizontal errors of the aircraft and the grid.
- `verticalM`: the combined height error. It is added to the clearance.
- `launchReliefM`: how far anything beside the launch point may rise above it.
- `minimumOverlap`: the least `front` and `side` overlap, and the `share` of lane positions that must
  keep both. Overlap is judged at the highest object in view, so a few trees need a share below 1.

What the result tells you:

- **Exit 0**, `clear`: every leg keeps its height, and image detail and overlap meet the request.
- **Exit 2**, with the reasons listed. `blocked` means something is too close, too coarse or too
  sparse. `unknown` means part of the route or a photo falls on missing or uncovered cells.
- **Exit 1**: unusable input, including a grid that does not match the hash in its metadata.
- `legs`: every lane and connector of every flight, with its lowest point in UTM and WGS84.
- `raise`: how much higher the survey must fly to clear every leg, and the image detail that leaves.
- `suggestedGradient`: the ground slope through the launch point that best fits the grid. Put it in the
  survey's `terrain.gradient` when `usable` is true, then plan and check again.

Heights are relative to the grid's own value at the launch point, so its vertical datum need not match
the aircraft's. The search covers a square at least as wide as `horizontalM` plus a cell, so it can
report less room than there is, but not more, within the declared errors. The climb and descent over
home are covered by the launch check.

The check cannot see wires, moving things, anything newer than the grid or anything thinner than a
cell. It does not verify the grid's accuracy, plan a way around an obstacle or approve a flight.

## Locate low spots for a field walk

Use an existing ground elevation grid to find places where the land rises on
the way to the grid edge. A low spot can guide a visit after rain. The result
cannot tell whether water is present, whether a crop needs irrigation or how
much water to apply.

```sh
review_dir=$(mktemp -d)
./buddy mapping:depressions examples/terrain/field.asc examples/terrain/metadata.json examples/terrain/checkpoints.json --format asc --map "$review_dir/terrain.svg"
```

This fictional example deliberately returns **exit 2** and a partial map.
Open `terrain.svg` in a browser. The west hollow contains six low cells.
Each is 2 m by 2 m, covering 24 m² together. The lowest elevation is 8 m
and the lowest escape route reaches 9 m. That gives a maximum depth of
1 m to the spill level. In the east hollow, the grey cell has no elevation.
Eight amber cells around it need more data.

Use the same three private inputs and reference requirements as
[the checkpoint comparison](#check-an-elevation-map-against-held-out-points).
Supply `--format geotiff` for the supported GeoTIFF profile. Keep the grid,
metadata, surveyed points, JSON and map together. The compiled `drone`
command uses the same arguments. The optional `--map` path must be unused.
The report includes the SVG digest when a map was written.

- **Exit 0** means the grid calculation completed. Both grid dimensions must
  be at least three cells. Every supplied checkpoint must be within tolerance.
- **Exit 2** with `checkpoint-review` returns checkpoint details and no terrain
  or SVG. With `partial`, the terrain contains missing or unresolved cells.
- **Exit 1** means invalid input or an I/O error. Discard any incomplete output.

The grid uses north-first rows and west-first columns, matching the source.
Blue cells have a positive depth to the spill level. Darker blue marks depths
greater than half the maximum resolved depth. The JSON `depthRowsM` holds
metres, `null` for missing elevations and `"unresolved"` for uncertain paths.
Where the map has room, labels show rounded depths. Use the JSON for full
precision. For a zero-based row and column, the centre lies at
`westM + (column + 0.5) * cellSizeM` east and
`southM + (height - row - 0.5) * cellSizeM` north.

The calculation uses [Priority-Flood](https://arxiv.org/abs/1511.04463)
with four neighbours sharing an edge. The perimeter is an open outlet.
Each cell's spill level is the lowest possible maximum elevation on a path
to an outlet. Subtracting the original elevation gives the modelled depth.
The source elevations remain unchanged. Missing cells act first as free
outlets and then as barriers. If the spill levels disagree or the cell
cannot reach the perimeter with barriers, the depth stays unresolved.
Area and maximum depth cover resolved cells only. Both are unknown when
no interior cell is resolved.

This model assumes an impermeable surface. It omits soil infiltration,
rainfall, pipes, culverts, ditches below cell resolution and water outside
the grid. A clipped edge can hide a hollow. Include surrounding terrain,
inspect missing areas and check the actual outlets on the ground. The
calculation does not propagate measurement uncertainty through the grid.
Passing sampled checkpoints cannot validate each cell or drainage path.

## Check external reconstruction with COLMAP

The collection report measures capture coverage. Test whether the exported
pixels can support a map separately. This optional offline experiment uses
Bun 1.4.4, [Debian COLMAP 3.10-2](https://packages.debian.org/trixie/colmap)
and the SQLite CLI on Linux ARM64. Use a new private directory. Keep stderr
for the external engine logs.

```sh
bun scripts/benchmark-survey-colmap.ts "$HOME/survey-study" 2>colmap.log
```

With a separate Linux test machine, bundle the same entry point with
`bun build scripts/benchmark-survey-colmap.ts --target=bun --outfile /tmp/study.js`
and run `bun study.js "$HOME/survey-study"` there. No external engine
is needed on the aircraft. Read `summary.json` only after successful exit.
Success means the experiment ran. It sets no survey acceptance threshold.

Each resolution directory contains a fresh nominal `collection` with 32
PNGs and the original manifest, the feature database, a `free` model directory,
the `known` text input and four `fixed-*` outputs. The rendered scene has
a repeated checker pattern, a sinusoidal colour variation and two coloured
marks. The second pass triples the output dimensions and validation pixel
coordinates, keeping the same field of view. Both use instantaneous exposures.

1. **Free reconstruction.** The CPU matcher uses calibrated OPENCV intrinsics
   and all image pairs. The mapper receives no poses. A free model can have
   arbitrary origin, rotation and scale. For every ordered pair of registered
   cameras in each model, compare the direction to the second camera in the
   first camera's axes against the exported estimate. Even a model with
   two frames can be checked this way. It cannot establish a field-scale map.
2. **Fixed poses.** Follow the [known-pose workflow](https://colmap.github.io/faq.html#reconstruct-sparse-dense-model-from-known-camera-poses).
   Match database IDs by filename. Invert the composed body and optical
   rotation and use the lever-arm-corrected centre in `t = -R C` per the
   [COLMAP text format](https://colmap.github.io/format.html). Check that
   all poses survive triangulation. Use distinct image IDs in the point
   tracks to measure participation. A point on this synthetic plane has
   LOCAL_NED down equal to zero. Absolute down error measures vertical
   displacement only. A point in the wrong row can still have zero error.

### Flat survey results

On December 18, 2026, two isolated ARM64 runs produced identical summaries.
The exported PNGs also matched the corresponding Buddy outputs on macOS.
The free mapper registered only two of 32 frames at each size. The maximum
pair bearing errors were 41.13° and 5.37° respectively. An earlier run
registered three at the larger size. Expect variation in matching.

All 32 images contributed tracks with supplied poses. Each row below sets
both minimum triangulation and filter angles. The final column counts
points that missed the plane by more than 10 cm despite a reported
reprojection error under one pixel.

| Output | Angle | Points | 95th percentile absolute down error | Maximum | Over 10 cm | Also under 1 px |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 96 × 72 | 1.5° | 448 | 13.923 m | 43.383 m | 108 | 64 |
| 96 × 72 | 5° | 386 | 0.059 m | 8.425 m | 16 | 14 |
| 96 × 72 | 10° | 321 | 0.557 m | 4.152 m | 20 | 14 |
| 96 × 72 | 20° | 206 | 0.557 m | 1.234 m | 12 | 8 |
| 288 × 216 | 1.5° | 440 | 13.102 m | 41.135 m | 110 | 12 |
| 288 × 216 | 5° | 373 | 0.032 m | 7.804 m | 13 | 1 |
| 288 × 216 | 10° | 307 | 0.076 m | 6.156 m | 14 | 2 |
| 288 × 216 | 20° | 218 | 0.027 m | 1.215 m | 10 | 2 |

The angle sweep changes the set of retained points. No setting here
qualifies a terrain surface. Keep these results out of drainage, irrigation
and volume calculations. This checks sparse reconstruction from synthetic
pixels and estimated poses. It does not exercise ODM, geographic alignment,
orthomosaic production, real camera calibration or independent ground control.

## Check one photo alignment with reserved targets

Run the local example with Buddy or replace `./buddy` with the installed `drone` executable.

```sh
./buddy mapping:photo-checks examples/photo-checks/cameras.txt examples/photo-checks/images.txt examples/photo-checks/survey.json
```

The example deliberately exits 2. Post 6 misses elevation by 12 cm even
though the two check points together have an elevation RMSE of 8.49 cm.
Inspect each residual before using an alignment. A positive residual means
the prediction is east, north or above the surveyed value on that axis.

1. Before reconstruction, reserve independent check locations. Keep their
   surveyed positions out of camera optimization and control fitting. Choose
   limits for the intended measurement before inspecting errors.
2. Export the [COLMAP text model](https://colmap.github.io/format.html)
   with one shared SIMPLE_RADIAL camera and 3 to 4096 registered images.
   Keep both lines per image. Only poses are used. The feature lists and
   original pixels are not verified. Use unique flat ASCII filenames.
3. Copy the example JSON, set evidence to `operator-imported`, fill in the
   horizontal and vertical reference in metres and enter the lowercase
   SHA-256 hashes of the exact files from `shasum -a 256 cameras.txt images.txt`.
   Maximum sizes for camera, image and survey files are 64 KiB, 16 MiB and
   1 MiB respectively. Keep the inputs and reports private.
4. Supply at least three noncollinear `control` targets and one `check`
   (128 total maximum). Give each a unique ID, surveyed east, north and up
   coordinates and marks in 3 to 64 distinct registered photos. Use original
   pixel coordinates from the top left, x right and y down. Do not reuse marks.
5. Compare `controlFit` and `heldOut` separately. Only control targets
   determine the common translation, rotation and scale. Any horizontal
   distance, absolute elevation error or maximum mark reprojection error
   above its limit produces `exceeds` and exit 2. Exit 0 means all values
   were within limits. Exit 1 indicates a failed check without a valid report.

The declaration of independence cannot prove how the inputs were made.
This tests sparse model alignment. Finished maps, terrain and physical
accuracy still need separate measurements.

On the two Helenenschacht runs below, using targets 1, 2 and 5 for control
and reserving 3 and 4 together gave horizontal RMSE of 7.35 and 7.42 cm
and elevation RMSE of 10.75 and 11.06 cm. Against illustrative limits
of 10 cm per axis group and 12 pixels per mark, both runs exceeded the
horizontal limit at target 3 (10.04 and 10.11 cm) and the elevation limit
at target 4 (13.78 and 14.35 cm). These are repeat reconstructions of
the same photos with published coordinates treated as local metres.
The prior leave-one-out results were known when selecting this demonstration.

## Check real photos against five surveyed targets

The [Helenenschacht survey](https://github.com/OpenDroneMap/odm_data_helenenschacht/tree/eece33e9ece2ff358a7bdc02e1db6f67925e00c4)
has 176 Autel Evo II Pro RTK images of a forest roadway. The authors report
using an Emlid Reach RS2 with NTRIP for ground measurements. The benchmark
uses all 35 photos with published marks. Keep this [GPL-3.0 dataset](https://github.com/OpenDroneMap/odm_data_helenenschacht/blob/eece33e9ece2ff358a7bdc02e1db6f67925e00c4/LICENSE)
separate from field returns and partner packages. Photos, logs and model
files may expose coordinates. Use a private directory with room for two
copies of the photos (about 474 MiB each), database and reconstruction.

Use Bun 1.4.4 and Debian COLMAP 3.10-2. From the Drone checkout, supply a
checkout of the pinned dataset or fetch just the inputs as follows.

```sh
set -eu
work=$(mktemp -d)
base=https://raw.githubusercontent.com/OpenDroneMap/odm_data_helenenschacht/eece33e9ece2ff358a7bdc02e1db6f67925e00c4
mkdir -p "$work/source/GCP" "$work/source/images"
for file in LICENSE README.md GCP/gcp_list.txt GCP/latlon-easting_northing.csv
do
  curl -fsSL "$base/$file" -o "$work/source/$file"
done
for id in 006 023 024 028 029 030 038 039 040 042 043 045 046 054 055 056 060 061 \
          094 097 104 105 106 108 109 117 118 119 120 131 134 142 143 145 146
do
  file=images/MAX_0$id.JPG
  curl -fsSL "$base/$file" -o "$work/source/$file"
done
bun scripts/benchmark-helenenschacht.ts "$work/source" "$work/output" 2>"$work/engine.log"
```

The script checks both table digests and the sorted inventory of image
SHA-256 hashes. It runs CPU feature extraction with a 2048 pixel limit,
exhaustive matching and incremental mapping. COLMAP reads photo metadata
including focal length and GPS. The script supplies no ground coordinates,
mark positions or external RTK corrections to the mapper. It requires one
connected model with all 35 photos registered and a shared
[SIMPLE_RADIAL camera](https://colmap.github.io/cameras.html).

For each target, invert the fitted lens at each of seven original image
marks. Transform the rays into model coordinates and find their closest
common point by least squares. Fit a rotation, translation and uniform
scale to four targets using their published easting, northing and
elevation in metres. Predict the fifth from its rays alone. Repeat for
each target. The target's photos still participate in reconstruction.
Only its surveyed position is withheld from that fold's alignment.

Each successful run also writes `offsets.json` with just the two reserved
IDs, horizontal distances and signed height errors from the fixed split.
The [partner exercise](farm-companion.md#present-the-offline-tour) uses
the two original runs in order, stored as an array in
`resources/functions/drone/agriculture/demo-alignment.json`. Compare new
measurements separately since reconstruction can vary between runs.

Read `checks.json` after successful exit. Each signed residual is predicted
minus published, with positive up. The horizontal error combines east and
north. The separate pixel errors measure consistency of the marked rays
with their triangulated point. They cannot certify ground accuracy.

### Helenenschacht results

Two network-isolated Linux ARM64 runs on December 18, 2026 registered
all 35 images. An initial engine run produced 8,192 points with 6.36 cm
horizontal and 13.37 cm elevation RMSE. The bundled benchmark produced
8,160 points with 6.42 cm horizontal and 13.72 cm elevation RMSE.
The following values are from the bundled run. Slight differences in
matching and reconstruction are possible between runs.

| Withheld target | Horizontal error (cm) | Elevation error (cm) | Mark RMS (px) |
| --- | ---: | ---: | ---: |
| 1 | 3.59 | +20.26 | 5.39 |
| 2 | 5.36 | -5.52 | 6.24 |
| 3 | 10.88 | -10.40 | 4.53 |
| 4 | 6.48 | +19.13 | 4.77 |
| 5 | 2.11 | -5.12 | 5.17 |

There are five checks on a single flight, with overlapping control sets.
The seven marks on each target are repeated observations. An independent
SVD calculation on the same triangulated points agreed with the alignment
residuals within 0.000001 m. That cross-check tests arithmetic only.
The estimated error includes the effects of image marking, camera modelling,
network geometry and reference uncertainty. The published elevation datum
has not been independently verified. These numbers cannot qualify a crop
survey, a terrain raster, drainage grades or the proposed X500 and Pi camera.
For a farm trial reserve separate surveyed checkpoints before processing,
record the datum and measurement uncertainty and check the finished product
at those locations.

### Can a checker identify a surveyed point automatically?

Keep manual identification in the cost estimate. The [Helenenschacht
images and published marks](https://github.com/OpenDroneMap/odm_data_helenenschacht/tree/eece33e9ece2ff358a7bdc02e1db6f67925e00c4)
let us measure candidate locations independently. Use the pinned source
directory above. This command needs the JPEGs and `GCP/gcp_list.txt`
only. It does not run COLMAP or write registration input.

```sh
bun scripts/benchmark-checker-centres.ts "$work/source" > "$work/centres.json"
```

The benchmark verifies the table and image inventory before decoding.
The detector searches each entire 5472 × 3648 image at a fixed scale
for opposite bright quadrants across 12 orientations. It rejects masked
support and returns no shortlist on overload. Only after all searches
does the benchmark compare pixel centres to the published observations.
Target 1 was used for development. Targets 2 through 5 were held out
from detector tuning. All come from one survey and share scenery.

| Distance to published mark | Any candidate, development (7) | Any candidate, held out (28) | Strongest contrast, held out (28) |
| --- | ---: | ---: | ---: |
| Within 3 pixels | 0 | 1 | 0 |
| Within 6 pixels | 5 | 18 | 9 |
| Within 10 pixels | 7 | 23 | 12 |

Of the 28 held-out images, 24 had multiple candidates. All five misses
at 10 pixels came from target 3. The table contains one mark per image,
so the 67 candidates cannot all be classified as correct or incorrect.
A distance threshold measures proximity only. There is no encoded ID.
Even a single candidate cannot establish a correspondence. Separate
tests cover rotations, a box blur, glare, occlusion, invalid alpha,
a concave fit, repeated IDs and cyclically swapped assignments.
These controlled cases do not measure field robustness.

At the [shared marker](#compare-shared-survey-markers) preview scale,
the 34-pixel synthetic checker spans about 4.22 m. Only 360 of 560
field-only photos and 504 of 560 extended photos place all four planned
controls at least 24 pixels from the edge, the search margin used here.
That screen checks geometry only. The replay has no printed targets.
Before choosing a camera for automation, measure actual marker size in
pixels, motion blur and usable edges after lens correction at the planned
height. Compare coded targets with known IDs and keep independent checks
out of fitting. No service labour reduction is credited by this experiment.

### Test coded survey markers

Keep the [Find-GCP samples](https://github.com/zsiki/Find-GCP/tree/7763b73b0e1b0ed924a322df611b9c7549e88927)
in a private directory outside this checkout. The photos may contain
locations. The offline partner exercise uses only synthetic pixels.

```sh
bun scripts/qualify-coded-review.ts ./marker-review
# Open marker-review/start.svg and select Cover the left half.
work=$(mktemp -d)
base=https://raw.githubusercontent.com/zsiki/Find-GCP/7763b73b0e1b0ed924a322df611b9c7549e88927
mkdir -p "$work/samples/bme"
for file in README.md LICENSE samples/DJI_0172.JPG samples/DJI_0173.JPG samples/DJI_0174.JPG samples/bme/DJI_0180.jpg samples/bme/DJI_0181.jpg
do
  curl -fsSL "$base/$file" -o "$work/$file" || exit 1
done
bun scripts/benchmark-coded-survey.ts "$work"
```

The scanner uses 32 codes from OpenCV 4.10's seeded 3 × 3 dictionary
with one black border cell. Each component must have four plausible
corners. The existing planar transform projects nine samples per cell
into the photo. The scanner requires consistent polarity, contrast and
an exact rotated match. It rejects masked support and reports repeated
codes and possible single-cell substitutions. No reading supplies a
survey assignment. The search targets small markers with roughly 20 to
80 pixels per side and uses a fixed brightness threshold.

The benchmark checks photo digests, scans the five full frames and then
compares the readings to the pinned README for samples 2 and 4. Require
the same code within three pixels and count each reading at most once.
The publisher explicitly labels one location in 0180 as a false match.
We exclude it from the positive counts and test it separately.

| Photo | Published observations | Matching readings | Readings one cell from another ID |
| --- | ---: | ---: | ---: |
| 0172 (development) | 6 | 5 | 3 |
| 0173 | 5 | 5 | 3 |
| 0174 | 7 | 5 | 3 |
| 0180 | 9 | 3 | 1 |
| 0181 | 12 | 2 | 1 |

All 20 readings matched a listed code within 1.81 pixels. The scanner
missed the second occurrence of ID 9 in 0172. It reported nothing near
the documented false match. These are agreements with another detector.
Unlisted codes, duplicate locations and missed observations still need
independent annotation. No physical accuracy follows from these results.

The synthetic suite rotates all 32 codes in 15 degree increments.
Of 288 single-cell inversions, 42 changed the reported ID to another
valid code. Covering the left half of ID 3 hid two white cells and
produced ID 23. A valid code alone cannot establish marker identity.

For the [shared marker layouts](#compare-shared-survey-markers), 32 codes
cannot uniquely label 588 or 608 positions. Even 20 pixels span about
2.49 m at the planned preview scale. Keep the cost of manual review
until a larger dictionary with better code separation and measured
full-resolution optics pass independent farm trials.

### Review Field 6 markers

Field 6 v1 is a separate family for bench trials. Generate one sheet or
verify all 38 with the compiled command. Use new output paths.

```sh
bun scripts/field-marker-sheet.ts 592 sheet.png
./buddy mapping:markers sheet.png
bun run runtime:cli --farm-ui
bun scripts/qualify-field-markers.ts storage/runtime-build/cli/drone field-sheets
bun scripts/benchmark-field-markers.ts
```

IDs run from 0 to 607. Each 4 × 4 sheet starts at the specified ID and
reads across each row. Each face has 18 white and 18 black interior
cells, a black border and white space around it. Read the interior in
row order, white as 1. The generator fixes the sequence. The tests pin
its digest and independently compare all 2,432 rotated words. Changing
any face requires a new version.

Print one sheet without mirroring. Record the visible IDs and centres
independently before looking at the scanner output. Take a bench photo
and use the [corrected PNG](payloads.md#prepare-a-still-for-survey-registration).
Keep masked pixels transparent. The review uses the campaign PNG reader
and accepts 8-bit RGB or RGBA, 32 to 8,192 pixels per side, up to 16 million
pixels and 32 MiB. Frame targets at about 32 to 80 pixels per black square
side. Follow up with rotation, glare, blur, shadows and partial coverage.
Keep misses, duplicate IDs, unreadable images and wrong IDs in the record.

The command reports a source SHA-256 and candidate centres from the
top-left outer edge. The first pixel centre is (0.5, 0.5). Exit 0 means
at least one reading and no detected duplicate. It says nothing about
missing targets. Exit 2 covers no readings, duplicate IDs and overload.
Overload discards all readings. Exit 1 indicates an input or command
failure. No report assigns a physical ID, supplies a registration or
verifies coordinates. Do not mix in the older 3 × 3 family.

For exact Field 6 readings, the scanner checks whether a single upright
grid fits the observed black and white transitions. Each transition
locates a grid line within half a pixel under the point sampling model.
Pairs of lines spanning the centre constrain its position. The scanner
uses the midpoint of the common interval on each axis only if both
axes admit a consistent cell pitch.

For an oblique outline, the scanner can instead fit two sets of parallel
lines. It uses the corners to estimate the direction and spacing, then
samples transitions away from grid junctions. Each axis requires at
least 16 transitions with at least three on each outer edge. A fit uses
at most 1,024 transitions per axis and 64 refinement passes. The final
lines must agree with every selected transition to within 0.51 pixel
including a 0.01 pixel numerical tolerance. The intersection of the
two centre lines must be within one pixel of the mean corner location.

A masked pixel in the surrounding one-pixel border prevents this extra
fit. A masked pixel inside the bounding box rejects the reading. If
neither grid fits, the reading keeps the centre from the original
projected quadrilateral. No print size, expected position or survey
control enters the estimates. The intervals describe quantization alone.
They cannot bound errors on a photographed target.

The minimum distance between rotated words is ten cells. Mirrored faces
differ by at least six cells from every accepted orientation. Only exact
matches count. All 608 synthetic faces were read at 24 angles. All 21,888
single-cell inversions were withheld. The scanner also withheld the tested
half covers, severe horizontal blur, low contrast and masked centres.
It returned zero Field 6 readings in the five pinned Find-GCP frames
above. Those photos contain a different family. No real Field 6 recall
or false match rate has been established.

#### Check framing and repeatability

The replay paints all physical targets, including clipped ones, on blank
640 × 480 frames from the seven-site plan. The 4.2 m black squares are
deliberately large to span about 34 pixels. The second visit shifts the
raster by 0.4 pixel right and 0.35 pixel up. Positions, IDs and roles stay
fixed within each layout. Only unique readings within one pixel of their
known synthetic centre count. Missing observations stay missing.

| Layout | Centre inset | Observations found per visit | Complete frames per visit | Largest repeat shift |
| --- | ---: | ---: | ---: | ---: |
| Field only | 0.5 m | 5,310 of 5,774 | 360 of 560 | 43.15 mm |
| Extended | 0.5 m | 4,480 of 4,592 | 504 of 560 | 48.32 mm |
| Extended | 2.5 m | 4,480 of 4,480 | 560 of 560 | 48.32 mm |

Increasing the inset changes which existing targets each frame requests.
It removes 112 observations from the extended plan. The field-only grid
cannot provide enough control at that inset. Extended still requires
136 positions outside the field. Keep this experiment separate from the
original budgets and obtain permission before considering those locations.

For complete frames only, four corners fit a diagnostic transform.
Separate interior checks measure horizontal residuals. In the last row
each visit has 2,240 checks with maximum errors of 25.28 and 28.86 mm. Comparing the
same check in every pair of complete frames from neighbouring strips
gives 3,552 pairs per visit with maximum disagreements of 37.17 and 36.70 mm.
Repeat shifts compare the same check and frame across visits. Pairs
reuse observations. These are synthetic raster effects without terrain,
optical distortion, motion or surveying error. They cannot qualify a
map or establish the required target size on a farm.

#### Check sensitivity to rotation

Run `bun scripts/benchmark-marker-rotation.ts` to sample each of the 608
printable faces at 35.68 pixels across. Each ID takes one position from
an 8 by 8 subpixel grid. The second image moves by the same 0.4 and
-0.35 pixels as in the survey comparison. Each pair uses a fixed in-plane
rotation. All 8,512 synthetic readings matched their ID.

The table gives the largest change in centre error after subtracting the
known movement, in pixels rounded up. The earlier reader used the
quadrilateral centre when an upright grid did not fit.

| In-plane rotation | Earlier reader | With rotated grid fit |
| ---: | ---: | ---: |
| 0° | 0.263 | 0.263 |
| 0.5° | 0.854 | 0.286 |
| 1° | 0.768 | 0.167 |
| 3° | 0.778 | 0.130 |
| 15° | 0.920 | 0.095 |
| 30° | 0.961 | 0.112 |
| 45° | 0.899 | 0.147 |

These are individual readings of square faces. A map combines errors
from several controls and checks. The test does not vary the camera
heading between exposures or include perspective, lens distortion or
motion blur. Compare bench images with independent measurements before
using any centre for survey work.

### Generate full still slots from a field boundary

Use this for a private bench rehearsal of one parcel. The planner
turns a WGS84 polygon and a full-resolution lens profile into numbered
camera slots. It opens no hardware. In the checkout, try the
[example settings](../examples/field-stills.json) and
[synthetic parcel](../examples/field-plot.geojson) with your own
full-resolution bench calibration.

```sh
umask 077
./buddy mapping:prepare-survey examples/field-stills.json examples/field-plot.geojson ../lens.json ../visit
```

On the installed companion use `./drone`. For a real parcel, replace
the settings and field together. Follow the [field import rules](#plan-from-a-field-boundary).
Use the same fixed origin for the polygon, terrain and launch site.
Keep `boundary`, `holes`, `calibration` and `heldOut` out of the settings.
The separate lens file supplies both calibration and held-out observations.
It must describe the centered nadir 4056 by 3040 IMX500 camera. A
forward-facing lens profile cannot stand in for that mounting.

The planner checks the overlap, trigger interval, terrain and GSD.
It splits only between whole lanes, including launch, return and
reserve on every pack. It requires two planned views at every sampled
interior and edge location. The entire visit must fit 640 slots.
The full still path uses the [visit archive](#archive-one-full-still-visit)
limits. The separate raw simulator and 640 by 480 series budgets still
apply to their respective modes. Check actual free space, write speed
and camera cycle time independently.

Keep the printed `scheduleSha256` separately. Review `counts` for the
number of photos per flight and `summary.simulatorBlockers` for the
execution limits. The new folder contains the following files.

| File | Purpose |
| --- | --- |
| `manifest.json` | Visit receipt with the schedule, calibration and station map digests |
| `lens.json` | Exact calibration bytes supplied to the planner |
| `schedule.json` | Version 3 schedule binding each request to the visit and station map |
| `survey.geojson` | Private planned points in lane order, flight budgets, origin and input digests |

In an offline GIS, each point shows the planned camera station on
the origin tangent plane. Longitude precedes latitude. The
`localNedM` property uses north, east and positive down in metres.
Station numbers restart at each lane. Slot numbers restart at each
flight. These points give no evidence of an actual exposure location.
Keep them separate from camera and ground survey observations.

Continue with [single-slot acquisition](#prepare-and-capture-one-scheduled-full-still)
using the generated schedule. Skip manual preparation. Transfer
`survey.geojson` next to `schedule.json` when verifying against the
original schedule. A changed or missing station map blocks acquisition,
receipt reconciliation and scheduled archive verification.

The synthetic nadir fixture in `tests/unit/mapping-survey-capture.test.ts`
produces five lanes of 16 photos with the example settings. At 74 Wh
one batch covers the 80 planned stations. At 35 Wh the same points
are divided into 32, 16 and 32 photos. The nominal 5,484 ms interval
assumes ideal spacing. The command does not schedule timed exposures,
approve a flight or verify camera throughput. Actual results depend on
the measured lens and field.

### Measure full still timing on the bench

Prepare a [field survey](#generate-full-still-slots-from-a-field-boundary)
first. Keep the Pi stationary, with the camera available exclusively
to the worker. Use a fresh destination on the storage intended for
collection. This command takes real photographs when a camera is
connected. It has no aircraft interface.

```sh
umask 077
./drone mapping:bench-survey ../visit/schedule.json "$SCHEDULE_SHA256" 1 3 ../bench --project "$PWD" --pi-health
```

This example requests the first three photos of flight 1. Choose a
count from two through the planned number on that flight. Use a
full batch to check sustained throughput. The bench creates an
independent copy of the schedule and lens with a fresh visit ID.
It never reserves the original field slots. The photos show the
bench scene. They cannot provide coverage for the field.

One Bun process collects the photos as quickly as possible, opening a
fresh camera session per request. The worker maps timestamps into that
process's local monotonic clock. Only compare observations from this
one run. Each cycle includes the free-space check, schedule and lens
validation, camera startup, trigger, transfer, original JPEG and JSON
sync, correction and PNG publication, receipt sync, garbage collection
and any requested Pi health sample. There is no automatic retry.
A failed acquisition leaves its files for inspection.

Compare both measures with the nominal station interval in the pinned
station map. The largest cycle includes the final save. The largest
gap is the difference between consecutive first-row timestamps plus
the clock uncertainty of both exposures. Regressing or ambiguous
timestamps invalidate the run. A negative `marginMs` reports the
overrun against the larger of those two measures.

| Exit | Meaning |
| --- | --- |
| 0 | The complete flight count fit the interval with clear Pi health samples |
| 1 | The run failed. Preserve partial files and inspect the error |
| 2 | Measurements available with concerns such as a short batch, excessive delay, omitted Pi checks or firmware history |

The optional Pi check reads health before the run and after each
saved photo. Active or unknown firmware warning bits stop the run.
Keep the printed digest separately from `timing/manifest.json` in
the bench folder. The manifest contains the per-slot request IDs,
correction digests, JPEG sizes and host times. To distinguish camera
startup from capture and storage delays, compare `startedMs`,
`issuedAtMs`, `receivedAtMs` and `finishedMs` in order.

This unsigned throughput measurement cannot qualify actual shutter
timing, achieved overlap, full flight duration, storage reliability
or aircraft operation. `cadenceVerified` and `physicalFlightEnabled`
remain false. Never pool independent command timestamps or substitute
a camera fixture run for a physical Pi test.

#### Recheck a transferred bench run

Keep the original survey schedule and its adjacent `survey.geojson`.
Copy the entire bench folder to the review computer. Use the
`scheduleSha256` saved when preparing the field survey and the
`manifestSha256` printed by the bench command. Keep both digests
separate from the copied files.

```sh
./drone mapping:verify-bench ../visit/schedule.json "$SCHEDULE_SHA256" ../bench "$BENCH_MANIFEST_SHA256"
```

Replay works offline without a camera. It checks the survey and
bench schedule against each other, matches each request to its slot,
recreates each corrected image from its JPEG, compares camera times
and byte counts, and recomputes the timing and Pi health warnings.
The verifier uses the pinned per-slot manifest hashes because the
original receipt paths refer to the Pi. It checks only the frames
listed in the timing manifest. A short run still returns 2.

Expect the same exit codes as collection. Exit 1 also covers changed
evidence and replay mismatches. Compare `replayedFrames` with the
requested count. Host start and finish times and firmware readings
are recorded observations. Replay checks their consistency and
cannot independently establish their origin or physical accuracy.

#### Full still timing example

The offline Linux ARM64 fixture used Bun 1.4.4 and a simulated camera
on a two-core virtual machine with 4 GiB RAM. Each request opened
a new camera session. Within a run, identical calibration bytes can
reuse one table of source pixel offsets. Each exposure still decodes
its own JPEG and computes, hashes and saves a fresh corrected image.
The first cycle includes building the lookup table.

In one paired trial, both builds received the same six copies of a
synthetic scene against the 5,484 ms interval from the 80-slot example.
The shared lookup ran first. The original JPEGs and corrected PNGs
matched byte for byte across both runs.

| Lens lookup | Total seconds | Worst cycle (ms) | Worst exposure gap upper bound (ms) |
| --- | ---: | ---: | ---: |
| Shared across captures | 20.87 | 6,308 | 6,228 |
| Recomputed on every capture | 59.48 | 15,015 | 15,047 |

Both runs exceeded the interval. The shared lookup missed it on the
first cycle by 824 ms. An independent three-frame run with the shared
lookup took 12,083 ms on its first cycle. Host load varied, the scene
was repeated and no firmware observations were available. Do not use
these figures as Pi throughput, battery life or farm cost estimates.
The packaged fixture in `scripts/qualify-full-still.ts` checks the
three-frame workflow without requiring a particular machine speed.

#### First capture with lens distortion

The batch lookup precomputes normalized columns and rows, reuses a
coordinate pair and skips the inverse solver's Jacobian. It retains
the radius check, crop transform and nearest-neighbour boundaries.
With the full still fixture and Brown5 coefficients
`[0.02, 0.001, 0.0001, -0.0002, 0.00001]`, all 12,330,240 offsets
matched the scalar implementation at `a884ff50`, including 332,624
gaps. The synthetic validation pixels were projected through the
same lens. In four alternating pairs on the offline ARM64 VM, table
construction alone took 429 to 482 ms versus 1,194 to 1,492 ms.

This lens yielded 84 scheduled slots at 4,126 ms. Each run below
used six copies of the same JPEG. Original JPEGs and corrected PNGs
matched byte for byte between builds.

| Run order | Lookup | First and slowest cycle (ms) | Total (s) |
| ---: | --- | ---: | ---: |
| 1 | Batch | 2,603 | 10.61 |
| 2 | Scalar | 3,213 | 10.78 |
| 3 | Scalar | 3,522 | 10.74 |
| 4 | Batch | 4,147 | 13.50 |

The fourth run exceeded the interval by 21 ms. The shorter lookup
did not consistently reduce end-to-end time. All four runs remained
unverified because they lacked a full batch and Pi readings.

### Prepare and capture one scheduled full still

Use a fresh visit for each bench session. A new schedule has its own
random visit ID. The camera process receives a session ID tied to the
exact schedule digest and slot name, with a separate random suffix.
The response and saved request must agree. Reusing the same counts
and lens in another visit produces a different schedule.

Run these commands from the installed companion directory. For a
checkout use `./buddy` in place of `./drone`. Supply a measured
4056 by 3040 calibration with held-out measurements. The example
prepares two batches of 20 photos labelled flights 15 and 16.

```sh
umask 077
./drone mapping:prepare-captures ../lens.json 15 20,20 ../visit
```

Save the returned `scheduleSha256` separately as `SCHEDULE_SHA256`.
Preparation validates and copies the lens, creates `schedule.json`
and records the visit receipt in `manifest.json`. This step opens no
camera. Flight numbers and the total photo count must each be between
1 and 640. Use a single count for a single batch. Confirm counts
against the survey plan before collection.

```sh
./drone mapping:capture-slot ../visit/schedule.json "$SCHEDULE_SHA256" 15 1 --project "$PWD"
./drone mapping:check-captures ../visit/schedule.json "$SCHEDULE_SHA256"
```

The first command requests **one bench exposure** at slot 1 of flight
15. The camera worker must have exclusive use of the Pi AI Camera.
The CLI stores the full receipt beside the capture folder. A check at
this point lists 39 absent slots and exits 1. Use the appropriate
flight and one-based slot number for each remaining acquisition. The
command never advances to another slot by itself. It cannot control
the aircraft or place a photo on the ground.

The command reserves a receipt before opening the camera. Concurrent
calls cannot both acquire the slot. If the command stops or returns
an error, keep the folder intact and inspect the check result. Never
delete a reservation to retry an uncertain exposure. A missing response
does not establish whether the camera triggered. Use a fresh schedule
for any new collection after review.

When the set is complete, add `--archive ../backup` to the check.
Retain `archive.manifestSha256` as `ARCHIVE_SHA256`. Transfer the
original schedule separately from the archive. Verify on the receiving
host with both original digests.

```sh
./drone mapping:verify-visit ../backup "$ARCHIVE_SHA256" \
  --schedule ../survey-copy/schedule.json --schedule-sha256 "$SCHEDULE_SHA256"
```

Check for `scheduledSessions: true` in the verification result. This
requires the complete list in order, the expected calibration and a
matching camera request in each slot. Omitting both schedule options
performs only archive verification. The schedule helps catch accidental
mix-ups across visits. These unsigned files cannot establish scene
freshness, physical location, image quality or operator identity.
Preparing a visit again requires a new folder even for identical counts.

### Check expected captures before leaving a site

For new collections use [scheduled capture](#prepare-and-capture-one-scheduled-full-still).
The following version 1 format supports independent camera receipts.
It does not bind a camera session to a visit. A plan assembled from
successful captures alone can omit a whole batch.
Before the bench session, prepare a fresh private folder for the site.
Save `schedule.json` there and retain its SHA-256 separately. Use the
exact SHA-256 of your full-resolution lens file, including whitespace.

```json
{
  "profile": "imx500-schedule-v1",
  "calibrationSha256": "<64 lowercase hex digits>",
  "flights": [
    {"flight": 15, "directories": ["west-a", "west-b"]},
    {"flight": 16, "directories": ["east-a", "east-b"]}
  ]
}
```

List all planned slots before collecting any. Use increasing flight
numbers from 1 to 640 and 1 to 640 distinct capture directories in
total. Names start with a lowercase letter and contain up to 64 lowercase
letters, digits or hyphens. A separate schedule per landing allows
immediate review. The check ignores unrelated files. Flight and slot
numbers are operator labels, never evidence of time, pose or coverage.

From the installed companion, keep the camera command's JSON output
next to the matching capture folder on the same host. For example,
with the private folder at `../visit` and a measured lens file at
`../lens.json`, collect the first bench still as follows.

```sh
umask 077
set -C
./drone payloads:capture --driver imx500 --project "$PWD" --full-still \
  --rectify ../lens.json --output ../visit/west-a > ../visit/west-a.receipt.json
```

Use each remaining name for its own acquisition. Keep failures and
partial files for review. Avoid reusing names or rewriting receipts.
An acquisition failure can leave an empty receipt. Inspect the original
folder before moving it. The check compares absolute paths in the
receipts without opening any paths supplied by them.

```sh
./drone mapping:check-captures ../visit/schedule.json "$SCHEDULE_SHA256"
./drone mapping:check-captures ../visit/schedule.json "$SCHEDULE_SHA256" --archive ../backup
```

In a checkout use `./buddy` for the check. Incomplete sets exit 1
with JSON listing every affected flight, one-based slot and directory.
An invalid schedule or failed archive operation exits 1 with a diagnostic.

| Status | What to inspect |
| --- | --- |
| wrong-slot | The camera request does not match this schedule and slot |
| uncertain | A prepared slot was reserved but no receipt was written |
| absent | Neither directory nor receipt found |
| no-receipt | Capture directory entry present without a receipt |
| no-directory | Receipt present but the capture directory is missing |
| invalid | Unreadable, incomplete or inconsistent files or receipt |
| wrong-calibration | The saved calibration differs from the scheduled one |
| duplicate-request | One camera request appears in multiple slots. All copies fail |

Only a complete set can create the optional archive. It rechecks the
pinned originals and stores a capture-only visit plan in schedule order.
Keep the schedule, receipts and check result separately, including
`archive.manifestSha256` for [verification](#archive-one-full-still-visit).
Receipts are unsigned. The check cannot detect a stale but internally
consistent folder, prove why a photo is absent, judge focus or replay
lens correction. It never triggers a camera, retries a flight or
authorizes mapping. Review any faults before planning a new collection.

In the checkout, `bun scripts/qualify-capture-check.ts` exercises the
24-flight layout with 480 full-size records. It withholds all 20 slots
for flight 16, checks that no partial archive appears, restores the same
records and verifies the resulting archive. It reuses one synthetic
scene. This tests reconciliation without capturing new photos.

### Archive one full still visit

Before moving camera data off the Pi, collect each original
`corrected.manifestSha256` receipt independently. Use one calibration.
Place `plan.json` beside the capture directories. Replace the example
values with the actual directory names and original 64-character lowercase
SHA-256 digests. Keep a separate copy of the approved plan digest.

```json
{
  "profile": "imx500-visit-v1",
  "frames": [
    {"directory": "still-a", "manifestSha256": "<first receipt>"},
    {"directory": "still-b", "manifestSha256": "<second receipt>"}
  ]
}
```

You can also use an existing [Field 6 visit plan](#review-one-set-of-full-stills).
A capture-only plan carries no expected marker IDs and cannot authorize
a marker comparison. Either plan lists 1 to 640 distinct captures.
Names start with a lowercase letter and contain up to 64 lowercase
letters, digits or hyphens. A missing receipt or repeated request fails
the transfer. Completeness is relative to the approved plan. Check the
list against the field log before copying.

```sh
umask 077
./drone mapping:archive-visit ../visit/plan.json "$PLAN_SHA256" ../backup
```

Use a new directory on a private volume with hard links and directory
sync. In the checkout use `./buddy` in place of `./drone`. Save the
returned `manifestSha256` independently as `ARCHIVE_SHA256`. After the
transfer, run verification on the destination before relying on the copy.

```sh
./drone mapping:verify-visit ../backup "$ARCHIVE_SHA256"
```

The archive contains the exact plan, a completion manifest and five
files per capture. These are `capture.json`, `capture.jpg`,
`corrected/calibration.json`, `corrected/image.png` including the alpha
mask, and `corrected/manifest.json`. The index records request IDs,
individual sizes and hashes, mask counts, JPEG and PNG totals and the
combined source byte count. It excludes unrelated files, field logs
and worksheets. Preserve the survey records separately.

Copying checks the capture timing and camera contract, lens profile and
receipt hashes. It streams the five files in 128 KiB chunks and checks
their hashes again while copying. The 26 GiB source budget includes at
most 8 MiB per JPEG, 32 MiB per corrected PNG, 512 KiB per calibration
and 64 KiB each for capture and correction metadata. The destination
space check includes the plan, index, filesystem overhead allowance and
a 32 MiB reserve. Free space can change after the check.

Exit 1 indicates failure. An interrupted directory may remain. Never
reuse it or rely on a partial transfer. Verification rebuilds the index
from the plan and rejects extra files and symbolic links. It checks byte
integrity only. Marker review and registration still replay the correction
from the original JPEG. An archive does not establish exposure order,
field accuracy, a registered map or a flight. Use [linked registration](#map-complete-visit-archives)
to process complete archives with the independent field tables.

Run `bun scripts/qualify-visit-archive.ts` to reproduce the synthetic
transfer. The Mac test used 560 separate request records for one repeated
4056 by 3040 white scene. The 220,474,920 source bytes included
189,148,960 JPEG bytes and 29,723,120 PNG bytes. Buddy copied the visit
in 6.78 seconds and the standalone CLI verified it after removal of the
test source in 4.11 seconds. The last correction replayed successfully.
Killing a separate copy after its first JPEG left no completion manifest.
Changing one byte of the last archived PNG failed verification.

The whole test including image generation, the interrupted copy and
correction replay took 30.46 seconds with peak RSS of 953,942,016 bytes
reported by `/usr/bin/time -l`. A blank scene compresses unusually well.
Do not size storage or predict Pi timing from this test.

### Review one set of full stills

Use this offline check for independently captured, corrected
[full-resolution stills](payloads.md#check-a-full-resolution-still-on-the-bench)
from one measured camera and calibration. Keep the original contents of
each still directory. At capture time retain the command's
`corrected.manifestSha256` separately. It covers the exact bytes of
`corrected/manifest.json`. A digest taken only after editing cannot
establish what was originally saved.

Place a private plan beside the still directories. The following digest
values are placeholders. Replace each with its own 64 lowercase hex
characters from capture. Use independently recorded expected IDs, including
an empty list for a negative control. Do not derive the expected list from
the scanner's output.

```json
{
  "profile": "field-6-visit-v1",
  "frames": [
    { "directory": "west", "manifestSha256": "REPLACE_WITH_WEST_DIGEST", "expected": [3, 607] },
    { "directory": "east", "manifestSha256": "REPLACE_WITH_EAST_DIGEST", "expected": [3, 22] }
  ]
}
```

Retain the plan's SHA-256 independently before review. From the installed
companion directory use a new destination and the original plan digest.

```sh
./drone mapping:marker-visit ../visit/plan.json "$plan_sha256" ../visit/review
```

The plan can contain 1 to 640 frames and at most 1 MiB. Each directory
name starts with a lowercase letter, uses only lowercase letters, digits
and hyphens, and has at most 64 characters. Each frame accepts at most
132 distinct IDs from 0 through 607. A repeated directory, manifest or
request fails the review. The same marker can appear in separate frames.

For each still the command checks the capture record, request, timing,
JPEG and calibration, then regenerates the corrected PNG including its
mask. The exact saved pixels must reproduce before scanning. Keep each
JPEG within 8 MiB and each corrected PNG within 32 MiB. The command keeps
one scanner workspace, releases rasters between frames and caps the
visit at 65,536 candidate readings. It retains the plan and a completion
manifest with per-frame hashes, source byte counts, candidates, missing,
unexpected and duplicate IDs. It does not copy the photographs.

- Exit 0 means each observed ID set matched the declared list and any
  supplied annotations also matched.
- Exit 2 retains discrepancies for review. An overloaded scan reports
  null for missing IDs because no candidate list survived.
- Exit 1 means the review failed. Never use incomplete output. Check
  both the exit and the returned manifest digest.

Check individual locations independently even on exit 0. These reports
cannot supply registration points, infer exposure order across camera
sessions or prove a map. They contain private acquisition identifiers.
Keep the originals alongside the report. The checker verifies a frame
when read. Keep source directories unchanged throughout the review.

#### Prepare an offline folder for a second reviewer

Use the Field 6 visit plan above, its independently saved digest and a
new output directory. Keep the plan, field answers and scanner output
away from the reviewer.

```sh
bun scripts/export-marker-review.ts ../visit/plan.json "$plan_sha256" ../reviewer
```

Wait for success and the completion manifest in the root. The exporter
replays each correction, checks calibration consistency, rejects repeated
requests and PNGs, then checks each copy against its original digest.
Allow space for another copy of all corrected PNGs and manifests. Share
only the completed reviewer folder with an authorized reviewer. The
numbered subfolders omit source directory names, original JPEGs, plans
and predictions. Camera metadata and the images are still private.

1. Open `Review.html` in Chrome and choose the `photos` folder. Check its
   count against the operator's visit count. On browsers without folder
   selection, open each pair together. Keep one visit per session.
2. Inspect the full image and enlarge to pan. Tap a target to open a
   96 × 96 pixel crop. Tap its actual centre in the crop and adjust in
   half-pixel steps. Use independent field notes to identify the marker.
   Never assume the middle of a crop coincides with the target.
3. Record all marks, explicitly confirm a blank photo or confirm unsure
   to omit all marks on that photo. An unsure photo remains in the visit.
   Discarding edits leaves the pending photo in the queue.
4. Download annotations between photos. Closing the tab loses unsaved
   work. To resume, first load the latest download, then reopen the
   same folder. Completed pairs are checked and skipped. To correct one,
   close the folder in the page and select that pair separately.
5. Save the last download and its SHA-256 before revealing results.
   The comparison below requires every planned capture, even if an entire
   folder was missing from the transfer. A progress download alone cannot
   establish completeness.

Run `bun scripts/qualify-marker-worksheet.ts storage/runtime-build/cli/drone ../practice`
with a built CLI and a new destination for the synthetic Chrome exercise.
The practice materials are `Practice/` and `Read me.txt`. The two-frame
fixture tests the download, review and correction workflow. It provides
no measured farmer labour rate or evidence of camera accuracy.

#### Compare marker IDs and centres against a separate review

Before showing any scan or expected IDs, have a second person inspect
every corrected PNG. Record their labels and save the file digest before
running the comparison. Keep the photos and labels private. This command
checks that the files agree. It cannot prove the reviewer worked blind.

```sh
./drone mapping:marker-visit ../visit/plan.json "$plan_sha256" ../visit/scored --annotations ../visit/annotations.json
```

Include every planned capture exactly once in any order. The comparison
restores plan order by manifest digest. For each frame take the digest of
`corrected/manifest.json` and the digest of `corrected/image.png` from the
capture. Replace both example values with the actual 64 lowercase hex
digits. The file limit is 8 MiB. Reusing the same PNG across frames is
invalid for a comparison, even with different capture IDs.

```json
{
  "profile": "field-6-annotations-v1",
  "frames": [
    {
      "manifestSha256": "replace with the corrected manifest digest",
      "imageSha256": "replace with the corrected PNG digest",
      "marks": [{"code": 607, "x": 2028, "y": 1520}]
    }
  ]
}
```

Measure centres in corrected pixels from the upper left, with the first
pixel centred at (0.5, 0.5), x increasing right and y down. Record up to
132 distinct IDs per image. Reference centres must be more than two pixels
apart. Use an empty list only if the reviewer confirms no markers are
present. Use `"marks": null` if any mark is uncertain, obscured or has
an ambiguous identity. Keep those frames in the plan.

A match needs exactly one reading with the right ID and no competing
reading within one pixel of the reference centre. A unique ID farther
away counts as both missed and unmatched. Per-frame `score` lists the
reference IDs missed, misplaced and found with a different ID at their
centre. These lists can overlap. Maximum error includes all unique
same-ID pairs, even misplaced ones. The one-pixel threshold matches the
synthetic replay. It sets no survey tolerance in metres.

`comparison` counts matches, missed reference marks and unmatched readings
across scored frames. Precision divides matches by readings and recall
divides matches by reference marks. An empty denominator gives null.
Uncertain frames and overloaded scans are counted separately and excluded
from both rates. Check `scoredFrames` against the visit count before
interpreting either rate. An uncertain frame can also be overloaded.
Either condition or any mismatch returns exit 2, including when the
expected ID list alone would pass. A changed image digest returns exit 1.
The completed review retains the exact annotations and their digest.
No score authorizes automatic registration.

#### How damage affects the marks

Run `bun scripts/marker-degradation.ts`. It damages all 608 printed faces by
known amounts and scores them against the print layout. Faces are 48 pixels
wide. The table lists the last level where every face is still read, and the
first level tested where some are lost.

| Damage | All 608 read | Some or all lost |
| --- | --- | --- |
| Horizontal motion | 8 px | 12 px, none read |
| Blur radius | 2 px | 3 px, 459 read |
| Highlight radius | None | 1 px, 30 read |
| Ink to paper contrast | 60 grey levels | 40, none read |
| Missing corner | 2 px | 4 px, none matched |
| Dark stem across the face | None | 1 px, none read |

No face was read as a different ID at any level. With a 4 px corner missing,
three faces kept their ID but their centre moved by up to 1.48 px, so they
count as misplaced and not as matches. The highlight fades over eight further
pixels. These are synthetic prints. They cannot predict real photographs, and
readings still never supply registration.

Run `bun scripts/qualify-marker-annotations.ts storage/runtime-build/cli/drone`
after building the CLI. The synthetic 4056 × 3040 replay places two marks
72 pixels apart. Swapping the reference IDs preserves the expected ID set
but changes two matches to two misses and two unmatched readings. The
separate 32-pixel face exercise matches all 608 clean targets. Its fixed
glare spot, clipped corner and masked centre each suppress all 608 readings.
These constructed failures give no estimate of real farm recall.

#### Resource measurements for review

The scanner reuses one byte per pixel plus 7,004 four-byte queue slots.
That is 12,358,256 bytes of scratch space at 4056 × 3040. Larger dark
regions are discarded as complete components. Source pixels, correction,
decoding, reports and the runtime require additional memory.

On December 21, 2026 the 2,240 synthetic frames in the full-resolution
comparison below produced identical JSON before and after this change
on macOS. Peak resident memory fell from 1,339,670,528 to 417,153,024
bytes. Elapsed time fell from 64.81 to 58.57 seconds in those runs.
The same synthetic comparison in a Linux ARM64 VM with two CPUs and
4 GiB produced identical JSON in 62.43 seconds with 395,460 KiB peak
resident memory. That test paints pixels directly, without decoding
photos or correcting a lens.

Separately, the compiled ARM64 command reviewed six fixture captures
with eight markers each and 33,981,183 total source bytes. It reproduced
corrections, found all 48 readings and published a report in 17.57 seconds
with 857,056 KiB peak resident memory. Interruption and a 4 KiB output
filesystem both withheld the completion manifest. This was a simulated
camera. Neither measurement represents Pi performance or a 560-photo
capture and correction run.

### Compare the same stations at full resolution

Run `bun scripts/benchmark-field-markers.ts --full`. The replay rasterizes
the same ground footprints at 4056 × 3040 using the nominal IMX500 model.
It assumes the same field of view and perfect correction, and paints
0.70 m targets directly onto new blank images. The resulting squares span
about 35.7 pixels. Both layouts use their original 0.5 m inset.

| Layout | Readings per visit | Complete frames per visit | Max held-out error | Max neighbouring strip disagreement | Max repeat shift |
| --- | ---: | ---: | ---: | ---: | ---: |
| Field only | 5,774 of 5,774 | 560 | 5.56 mm | 8.22 mm | 6.37 mm |
| Extended | 4,592 of 4,592 | 560 | 4.56 mm | 6.62 mm | 7.24 mm |

Maxima above are rounded up across two visits. The field-only layout
compares 3,534 repeated checks and 4,096 adjacent strip pairs per visit.
The extended layout compares 2,352 repeated checks and 3,816 pairs per
visit. The previous corner-only estimates gave repeat shifts of 25.71
and 21.93 mm. Both revised estimates fall below the 20 mm threshold
in this upright simulation. The [rotation test](#check-sensitivity-to-rotation)
shows why this cannot establish field accuracy. The stations come from
the preview plan. These diagnostic transforms use known correspondences
and do not publish a map.

#### Repeat the full survey with rotated targets

Run `bun scripts/benchmark-field-markers.ts --rotated`. Assign each ID
one of 0°, 0.5°, -1°, 3°, -15°, 30° or 45° in sequence. Keep the target
fixed in ground coordinates while rasterizing each camera footprint.
Both visits found every requested reading with zero wrong IDs. Every
frame used all its independent checks. Maxima are rounded up.

| Layout | Complete frames per visit | Max held-out error | Max neighbouring strip disagreement | Max repeat shift |
| --- | ---: | ---: | ---: | ---: |
| Field only | 560 | 5.84 mm | 8.64 mm | 9.28 mm |
| Extended | 560 | 5.42 mm | 8.22 mm | 7.57 mm |

The 2,240 synthetic frames took 180.19 seconds together on a loaded
Mac with peak resident memory of 271,581,184 bytes measured by
`/usr/bin/time -l` with `BUN_JSC_forceRAMSize=268435456`. The script
reuses a raster, requests garbage collection every eight frames and
reports memory at strip starts on stderr. These figures cover marker
scanning and diagnostic transforms on rendered pixels. They exclude
camera acquisition, decoding, correction, archive writing and Pi timing.

One visit alone would decode 6,904,934,400 pixels against a 576,000,000
pixel portable registration limit. [Linked maps](#map-complete-visit-archives)
consume each archived correction separately. The full-resolution command supports
[one bench exposure](payloads.md#check-a-full-resolution-still-on-the-bench).
Keep capture timing, map scale, storage, marker labour and flight estimates
unqualified until measured together.

## Remaining acceptance

Measured Pi optics/mount/ROI/timing, physical shutter and payload ACK integration, GNSS heading and
RTK/PPK/GCP campaigns, flights checked over real terrain/DEM data, measured battery performance, physical validation of row timing
and blur, HIL/vehicle survey and a measured external reconstruction campaign remain
open. Stockpile/surface reconstruction and volume measurement belong to issue #19. Physical outputs
remain inhibited. This slice proves owned simulator collection, not safe autonomous physical flight.
