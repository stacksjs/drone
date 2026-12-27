# Drone

A Stacks project for an owned vehicle autonomy platform. Build custom TypeScript behaviors,
track a selected person with a Pi AI Camera, and use ArduPilot or PX4 as optional drivers while
we implement our own runtime, estimation, controls and mission engine.

**Status: experimental, simulation and bench development. Physical flight commands are disabled.**
The MAVLink command adapters are for local ArduCopter/PX4 quadcopter SITL only. ArduCopter 4.7.3 completed [24 simulated lanes in 12 separate flights](docs/mapping.md#replay-all-24-simulated-lanes). PX4 1.18.0 [returned all 48 endpoints while disarmed](docs/driver-protocols.md#disarmed-px4-survey-transfer) and rejected resume. [Two uploaded PX4 simulator missions](docs/mapping.md#replay-the-uploaded-px4-survey) reached every waypoint with reserve. Physical camera coverage and hardware flight remain unverified.

Start with the [documentation guide](docs/index.md) for setup, workflow guides, implementation
status and the dependency roadmap. Buddy serves the documentation at `/docs`.

## Contents

- [Run it](#run-it)
- [Owned incident collection](#owned-incident-collection)
- [Owned vehicle missions](#owned-vehicle-missions)
- [Simulated carried load](#simulated-carried-load)
- [Agriculture sensing](#agriculture-sensing)
- [Prescribed application](#prescribed-application)
- [Synthetic environmental sampling](#synthetic-environmental-sampling)
- [Simulated camera reframe](#simulated-camera-reframe)
- [Camera tracking](#camera-tracking)
- [Calibrated target fusion](#calibrated-target-fusion)
- [Aerial survey collection](#aerial-survey-collection)
- [Stockpile volume processing](#stockpile-volume-processing)
- [Asset-relative inspection](#asset-relative-inspection)
- [Camera and payload adapters](#camera-and-payload-adapters)
- [Owned runtime and CLI](#owned-runtime-and-cli)
- [Runtime diagnostics and replay](#runtime-diagnostics-and-replay)
- [Sensor acquisition and replay](#sensor-acquisition-and-replay)
- [Owned estimator](#owned-estimator)
- [Simulated owned multirotor controls](#simulated-owned-multirotor-controls)
- [Simulated authority and failsafes](#simulated-authority-and-failsafes)
- [Owned mission engine](#owned-mission-engine)
- [Owned range-backed navigation](#owned-range-backed-navigation)
- [External-driver protocol services](#external-driver-protocol-services)
- [Antenna tracking](#antenna-tracking)
- [Behavior-level parity audit](#behavior-level-parity-audit)
- [Owned autopilot and roadmap](#owned-autopilot-and-roadmap)
- [Where your code goes](#where-your-code-goes)
- [Write a behavior](#write-a-behavior)
- [Build the aircraft](#build-the-aircraft)
- [Current boundaries](#current-boundaries)

## Run it

Requires Bun 1.4.4 (pinned in `package.json`). The owner has a Raspberry Pi 5 with 8 GB RAM.

**Fastest X500 + Raspberry Pi 5 setup:** see the [X500 + Pi 5 Quick Start](docs/x500-quickstart.md),
or run `./scripts/setup-pi5.sh` on your Raspberry Pi 5 (`./buddy x500:setup` on a dev laptop).

```sh
bun install --frozen-lockfile
./buddy x500:setup      # creates .env (0600), APP_KEY, DRONE_CAMERA_TOKEN + runs x500:doctor
./buddy dev             # open /setup for the X500 + Pi 5 hub, /camera for AI Camera tracking
```

Open the frontend URL printed by Buddy. Visit `/setup` for live Pi 5/USB readiness checks and the
QGroundControl parameter checker, or run the home simulation, change following distance and altitude,
then inject target loss or low battery. The browser simulation is local to each tab and has no
connection to an aircraft. It deliberately pauses time when the tab is hidden.

```sh
./buddy x500:doctor     # read-only Pi 5 power, thermals, IMX500 camera and Pixhawk USB check
./buddy x500:watch      # auto-detect single Pixhawk USB controller, live receive-only telemetry
./buddy x500:check --params-reference --pm02 # exact X500 v2 QGroundControl parameter checklist
bun run simulate        # deterministic terminal demo, no hardware
./buddy drone:simulate  # the same library through a native Stacks command
./buddy telemetry:receive px4 --serial /dev/serial/by-id/YOUR_CONTROLLER # receive-only Linux USB telemetry
bun run sitl --enable-sitl # 30-second local simulator experiment; read docs/sitl.md first
./buddy lint
./buddy typecheck
./buddy test
```

## Owned incident collection

The public-safety foundation executes a bounded incident sector through the owned survey runtime,
collecting scoped visible and numeric synthetic thermal evidence. Link/battery observations enter
the actual supervisor; incident revisions stop the accepted plan and require a new pilot decision.

```sh
./buddy public-safety:plan examples/public-safety.json
./buddy public-safety:simulate --output /tmp/incident-collected
./buddy public-safety:simulate --scenario link-loss
./buddy public-safety:replay /tmp/incident-collected/recording.json --at-ms 600
```

Native incident roles, source-bound annotations/review, hold decisions and managed datasets now
connect to [separately accepted local purge](docs/public-safety-purge.md), disabled by default.
[Recipient-confirmed incident handover](docs/public-safety-handover.md) adds atomic coordination
transfer. Open `/incidents` for the [authorized read and command workspace](docs/public-safety-workspace.md),
including current source context, observation/review forms and recipient acknowledgement.
The same workspace [runs owned synthetic collection](docs/public-safety-execution.md)
with live progress, cooperative stop and deliberate source admission. The full
workflow remains in progress under #23: operational and hardware qualification
are still required. [Sector responsibility](docs/public-safety-sectors.md) records which
signed-in member is searching each sector.
See [public-safety collection and remaining scope](docs/public-safety.md). Physical outputs are inhibited.

## Owned vehicle missions

Open `/missions` to select quadcopter, fixed-wing, VTOL, airship, helicopter, spacecraft, ground, surface or subsea simulation. One workspace shows
plans, energy budgets, estimated routes, decision playback, payload requests and correlated modeled
acknowledgements. Host loss shows the last host snapshot separately from independent board expiry.

```sh
./buddy air:simulate --scenario crosswind --seconds 120
./buddy ground:simulate --scenario logistics --seconds 120
./buddy ground:simulate --scenario nominal --seconds 120 --chassis ackermann
./buddy subsea:simulate --scenario nominal --inspection /tmp/modeled-subsea-inspection.json
./buddy surface:simulate --scenario nominal --seconds 120 --survey /tmp/modeled-harbour-survey.json
./buddy surface:simulate --scenario waves --survey /tmp/modeled-harbour-waves.json --skip-tilted-pings
```

These profiles use owned raw sensors, estimation, mission policy, controls and authority. Physical
outputs remain inhibited. Read the [shared contract](docs/vehicles.md), [air model](docs/vehicles-air.md),
[ground model](docs/vehicles-ground.md), [surface corrections](docs/vehicles-surface.md), [subsea pressure/DVL inspection](docs/vehicles-subsea.md), [airship buoyancy](docs/vehicles-airship.md) and [helicopter rotors](docs/vehicles-helicopter.md).

`./buddy vtol:hover` separately exercises [VTOL development](docs/vehicles-vtol.md):
vertical takeoff, a nearby hover waypoint and contact-gated landing. The TypeScript library also
includes a bounded modeled front/cruise/back experiment with stable-phase pause and resume.
`./buddy vtol:simulate` runs its nominal route through vertical landing and reports the qualified
mode observations. Named scenarios expose phase-bound sensor/manual/host loss, cruise pause/resume,
declared front/back abort and recovery, pusher open-circuit timeout and global endurance expiry.
Add `--electrical` to either command for fictional propulsion/battery load and delayed energy measurements.
Plans can explicitly declare bounded hover-and-land transition recovery. Complete recovery/abort envelopes
and measured hybrid energy qualification remain open. The VTOL workspace selects the same 28 named
cases, fault phases and optional electrical model, with captured mode and battery playback.
The 2 m/s headwind and tailwind cases complete their routes. Separate east/west crosswind plans
complete with explicitly wind-facing back-hover headings. Their original fixed north-facing 2 m/s limit
cases retain blocked `heading-limit` (`vtol-transition-outcome-uncertain`) outcomes without confirmed hover or landing (while 3 m/s diagonal crosswind startup cases hit envelope-guard stops). Reports and playback
show the requested heading and distinguish declared world wind from observed exposure checks;
controller inputs contain no wind oracle. These are bounded fictional plans, not arbitrary-wind support.

The bounded back-capture planner is still in development. Its declared fixture-IMU estimator,
conservative uncertainty checks and landing flare complete the calm 330 m example in focused
modeled tests. Its wind and anchor declarations retain distinct supported and limited outcomes.

`./buddy vtol:simulate --scenario planned-back-capture` retains the cruise leg and explicitly
requests a 330 m hover anchor. It includes the fictional electrical model, forecasts a bounded
wing-borne approach before braking and retains its sampled model traces separately from actual
captured hover/contact evidence. Source, wind and resource changes invalidate the accepted forecast.
The six `planned-` wind cases also expose startup and observed phase onset, with distinct
completed routes, planning limits and unreached wind exposure.
Read the [planner assumptions, remaining DAG budget and limits](docs/vehicles-vtol.md#bounded-back-capture-planning).

## Simulated carried load

Characterize a centered or forward point mass, a prescribed separation and native link loss through
our existing multirotor sensor, estimator, control and authority loop.

```sh
./buddy cargo:load-bench --scenario forward-separated
./buddy cargo:load-bench --scenario link-loss
```

Link loss in this [bounded load characterization](docs/cargo-load.md) is deliberately unqualified
and exits 1. Its capability flags remain separate from the modeled delivery mission:

```sh
./buddy cargo:mission examples/cargo-delivery.json
./buddy cargo:mission examples/cargo-delivery.json --scenario after-release-host-loss
```

The [cargo delivery guide](docs/cargo-delivery.md) covers explicit mass/CG, receiver, alternate
and power declarations, captured release/custody, redundant links and post-release failures.
Exit 2 retains a configured mission that did not complete a matched delivery and carrier landing.
The [two-carrier model](docs/cargo-fleet.md) and `./buddy cargo:fleet` now execute actual
finite station handover and the receiver's second delivery under separate sensor/authority
scopes. Sixteen bounded cases (one nominal, eleven fault or degraded cases, and four slow or
blocking-source cases) include radio/host loss, a source that is slow or stops reporting, uncertain
receipt, phase-bound kill,
GNSS loss, pad-motion interlocks and modeled fence-breach supervision. Native
`./buddy cargo:fleet-control --case cancel-resume` exercises a stopped-rail hold and
explicit recovery on the same live receiving session and physical parcel; refused
recovery retains attempted-intake uncertainty or lost authority. General fleet
fault/recovery, electrical/measured endurance and physical/operational qualification remain open in [#25](https://github.com/stacksjs/drone/issues/25).

## Agriculture sensing

Run the [offline Linux ARM64 companion bench](docs/farm-companion.md) from a private
transfer bundle or try `./buddy farming:bench examples /tmp/new-farm-bench` from source.

Open `/agriculture` to run owned crop scouting, inspect raw red/NIR calibration and source pixels,
view a clipped field/parcel sampling layer and record explicitly selected livestock declarations.

```sh
./buddy agriculture:plan examples/agriculture.json
./buddy agriculture:simulate --output /tmp/new-field-visit
./buddy agriculture:process /tmp/new-field-visit/recording.json
```

The numeric model is checked against pinned vendor panel-image extracts. Physical calibration,
crop interpretation and animal identity remain unverified. Read [semantics and evidence](docs/agriculture.md).

For registered thermal tiles, [review canopy temperatures](docs/agriculture.md#review-canopy-temperatures-before-a-field-walk)
and compare repeat visits with `farming:canopy`. The offline report identifies
areas to check on foot. Irrigation decisions require field measurements.

For harvest scouting, [review dated zone samples](docs/open-farming.md#review-harvest-moisture-by-zone)
with `farming:harvest` and export a survey for independent ground checks.

Use `farming:pests` to [find canopy changes for pest scouting](docs/agriculture.md#find-canopy-changes-for-pest-scouting)
and prepare an independent ground check.

Screen [overlapping thermal pasture images](docs/agriculture.md#review-overlapping-thermal-pasture-images)
with `farming:herd` to locate heat signatures for ground checks.
You can also [mark animals in a single JPEG](docs/agriculture.md#count-animals-in-one-jpeg)
on the herd page and reopen your count offline with the original image.

[Record a flight with its onboard camera and send it to Open Farming](docs/open-farming-recordings.md)
to play it back on the map.

Compare registered fence images with `farming:fence` to [inspect changes and missing coverage](docs/open-farming.md#inspect-a-fence-between-patrols)
along a fixed route.

## Prescribed application

Open `/application` to inspect an inert-water sprayer or inert-granule spreader on the owned
ground runtime. Separate implement leases, quantized instruments, exclusion guards, independent
shutdown probes and exact modeled dose/overlap accounting are implemented. Dry mode and no grant
are the defaults; metered simulation requires both explicit selections.

```sh
./buddy application:plan examples/application-sprayer.json
./buddy application:simulate --implement sprayer --mode apply --authorize-implement --output /tmp/new-application
./buddy application:process /tmp/new-application/recording.json
./buddy application:replay /tmp/new-application/recording.json
```

Material, calibration, weather and unqualified local requirements travel with private source-bound
records. Physical calibration, field dose/drift, local authorization and HIL remain open in
[#22](https://github.com/stacksjs/drone/issues/22). Read [application semantics and limits](docs/application.md).

## Synthetic environmental sampling

Run an owned two-height airborne mission with a calibrated digital cell index, capture-time
estimated position, conditional uncertainty and unsigned local provenance.

```sh
./buddy environment:simulate --output /tmp/new-environment-dataset
./buddy environment:simulate --profile sensor-loss
```

Expected faults preserve their native aborted status even when their demonstration qualifies.
Read [dataset semantics and limits](docs/environment.md). Physical samples, wildlife workflows and
operational qualification remain in [#27](https://github.com/stacksjs/drone/issues/27).

## Simulated camera reframe

Coordinate one selected synthetic POI, an owned hover mission, a lagged gimbal and three modeled
still captures with explicit loss/ACK handling.

```sh
./buddy cinema:simulate --scenario body-disturbance
./buddy cinema:simulate --scenario target-loss
```

Read [camera path semantics and limits](docs/cinema.md). This partial angular reframe keeps physical
gimbals, translational dolly/orbit paths, lens/video control and handoff open in
[#26](https://github.com/stacksjs/drone/issues/26).

## Camera tracking

Open `/camera` after configuring a unique `DRONE_CAMERA_TOKEN` in your ignored `.env`. Choose
replay for a hardware-free test, or Pi AI Camera on the Pi. Explicit selection confirms a visual
lock; ambiguity, stale inference and lost detections invalidate it until reselection.
See [camera setup and limits](docs/camera-tracking.md). Image-space tracking is not metric navigation.

## Calibrated target fusion

Open `/vision` for recorded explicit visual/GNSS pairing, registered-depth localization and owned
physics follow scenarios. The live Pi camera stays image-only until measured calibration,
synchronized depth and surveyed capture pose are available.

```sh
./buddy vision:validate examples/vision-calibration.json
./buddy vision:simulate --scenario follow
./buddy vision:simulate --scenario depth-loss
```

Read the [measurement, pairing and uncertainty contract](docs/vision.md). The included calibration,
depth and target source are synthetic; physical calibration is unverified.

## Aerial survey collection

Open `/mapping` to inspect clipped lanes, terrain-relative footprints, acknowledged exposures and
recorded collection faults on the owned runtime. The export includes PNG imagery, ODM-style
`geo.txt`, capture pose/calibration metadata and a quality report. Collection is synthetic;
reconstruction, physical accuracy and measured RTK/PPK/GCP evidence remain unverified.

```sh
./buddy mapping:plan --config examples/survey.json
./buddy mapping:simulate --scenario nominal --output /tmp/new-survey-dataset
./buddy mapping:simulate --scenario crosshatch
```

For individual [full-resolution Pi bench stills](docs/payloads.md#check-a-full-resolution-still-on-the-bench),
use `mapping:markers` for a corrected PNG or
[`mapping:marker-visit`](docs/mapping.md#review-one-set-of-full-stills)
to replay corrections and check expected IDs across a visit. These commands
produce review candidates only.

Use [visit archives](docs/mapping.md#archive-one-full-still-visit) to copy
and verify up to 640 captures with their original JPEGs and correction records.

For small plots, [register corrected IMX500 full stills](docs/mapping.md#register-corrected-full-stills)
with surveyed points and independent UTC observations. The limit is
46 images across all visits for a portable map.
[Linked maps](docs/mapping.md#map-complete-visit-archives) read up to three
complete visit archives in place, with at most 640 full stills per visit.

For corrected Pi camera series, [prepare a registration worksheet](docs/mapping.md#prepare-a-pi-camera-series-for-registration)
with `mapping:series` to check the original photographs and calibration.
Use `mapping:register` to [register overlapping flat-field photographs](docs/mapping.md#register-photographs-of-a-flat-field)
with surveyed controls and prepare an RGB history for pest scouting.

For an existing elevation grid, [compare held-out ground points](docs/mapping.md#check-an-elevation-map-against-held-out-points)
and review missing coverage separately from height errors.

```sh
./buddy mapping:checkpoints examples/field-map/field.asc examples/field-map/metadata.json examples/field-map/checkpoints.json --format asc
```

Use [terrain depressions](docs/mapping.md#locate-low-spots-for-a-field-walk)
to map low spots and uncertain drainage paths for a field walk.
Read the [survey collection and export contract](docs/mapping.md).

## Stockpile volume processing

Open `/volumes` to inspect known-surface integration, cut/fill, base assumptions, gaps and uncertainty.
The native engine accepts numeric cell grids and indexed TINs with explicit reference/provenance;
it keeps acquisition, reconstruction and measurement separate.

```sh
./buddy volumes:demo --scenario pyramid
./buddy volumes:process examples/stockpile/request.json
./buddy volumes:import examples/stockpile/surface.asc --format asc --metadata examples/stockpile/metadata.json --measurement examples/stockpile/measurement.json
```

A separate [LAS point-grid adapter](docs/volumes-las.md) constructs declared cell means
from selected LAS1.2 UTM points and retains the original file and gridding evidence.
Missing cells and unknown representation error remain explicit.

Read the [numeric import, integration and audit contract](docs/volumes.md). Examples are synthetic;
physical surveyed accuracy, raw-point meshing and richer format adapters remain unverified.

## Asset-relative inspection

Open `/inspection` for a bridge-face route with capture-bound visible/synthetic thermal images,
camera quality, explicit operator observations and repeat-visit geometry comparison.

```sh
./buddy inspection:plan examples/inspection.json
./buddy inspection:simulate --scenario nominal --visit before --output /tmp/new-inspection
./buddy inspection:line --config examples/inspection-power-line.json --output /tmp/new-line-inspection
```

The [inspection contract](docs/inspection.md) separates owned simulation, declared review and
physical defect evidence. Measured asset registration and visible/thermal hardware acceptance
remain open.

## Camera and payload adapters

Issue #8 adds an owned Pi AI Camera still adapter, bounded command/ACK and clock synchronization,
image manifests, estimator-pose association and typed bus contracts. Physical camera calibration
and execution remain unvalidated; other payload device drivers remain planned.

```sh
./buddy payloads:bench
./buddy payloads:bench --scenario lost-ack
./buddy payloads:capture --driver replay --output /tmp/new-drone-capture
```

See [payload acquisition, Pi commands and acceptance gates](docs/payloads.md). A standalone physical
capture has no live pose feed and reports unavailable association. No output claims georeferencing.

## Owned runtime and CLI

The first native kernel now builds for a host harness and a Pico 2 development board. It provides
synthetic timestamped samples, bounded scheduling/protocol state and a neutral-only GPIO profile.
Board timing, stack and watchdog-reset measurements remain open in issue #2.

```sh
./buddy runtime:bench --ticks 1000
./buddy runtime:bench --fault deadline
./buddy runtime:build --target pico2 --sdk /path/to/pico-sdk
bun run runtime:cli
./storage/runtime-build/cli/drone --help
```

Read the [runtime build and bench guide](docs/runtime.md) and [wire contract](docs/runtime-protocol.md).
The standalone CLI uses the same native Stacks command definitions as Buddy. Runtime commands do
not flash hardware; physical camera acquisition requires an explicit `--driver imx500`. Keep your Pi 5 for Stacks mission/camera logic; the Pico 2 is a separate bench board.

For a standalone [farm workspace](docs/farm-companion.md#open-the-farm-workspace)
build with `bun run runtime:cli --farm-ui`, then run
`./storage/runtime-build/cli/drone farming:workspace`. Open the printed
loopback URL. The included farm pages use the same stx components as
the source application. For private trial cards, run the same command
with `--observer` on a separate device. Stop each server with Ctrl+C.

For the [partner presentation](docs/farm-companion.md#present-the-offline-tour),
run `bun scripts/export-farm-demo.ts farm-tour.html` and open the resulting
file offline. The same eight synthetic scenes are available with
`./buddy farming:workspace --demo` or `./drone farming:workspace --demo`
in the farm build.

For observed grower trials use the [participant-only build](docs/farm-companion.md#prepare-a-separate-participant-device)
on the grower device. It omits the observer cards, presentation and staff commands.

## Runtime diagnostics and replay

Issue #9 adds bounded private journals of the native host runtime, explicit loss accounting,
verified crash-prefix recovery, provenance and offline replay through CLI and `/diagnostics`.

```sh
./buddy diagnostics:record --ticks 1000 --fault deadline --output /tmp/new-runtime-recording
./buddy diagnostics:replay /tmp/new-runtime-recording/journal.ndjson
./buddy diagnostics:inspect /tmp/new-runtime-recording/journal.ndjson
```

The viewer opens files locally in the browser. The v1 format excludes imagery, location and
operator tokens. See [diagnostics, durability and remaining acceptance](docs/diagnostics.md).
The [signed runtime image workflow](docs/runtime-updates.md) verifies offline TUF
candidates through `updates:stage` and `updates:inspect`, with explicit root pins,
compatibility and externally supplied release floors. `updates:enroll` and
`updates:trust` preserve the initial root/policy record. The independently pinned
store retains verified metadata, clock/release floors and historical recovery;
`updates:prepare` authenticates actual image bytes under that protected state.
`updates:reserve`, `updates:candidates` and `updates:retire` add durable candidate
identity, recorded-byte status and explicit retirement while retaining files/history.
`updates:trial`, `updates:slots`, `updates:rollback` and `updates:abandon` add retained
host slots, actual image/boot/session health and fresh-policy rollback for the owned
neutral host build. `updates:time-key`, `updates:time-sign`, `updates:maintain`,
`updates:replace` and `updates:move` add signed time-authority attestation, recovery
maintenance, root-key store replacement and full store migration. Physical
logging/commissioning, complete storage-fault/power-loss durability and board
image/install/boot/rollback qualification remain pending.

## Sensor acquisition and replay

Issue #3 adds a separate Pico 2 sensor image for ICM-42688-P, BMP280 and u-blox NAV-PVT,
plus SI conversion, calibration profiles, independent freshness/quality checks and simulator replay.
The retained dataset is synthetic. Physical capture, calibration and timing evidence remain open.

```sh
./buddy sensors:replay tests/fixtures/sensors/bench-v1.json --at-ms 500
./buddy sensors:inspect /tmp/sensors-uart.bin
./buddy runtime:build --target pico2 --sensors --sdk /path/to/pico-sdk
```

See the [sensor wiring, calibration and clock guide](docs/sensors.md). Sensor replay is diagnostic;
the owned estimator below consumes it separately from flight control telemetry.

## Owned estimator

Issue #4 adds gyro/gravity tilt, GNSS position/velocity in a fixed NED frame, separate
pressure-relative height and explicit health/reset reporting. Absolute heading remains unavailable.

```sh
./buddy estimator:replay tests/fixtures/estimation/motion-v1.json --at-ms 6040
```

Read the [estimator guide and remaining work](docs/estimation.md). Replay uses every sensor event;
this Pi-side bench estimator is separate from ideal simulator control telemetry. Physical estimator
validation and a tightly coupled inertial EKF remain open.

## Simulated owned multirotor controls

Issue #5 adds bounded position, velocity, attitude and rate loops with quad-X allocation in a
rigid-body physics harness. It uses raw modeled sensors and our estimator, with an explicitly
assumed initial heading. Physical commands remain disabled. Declared, seeded sweeps cover:

- Sensor bias, noise, jitter and delay.
- GNSS outages, with a bounded coast.
- Airframe mass, inertia, motor and thrust mismatch.

These sweeps found and fixed estimator and vertical-loop defects. A full-cascade linear reference
brackets the inertia limit they found within 10%.

```sh
./buddy controls:simulate --scenario step --seconds 20
./buddy controls:simulate --scenario wind --seconds 20
./buddy controls:sweep --samples 40 --seed 1
./buddy controls:tune tuning.json --init --axis roll --to 1.5 --reason "Sharper roll" --operator bench
```

See the [control equations, simulation assumptions and remaining work](docs/controls.md).

## Simulated authority and failsafes

Issue #6 adds explicit arming/engagement, RC takeover, scoped command leases, latched faults
and an independent modeled output watchdog on the owned control harness.

```sh
./buddy authority:simulate --scenario nominal --seconds 20
./buddy authority:simulate --scenario pi-loss --seconds 8
```

See the [state machine, failure policies and hardware completion gates](docs/authority.md).
Physical kill/RC wiring and HIL validation remain open. Zero simulated thrust is not a landing.

## Owned mission engine

Issue #10 adds versioned mission graphs on the owned sensor, estimator, control and authority
physics stack, with validation, pause/resume, checkpoint verification, conditional branches and
a native stx scenario viewer at `/missions`. Physical outputs remain inhibited.

```sh
./buddy missions:validate examples/local-mission.json
./buddy missions:simulate --scenario recovery --output /tmp/new-mission-recording
./buddy missions:replay /tmp/new-mission-recording/mission.json --at-ms 6000
./buddy missions:checkpoint /tmp/new-mission-recording/mission.json --at-ms 4980 --output /tmp/new-mission-checkpoint
./buddy missions:recover /tmp/new-mission-checkpoint/mission.json /tmp/fresh-mission-observation.json --output /tmp/new-mission-recovery
./buddy missions:resume /tmp/new-mission-recovery/mission.json /tmp/next-mission-observation.json --output /tmp/new-mission-resume
```

Read the [mission semantics, evidence and remaining work](docs/missions.md). Camera tasks emit
simulated events. Recovery requires retained supervised authority and explicit operator resume.
The recovery command saves a paused, verified simulation trace using an explicit fresh observation
file. It does not restore whole-runtime state or connect to hardware.

## Owned range-backed navigation

Issue #11 adds range-based obstacle routing, terrain clearance, RTL and selected-site landing
on the owned mission physics stack. Perception latency is measured on the virtual clock; physical
sensor and braking calibration remain open. Metric follow/orbit goal interfaces keep selection explicit.

```sh
./buddy navigation:simulate --scenario avoid-land
./buddy navigation:simulate --scenario replan
```

See [navigation assumptions, evidence and remaining work](docs/navigation.md).

The retained patrol experiment keeps one vehicle across two explicitly approved
missions, with optional [selected-pad contact](docs/patrol-contact.md) and
[partial-charge verification and isolation](docs/patrol-charge.md). A [finite native recurrence ledger](docs/patrol-recurrence.md) records due slots and
explicit local reviews. The [finite patrol command](docs/patrol-cli.md) defaults to a neutral
preview and accepts explicit decision files with separate charge opt-in:

```sh
./buddy patrol:simulate
./buddy patrol:simulate --decisions examples/patrol-decisions.json --unsigned-local-review --enable-charge
```

Optional [recording and replay](docs/patrol-recording.md) retains bounded input and summary
files. Replay reruns the same model. Recorded decisions require fresh local review,
and charge decisions also require a fresh charge opt-in. Neutral replay needs neither:

```sh
./buddy patrol:simulate --output /tmp/patrol-neutral
./buddy patrol:replay /tmp/patrol-neutral
```

The [authenticated patrol review API](docs/patrol-review.md) records owner-only intent,
approval, denial and one durable consumption acknowledgment through native Stacks Auth,
Gates and SQLite. These records do not launch a vehicle or grant charging authority.
Production scheduling, runtime handoff, recovery and physical docking remain open under issue #24.

## External-driver protocol services

Issue #7 adds shared acknowledged commands, parameter read/write, mission upload/download/resume
and optional strict MAVLink 2 signing behind both driver factories. Physical writes remain disabled.

```sh
./buddy drivers:bench --driver ardupilot --drop-first-ack
./buddy drivers:bench --driver px4 --signed --drop-first-ack
```

See the [protocol contract and remaining firmware SITL gates](docs/driver-protocols.md).
These commands use scripted UDP peers, with no autopilot firmware or flight simulated.

## Antenna tracking

Issue #16 adds owned selected-vehicle pointing, calibration, travel/cable limits, manual control
and loss handling with a lagged mount simulation. Physical mount and RF measurements remain open.

```sh
./buddy antenna:bench --scenario nominal
./buddy antenna:bench --scenario target-loss
```

Read [antenna interfaces, modeled evidence and remaining acceptance](docs/antenna.md).

## Behavior-level parity audit

Issue #28 adds source-backed behavior cases, executable evidence selectors, provenance/license
checks and bounded upstream refresh. It reports unclassified and unsupported work explicitly;
a valid audit is not full feature parity.

```sh
bun run parity:check
bun run parity:check --run-evidence
```

See the [coverage matrix and upstream review commands](docs/parity.md).

## Owned autopilot and roadmap

The [dependency-linked roadmap](docs/roadmap/README.md) and [feature matrix](docs/roadmap/feature-coverage.md)
cover the requested air, ground, surface, subsea, payload and industry workflows. A pinned inventory
accounts for 274 top-level upstream module/driver/library entries. The first native bench firmware is implemented; hardware validation and detailed
feature parity remain open, with explicit issues and evidence gates.
See [the ownership decision](docs/adr/0001-owned-autonomy.md) and [driver contract](docs/drivers.md).

## Where your code goes

| Path | Responsibility |
| --- | --- |
| `resources/functions/drone/` | Public drone library: types, behaviors, target sources, safety, controllers, simulation |
| `resources/functions/drone/mavlink.ts` | Small verified MAVLink v1/v2 common-message codec |
| `resources/functions/drone/udp.ts` | Bun UDP adapter, imported explicitly on the server only |
| `resources/functions/drone/camera/` | TypeScript tracker, session, API and a small Picamera2 acquisition helper |
| `resources/functions/drone/controls/` | Simulated cascaded multirotor control, quad-X allocation, physics and modeled sensors |
| `resources/functions/drone/estimation/` | Owned tilt, GNSS local-position filter, pressure height, health and replay |
| `resources/functions/drone/sensors/` | Typed sensor stream, calibration, clocks, health and capture/replay |
| `resources/functions/drone/drivers/` | Explicit ArduPilot/PX4 factories and mode profiles |
| `firmware/runtime/` | Allocation-free C++17 Pico 2 neutral-only bench firmware and wire protocol |
| `resources/functions/drone/public-safety/` | Authorized incident access, custody retention, managed exports, handover, purge and execution |
| `resources/functions/drone/navigation/review/` | Authenticated patrol review, approval and consumption workflows |
| `resources/functions/drone/x500/` | X500 v2 and Raspberry Pi 5 doctor, USB discovery, PX4 review, budget and bench snapshots |
| `resources/functions/drone/openfarming/` | Receive-only flight recording and Open Farming upload client |
| `resources/functions/drone/shared/` | Shared plain-data validation, CSV, SHA-256 and browser file utilities |
| `resources/components/` | Reusable stx simulator, operating-envelope and hardware components |
| `resources/views/index.stx` | Mission workspace |
| `app/Commands/Simulate.ts` | Native Buddy command |
| `app/Actions/DroneStatus.ts` | Read-only capabilities Action |
| `routes/api.ts` | Typed capabilities, camera, public-safety incident and patrol-review API routes |
| `examples/custom-behavior.ts` | Example extension point |
| `tests/` | Behavioral, controller-lifecycle and protocol tests |

The application uses published Stacks packages, stx templates, and ts-css utility styling.
The scaffold's retained `storage/framework/defaults/` files are framework defaults, not drone logic.
No database is needed for the transient simulator. Add a native Stacks model and model-derived
migration when adding persisted aircraft profiles or flight records.

## Write a behavior

```ts
import { defineBehavior } from './resources/functions/drone'

const stayNorth = defineBehavior({
  name: 'stay-north',
  velocity: ({ telemetry, target }) => ({
    north: (target.position.north + 12 - telemetry.position.north) * 0.5,
    east: (target.position.east - telemetry.position.east) * 0.5,
    down: (-12 - telemetry.position.down) * 0.5,
  }),
})
```

Use `createSimulator({ behavior: stayNorth })` to test its motion, or pass it to
`createController(adapter, stayNorth, { targetId: 'pilot' })`, feed the
selected target, and explicitly renew a short autonomy lease. See [the API](docs/api.md).
Every requested velocity passes through `decide()`. Custom behavior is trusted synchronous code;
run untrusted code outside the flight process.

## Build the aircraft

Buy the [US & Germany/EU X500 buying guide](docs/x500-buying-guide.md) or detailed [parts list](docs/hardware.md) around the Pi you already own, then follow
[the Pi bring-up guide](docs/raspberry-pi.md). Budget approximately **$1,100-1,350 before tax and shipping**
for a complete starter bench and airframe, with local Remote ID requirements budgeted separately.
Prices are estimates except where explicitly marked as observed listings.

The current development split is the Stacks application on the Pi plus your chosen external
autopilot on a dedicated Pixhawk. The accepted direction is to replace those firmware layers with
our own implementation through the roadmap. You own the follow logic, behavior extensions, simulation, UI and integration code.
This does not claim that flight-controller firmware, radio firmware, camera firmware, or board designs
were authored here. Owned estimation, controls, authority and mission policy run in simulation;
the native board kernel remains neutral-only. Custom PCB design is not implemented.

## Current boundaries

- Implemented: kinematic follow simulation, configurable envelope, custom behavior hooks,
  monotonic freshness and lease checks, target identity lock, GPS-fix normalization with jump
  rejection, verified MAVLink subset, local UDP receive/transmit tests and receive-only Linux serial telemetry.
- Hardware control is receive-only. No arming, takeoff, mode switching, motor output, or RTL command is implemented.
- SITL commands require the separate explicit runners; `bun run sitl:px4 --enable-sitl` selects PX4. Loopback is an accidental-use guard, not a
  security boundary against another local process or a router forwarding to a physical vehicle.
- Implemented camera path: Picamera2 IMX500 acquisition/inference extraction, bounded JPEG preview,
  TypeScript selected-person association, explicit loss/reselection and an optional visual motion guard.
  Calibrated range/pose-backed selected-point localization and fusion run in simulation; Pi camera,
  depth, heading and physical field qualification remain pending. No automatic person re-identification
  or phone pairing is claimed.
- Owned multi-vehicle physics, raw-sensor estimation, supervised controls, missions, navigation,
  diagnostic journals and domain workflows have explicit simulation evidence. Native board/HIL,
  physical actuator control and whole-runtime restart acceptance remain separate roadmap gates.
- Software envelope prediction assumes immediate ideal velocity response and a stationary target over
  its horizon. It does not model braking, wind, sensor error, moving obstacles, or aircraft dynamics.
- A camera detecting a person does not establish who that person is or their GPS distance.
  First integrate an explicitly paired GNSS/phone target feed, then add calibrated visual/range fusion. The current 2D image observation stays separate.

Read [architecture and failure behavior](docs/architecture.md), [validation evidence](docs/validation.md),
and the [flight-development checklist](docs/flight-development.md) before extending control.

MIT. Maintained by Chris Breuer.
