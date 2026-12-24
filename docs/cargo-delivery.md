# Modeled cargo delivery

The owned quadcopter runtime can execute a delivery mission with a carried point mass,
captured release observations, receiver confirmation, a finite alternate landing and two
modeled communication sources. The raw IMU/GNSS feed, estimator, controls, authority and
independent output watchdog are the same paths used by the other owned vehicle profiles.
ArduPilot and PX4 are optional drivers and are not used by this simulation.

This is software simulation. Physical outputs remain inhibited and identity is not
authenticated. A modeled receiver receipt does not establish a real recipient, hardware
release, package condition, safe aircraft operation or authorization for BVLOS transport.

## Run a declared mission

```sh
./buddy cargo:mission examples/cargo-delivery.json
./buddy cargo:mission examples/cargo-delivery.json --scenario site-blocked
./buddy cargo:mission examples/cargo-delivery.json --scenario after-release-host-loss
```

The standalone `drone cargo:mission` command has the same arguments. The request file is
required. It contains a complete `CargoDeliveryConfiguration`, as shown in the repository's
[fictional example](https://github.com/stacksjs/drone/blob/main/examples/cargo-delivery.json).
There is no inferred destination, parcel, alternate, power declaration or farm location.

| Field | Declaration |
|---|---|
| `version`, `id` | Version `1` and an ASCII mission identifier, at most 40 characters |
| `delivery.origin` | The synthetic feed's fixed WGS84 origin: latitude/longitude `0,0`, ellipsoid height `100` m |
| `delivery.site` | Explicit site, recipient and container identifiers, `positionM` and capture radius |
| `delivery.releaseHeightM` | Height above the receiver plane, from 0.3 to 3 m |
| `load` | Point mass greater than zero and at most 0.25 kg; body-forward offset from -0.1 to 0.1 m |
| `alternateM` | An explicit LOCAL_NED landing point on the modeled zero-down ground plane |
| `power` | `availableWh`, conservative `maxW` and `reservePercent` |

Down is positive. The receiver and alternate down coordinate must be zero. The carrier
starts and returns at the local origin. Its modeled structural datum rests 0.1 m above
the ground; qualified contact, rather than an invented exact zero position, completes
landing. Sites and routes must fit the existing 12 m horizontal and -5 to 0 m down fence.
This flat local world does not implement real terrain, arbitrary geodetic origins or
long-range navigation.

Site radius is 0.1 to 2 m. Site and recipient identifiers use lowercase ASCII letters,
digits and hyphens, beginning with a letter, at most 64 characters; the container is
limited to 40 characters by the carried-body model. Records reject extra fields,
accessors and missing values. Tuples require three finite own data elements.

The complete owned mission validator checks normal and alternate graph duration and
reserve before a plant is allocated. The graph includes takeoff, destination, one
material-drop request, return/landing, and a one-way alternate approach/landing after
payload failure. No failure path retries release. Its fixed task deadlines give a worst
case of 81,520 ms. The declared power ceiling must be at least 600 W; native mission
capacity, reserve and power ceilings still apply.

The example's 150 g parcel is 0.04 m aft of the structural datum. Its destination is
`[2, 1, 0]`, release height 1.2 m, alternate `[-1, 1, 0]`, and budget 50 Wh/700 W/35%
reserve. These are modeled declarations, not a recommended physical aircraft load.

## Outcomes and command delivery

`cargo:mission` returns one compact JSON document, at most 16,384 UTF8 bytes including
its final LF. It retains the admitted configuration, actual outcome, load, parcel,
custody, link events, reserve budget and final board/authority observations.

- Exit 0 requires a matched scenario, received custody and actual modeled carrier
  landing completion with neutral outputs.
- Exit 2 retains a modeled diversion, blocked/incomplete mission, host loss or an
  unmatched scenario. Received custody can coexist with a later carrier failure.
- Exit 1 covers invalid input, rejected admission, unavailable results and output
  failures. The handler attempts one fixed diagnostic without caller data.

The request is a regular file bounded to 16,384 bytes, decoded with strict UTF8. A final
symlink is refused; parent paths are followed. Reading is not path authorization or an
atomic snapshot of concurrent file mutation. Accept results only after both streams
reach EOF and the actual exit status is known. A failed output write can leave a prefix.
JSON parsing uses native last-key-wins semantics. The CLI does not persist a full runtime
journal, canonical signed request or authenticated output.

The existing `cargo:deliver --scenario <name>` command remains a set of closed
demonstrations with its original 100 g forward load. It exits 0 for matched fault
demonstrations as well as the matched nominal route; it does not mean a parcel was
delivered. Invalid input, unmatched demonstrations and output failures exit 1.
The separate [load bench](cargo-load.md) retains its original characterization contract.

## Release and custody

The shared payload port observes qualified delayed measurements, not current plant
truth. Release requires current authority, matching site/recipient evidence, attached
load, stable geometry and 26 distinct fresh captures. Both received observations and
source captures must span at least 500 ms. Retained packets, retiming, clock/reference
changes, stale gyros or scheduler gaps break readiness. Attitude, position, covariance,
issue-time position, task, reference and bounded command lifetime are checked.

The mechanism is dispatched at most once. Command intent, captured open/jammed state,
receiver confirmation and carrier completion remain different observations. A policy
refusal cannot become received custody through ambient receipt fields. Dispatch failure
remains uncertain; uncertain/rejected terminal acknowledgements cancel the scoped
operation before clearing it. Authority loss and close also cancel it idempotently.

The model separates the actual point mass without resetting the carrier's motion,
estimator or controller. The parcel follows a ballistic point trajectory to a plane.
A receiver within the declared radius produces a fictional delayed receipt, which is
then captured and transported. This model has no parcel drag, wind drift, deformation,
collision scene, receiver authentication or measured release mechanism.

## Links and failures

`createRedundantVehicleLinks` selects primary then backup for one captured vehicle,
boot and session scope. It rejects foreign scope, replay, stale/future captures and
invalid clock uncertainty. Age includes uncertainty and preserves the original capture
epoch. Loss of both sources latches, including across an unobserved gap. A late packet
does not silently restore authority. Labels are correlations, not authentication.
The cargo fixture remains one carrier with boot 55/session 123; failover between its
links is not fleet handover.

Named cases include recipient absence, site blockage, mechanism jam, receipt loss,
foreign receipt, primary/both-link loss, independent containment and faults during
the alternate. Position, IMU, vehicle-sensor, RC, kill and host-loss cases also remain.
The command's help lists every exact name.

`after-release-` cases cover host, position, IMU, vehicle-sensor, RC, kill and both-link
loss. `after-receipt-` cases cover host, kill and position loss. Injection starts 20 ms
after the policy first observes the matching mechanism-open or received-custody state,
rather than at a guessed mission time. `faultInjection` retains the observation, source capture, event, actual
trigger and final physical epochs. An unreached anchor stays null and unmatched.

These phase cases add a 1,000 ms independent settling probe after host execution ends.
Only the board and physical plant continue; sensors, estimator, mission, payload and
authority do not run. A parcel can reach the receiver in that interval while custody
stays uncertain because no host received its receipt. A prior confirmed receipt remains
received if the carrier later fails. Ground contact in a settling probe is not controlled
carrier landing. After host loss the reported authority is its last stale snapshot,
while the independent board expires its output lease.

## Library interface and energy limits

Import `planCargoDelivery` from `resources/functions/drone/cargo/plan.ts`,
`simulateCargoDelivery` and `cargoDeliverySummary` from `cargo/delivery.ts`, and
`createCargoDeliveryCoordinator` from `cargo/coordinator.ts` under the same drone folder.
The simulator accepts `{ configuration, scenario? }`; omitting configuration selects
only the named demonstration fixture. The planner requires a complete declaration.
The coordinator implements the existing `VehiclePayloadPort` over an explicitly modeled,
synchronous mechanism adapter and returns detached custody/readiness snapshots.
Full simulation results retain the complete runtime path and replayable mission trace.

Admission still uses the declared maximum-power budget: the worst normal or
alternate graph plus the reserve must fit `availableWh`. In flight, a fictional
electrical model then charges the pack from the motors' actual thrust, so a
heavier parcel costs more until it is released. The mission reserve and authority
checks use that observed charge, with its age counted against it.

| Example route | Mean power with parcel | After release |
| --- | ---: | ---: |
| 50 g | 133.9 W | 126.1 W |
| 150 g | 145.1 W | 126.1 W |
| 250 g | 157.3 W | 126.2 W |

`energy.modeled` reports the energy used and both means. `energy.worstCaseRequiredWh`
remains the admission budget. The law is 12 W plus 4 W per motor for each newton of
thrust to the power 1.5, with a 20 to 24 V pack and 0.04 ohm. It is not an identified
motor, propeller or cell, and it predicts no temperature or endurance. Because
consumption cannot exceed the admitted ceiling, an admitted route cannot run into its
reserve in this model. Failures that exceed the ceiling stop the run instead.

## Degraded navigation

| Scenario | Declared sensor errors | Result |
| --- | --- | --- |
| `navigation-degraded` | From the start: GNSS noise 0.05 m and 0.02 m/s, gyro bias up to 0.01 rad/s, accelerometer bias up to 0.1 m/s², noise on both, 10 ms jitter | Delivered and received |
| `navigation-unusable` | From 10 s: GNSS noise 1 m and 0.3 m/s | No release is requested. The carrier stops at the site task's time limit |

The estimator receives these errors and is told their GNSS accuracy. The carrier learns
tilt and gyro bias in flight from [GNSS acceleration](estimation.md). Alignment at
standstill cannot learn a bias smaller than its own noise. That left a steady 0.2 m
offset, and most of eight seeded runs never settled. With in-flight learning all eight
completed. After an unusable-navigation stop the outputs go neutral, which is not a
controlled landing.

## Point-load intake prerequisite

`createReceivingRigidBody` in `controls/physics.ts` adds an empty declared joint for a
future parcel. Supply `expectedPointLoad: { id, massKg, forwardM }`; the mass and offset
bounds match the carried-load model. Its `awaiting` phase has the base body's actual
mass/inertia. `intakePoint()` returns only joint position and velocity, not a parcel or
custody evidence.

`attachParcel({ id, massKg, positionM, velocityMps })` accepts an existing modeled point
parcel only at the current joint position, equal component by component. Identity and
mass must match the declaration. The caller must move its one physical-world parcel
there; this primitive does not transport, copy or globally own it. Malformed own-data
records throw without changing the body. Valid foreign or noncoincident parcels are
refused without consuming the joint.

Capture conserves total linear/angular momentum and applies a perfectly inelastic point
joint. Structural position, orientation and actual motors remain continuous; a non-co-moving
parcel can impart a genuine velocity/angular-rate impulse. Captured mass changes the actual
subsequent dynamics, CG and inertia. The event retains detached before/after state, incoming
parcel and raw kinetic/potential energy accounting. Dissipation is mechanical energy,
not battery Wh or an identified mechanism efficiency. Tiny binary64 negative loss within
the reported numerical tolerance is retained rather than clamped.

The joint accepts once, can later separate through the existing zero-ejection model and
cannot refill after separation. The legacy `createRigidBody` carried-load interface keeps
its original phase/method contract. [ADR 0036](adr/0036-point-load-intake.md) gives the model
and limits. This primitive supplies no finite-duration contact forces or impact IMU sample,
release/intake acknowledgement, station handling, authorization or fleet custody handover.
Those integrations remain open under issue #25.

## Finite station handling prerequisite

The separate [station actor](cargo-station.md) now retains one released point through
ballistic surface capture, finite powered motion, cancellation braking and one departure
to a declared receiving joint. Its public integration test uses actual source separation
and actual receiving-body intake. The world coordinator must still consume the one parcel,
check the receiver's current authority and produce correlated custody acknowledgement.
This model alone does not implement a fleet mission or qualify electrical endurance.

## Receiving mission task prerequisite

The shared owned mission engine accepts `material-receive` only for quadcopters, with a
non-null `containerId`, a required fixed-origin `positionM` pad anchor and an integer
100 to 60,000 ms timeout. The anchor must be inside the mission fence and on or up to
1 m above its declared zero surface. Normal and optional one-way alternate landing
routes contribute to the longest-path time and declared reserve calculation.

Entering intake immediately creates its scoped pending command, including the first
control frame when the plan starts there. The quad controller uses qualified surface
contact to keep modeled motor commands neutral during intake. This avoids a one-frame
spin-up while waiting for the next mission evaluation. It does not erase existing motor
lag, change mass or generate an acknowledgement.

Mission observations must retain contact, speed at most 0.1 m/s and position within
0.2 m of the pad. Losing these interlocks blocks receipt even if an ACK is present.
A confirmed ACK still needs exact event/task/operation/container/reference correlation,
a capture inside its deadline, freshness and a finite spatial check. ACK position requires
three finite own coordinates; sparse arrays are rejected before acknowledgement handling. Timeout,
foreign scope, rejection or uncertainty can follow a declared counted alternate route;
they never advance the normal takeoff path or retry intake. A late unsolicited ACK
blocks rather than reviving the original command.

`tests/unit/cargo-receive-mission.test.ts` covers the native task and an actually empty
receiving body in its own raw-sensor, estimator and authority runtime. With ACK withheld,
it stays at the declared pad with zero actual motor thrust and no phantom parcel mass.
A caller-invented ACK is not proof of mechanical transfer. The
[two-carrier model](cargo-fleet.md) now binds its receipt port to actual intake, same-epoch
receiver authority and fourteen bounded fleet cases through `cargo:fleet`. The retained
world and `cargo:fleet-control` add same-session station cancellation and bounded
recovery before intake is attempted. An [inspection](cargo-fleet.md#settle-uncertain-custody-after-landing)
settles uncertain custody after landing. General vehicle abort/replan and the wider fault/recovery and operational matrix remain open under #25.

## BVLOS operations evidence


Country and intended operation must be established separately from library support.
Sources below were checked October 24, 2026; inspect their current requirements for the
actual operation. This software issues no authorization.

The FAA's [Part 107 waiver guidance](https://www.faa.gov/uas/commercial_operators/part_107_waivers)
identifies BVLOS and multiple-aircraft operation as distinct waiver subjects. Its
[package-delivery guidance](https://www.faa.gov/uas/advanced_operations/package_delivery_drone)
describes Part 135 certification, airspace authorization and applicable exemption/waiver
work for BVLOS package delivery, with operating-area, communication and collision-avoidance
evidence. A source-code license or simulated receipt supplies none of those approvals.

EASA's [specific-category guidance](https://www.easa.europa.eu/en/the-agency/faqs/operational-authorisation-requirements-specific-category)
distinguishes applicable standard-scenario declarations from national-authority operational
authorizations supported by risk assessment, including SORA/PDRA paths and separate LUC
privileges. A declaration route has its own aircraft and operational conditions.

Before any proposed long-range operation, the operator's evidence case must bind the actual
aircraft, crew, route, containment/alternate volumes, ground risks and authority approvals.
It must address qualified detect-and-avoid and non-cooperative traffic, communication and
navigation coverage/latency/loss, measured endurance and weather, release hardware and
recipient/site procedures, fleet responsibility transfer, emergency response, maintenance
and retained actual logs. These are pending engineering/operations deliverables here.
Two modeled links, selected-person camera tracking and a range obstacle simulation do not
establish an airspace detect-and-avoid system.

[BVLOS operations evidence](bvlos-evidence.md) maps each evidence subject against what this
software does and does not provide, with the rule status as of December 20, 2026.

## Remaining issue scope

[#25](https://github.com/stacksjs/drone/issues/25) remains open for general fleet
handover/recovery beyond the bounded two-carrier model, richer endurance
models/measurements, durable cargo/runtime reconciliation,
physical release/recipient validation and the separate operational evidence case.
The original acceptance scope is not reduced to passing named demonstrations.
