# Two-carrier modeled cargo handover

`simulateCargoFleet()` in `resources/functions/drone/cargo/fleet.ts` runs two actual
retained vehicle sessions on the same 4 ms clock. One source point parcel falls onto
a station, follows a finite powered rail, enters an initially empty receiving body,
and then flies the receiver's own delivery and return route.

This is a bounded fictional simulation, with physical outputs inhibited. It does not
qualify an aircraft, station, recipient identity, electrical endurance or BVLOS service.
The [single-carrier guide](cargo-delivery.md) retains the wider operations evidence case.

## Native command and exit status

```sh
./buddy cargo:fleet
./buddy cargo:fleet --scenario receiver-primary-link-loss
./buddy cargo:fleet --scenario receiver-both-links-loss
./buddy cargo:fleet --scenario receiver-host-loss-before-intake
./buddy cargo:fleet --scenario intake-receipt-loss
./buddy cargo:fleet --scenario receiver-joint-shift-before-intake
./buddy cargo:fleet --scenario receiver-navigation-loss-during-rail
./buddy cargo:fleet --scenario source-kill-after-station-receipt
./buddy cargo:fleet --scenario receiver-kill-after-intake
./buddy cargo:fleet --scenario receiver-pad-motion-during-rail
./buddy cargo:fleet --scenario receiver-containment-breach-after-intake-receipt
./buddy cargo:fleet --scenario receiver-navigation-degraded
./buddy cargo:fleet --scenario source-holds-after-delivery
./buddy cargo:fleet --scenario source-silent-after-receiver-departs
./buddy cargo:fleet --scenario source-blocks-delivery-route
./buddy cargo:fleet --scenario source-blocks-route-in-flight
./buddy cargo:fleet --scenario intake-receipt-loss --inspect
./buddy cargo:fleet --fail source:kill:12500 --inspect
./buddy cargo:fleet --receipt delivery:late:400 --inspect
./buddy cargo:fleet --fail source:kill:12500,receiver:host-loss:20000 --receipt station:foreign --inspect
```

The command emits one JSON line, at most 16 KiB. Exit 0 means the modeled routes and
captured custody completed. Exit 2 retains an incomplete modeled outcome. Exit 1 means
invalid input, execution or output failure. The standalone `drone cargo:fleet` command
uses the same native Stacks definition. `cargoFleetSummary(run)` projects observed
results without serializing the full runtime journals.

The library accepts only an optional own-data `scenario` declaration from this finite
set. It does not yet accept arbitrary fleet geometry, vehicle count or hardware transports.

## One world, two authority owners

Carrier A uses raw boot 101 and authority session 201. Carrier B uses raw boot 102 and
session 202. Both use the fixed synthetic WGS84 origin 0, 0, 100 and LOCAL_NED, with down
positive. These are distinct model identities, not authenticated identities or distributed
clock qualification. Each retains its own raw IMU/GNSS pipeline, estimator, mission,
controller, output watchdog and primary/backup radio observer.

A begins at [0, 0, -0.1] m with a 0.1 kg body-forward point at 0.08 m. B begins at
[3, 2, -0.1] m with a declared empty joint. The first site is [3, 0, 0] m and the final
recipient site is [6, 2, 0] m, or [10, 2, 0] m in the two `source-blocks` scenarios, each with a 0.35 m horizontal acceptance disc. Both bodies
use the declared flat -0.1 m ground datum; the parcel capture plane is down 0. No landing
gear, collision/contact geometry, wind/weather envelope or surveyed field is inferred.

The receiving task holds its declared pad with neutral motor commands from its first
frame. It does not preload mass. Flight policy consumes the owned estimator and modeled
sensor captures. Physical joint geometry is used only inside the modeled mechanism's
contact operation; it is not supplied as a flight-controller positioning oracle.

## Transfer and custody

1. A's existing release coordinator requires current observed site/recipient/load evidence
   and its own mission scope. The world checks actual same-epoch host availability,
   supervisor boot/session, current lease, recent policy and pending command before separation.
2. The actual separation event supplies the point to the [station actor](cargo-station.md).
   Free fall retains the within-step impact epoch, impulse and mechanical loss. Only after
   A confirms station custody does the rail start toward B's declared current joint.
3. B's intake coordinator requires 26 distinct qualified captures spanning at least 500 ms,
   its boot/reference, healthy estimator/gyro, conservative pad uncertainty, contact, stopped
   motors, a clear site and the captured ready-station parcel/source event. It issues one
   modeled grant, valid for at most 40 ms and within the pending task deadline.
4. On a later 4 ms epoch the mechanism independently checks B's actual host availability,
   current supervisor boot/session/lease, recent policy, exact pending command and neutral
   outputs. It consumes the station's departure once and calls actual `attachParcel` at
   B's current joint. A refused point enters the world's separate loose-parcel actor and continues
   ballistic motion to the declared capture plane. It is not copied back, repositioned
   onto the joint or silently retried.
5. A later B sensor capture must report that actual intake event, source event, mass and
   mechanism epoch. Its capture pose and command scope produce the receipt ACK. Requesting
   or granting intake is not confirmation. Only then does B take off with changed mass/CG,
   release the point at the final site and complete captured recipient custody and landing.

The grant's session declaration alone cannot establish authority. The physical-world
check uses the live retained runtime at the actual operation epoch. Host loss can leave
an old supervisor snapshot saying `autonomous`; it still blocks the intake mechanism.

Physical ownership and captured custody are separate records. The world mass ledger reads
the actual body/actor masses after transitions and at 20 ms intervals. It retains one
0.1 kg point and 3.1 kg total mass, with reported maximum numerical error. Historical
separation/departure records are evidence copies, not additional physical owners. The
station reports mechanical work; each vehicle's reserve remains the shared longest-path
**declared power budget**, not measured Wh or an electrical model.

## Bounded model cases

| Scenario | Expected result | Parcel and authority outcome |
| --- | --- | --- |
| `nominal` | Completed | A to station to B to final parcel, with three separate captured custody stages |
| `receiver-primary-link-loss` | Completed | Receiver primary stops during station handling; its independently captured backup preserves authority |
| `receiver-both-links-loss` | Incomplete | Receiver link freshness expires and authority fails; finite station braking retains the parcel while A continues |
| `receiver-host-loss-before-intake` | Incomplete | Host stops 4 ms after the actual grant; no physical intake, independent board expiry and station retention |
| `receiver-joint-shift-before-intake` | Incomplete | A 0.4 N force for one 4 ms step shifts the actual joint before intake; strict coincidence refuses it, the loose point falls, and B lands its counted alternate empty |
| `intake-receipt-loss` | Incomplete | Actual intake occurs but its receipt fields are withheld; B retains the mass and lands its counted alternate without claiming custody or making a second delivery |
| `receiver-navigation-loss-during-rail` | Incomplete | GNSS capture stops 4 ms after actual rail start; receiver navigation expires, station brakes and retains the point, and A continues |
| `source-kill-after-station-receipt` | Incomplete | Source kill follows its captured station receipt and A goes silent. B takes the parcel, waits 25 s on its pad and ends there with it, because it cannot tell whether the way is clear |
| `receiver-kill-after-intake` | Incomplete | Kill follows actual intake by 4 ms, before receipt capture; B retains the attached mass with uncertain custody and no final release |
| `receiver-pad-motion-during-rail` | Incomplete | A declared constant 4 N northward force moves B; native receiving interlocks stop its mission before fence breach or intake, and the station brakes |
| `receiver-containment-breach-after-intake-receipt` | Incomplete | After captured intake, an 8 N northward force ramps over 2 s. B's qualified estimated position breaches its 12 m fence; authority fails and outputs neutral while attached mass and received custody remain |
| `receiver-navigation-degraded` | Completed | B flies the whole handover with GNSS noise, IMU noise and bias, and 10 ms jitter, the same errors as the single-carrier case |
| `source-holds-after-delivery` | Completed | A stops above the station for 15 s after its delivery. B waits on its pad for 9 s until A has left, then delivers. They stay 3.4 m apart in the air |
| `source-silent-after-receiver-departs` | Incomplete | The same slow A stops reporting once B is leaving. B holds in the air for 25 s, then lands at its alternate with the parcel |
| `source-blocks-delivery-route` | Completed | After its delivery A is sent to wait beside B's route for 55 s. B plans a way round it before takeoff, delivers and lands before A leaves. They stay 3.3 m apart in the air |
| `source-blocks-route-in-flight` | Completed | A waits clear of the route and moves into it just after B starts its delivery leg. B holds in the air for 8.5 s, plans a way round, delivers and lands before A leaves. They stay 3.3 m apart in the air |

The loaded containment case explicitly opts into the existing `fixture-imu` position
prediction model, including its assumed initial north heading and synthetic uncertainty.
It uses the actual raw IMU/GNSS feed and the native estimator/fence checks, with no
substitution of plant position into policy. The receiver force is a declared world-NED
model input, retained as `forceN` and `forceRampMs` in the fault report. It continues
through the independent neutral tail. A neutral command cannot stop momentum or an
ongoing external force; this case demonstrates fence-breach detection and inhibition,
not guaranteed physical containment. The pad-motion case uses the same real body-force
path and is stopped earlier by receiving contact/speed/anchor interlocks.

Radio observations retain capture, receipt, sequence and scope, with 1 ms clock uncertainty
and 20/40 ms primary/backup delays. Failure stops new packets rather than restamping a
connected fixture. Link loss takes effect through the declared freshness contract.
Vehicle host termination retains a 1,000 ms independent board/plant tail. The other peer
continues its own mission. Both routes and their failure alternatives count toward the
native finite graph/reserve budget; the world is bounded by the 180 s host limit and tails.

Both carriers correct tilt and gyro bias in flight from [GNSS acceleration](estimation.md). Without that,
B's bias built up while it waited a minute on its pad, and it left its 12 m fence within five seconds of
takeoff. The loaded containment case keeps its own IMU position model for B, which does not combine with
that correction.

## Keeping the two carriers apart

B uses the [crossing rule](cargo-crossing.md#the-rule) against A's delayed reports, with 2.5 m between them.

- **On its pad:** B waits with its motors off while A's leg comes too close to its own way out, or while A is
  silent. After 25 s it ends its mission there and keeps the parcel. This also covers leaving empty for the alternate.
- **On the way to the site:** B holds in the air for the same reasons. After 25 s it lands at its alternate with
  the parcel.
- **Before takeoff or on the way to the site, with A standing still in the way:** B plans [a way round](cargo-crossing.md#going-round), to the
  site and back, after A has stood still for 3 s. The route keeps 1 m more than the rule asks for, because a carrier
  bows about half a meter off its longest legs in this model. If A stands too close to the pad, as in
  `source-holds-after-delivery`, there is no way round and B waits. B plans once per flight, so if A blocks the
  new route too, B holds and then lands at its alternate.
- **On the detour, out and back:** B can still hold in the air as on the way to the site.
- **On the last leg home, and to the alternate:** B does not hold. It has no better place to wait.

In the other cases A has already landed when B is ready, so B leaves at once. A carrier that landed keeps
reporting where it is parked. One that died says nothing, so B stays on the ground.
The report's `separation` gives the closest distance while both were in the air, measured in the physics. A run
that came closer than 2.5 m is never `completed`.

## Settle uncertain custody after landing

A lost receipt leaves custody `uncertain`, and no later flight evidence can change that. Add `--inspect`
to weigh every place once both carriers have finished:

```sh
./buddy cargo:fleet --scenario intake-receipt-loss --inspect
```

The report adds `reconciliation`. It names one place only when its tag and weight both show the parcel and
every other place is confirmed empty.

| Case | Recorded intake | Inspection |
| --- | --- | --- |
| `intake-receipt-loss`, `receiver-kill-after-intake` | `uncertain` | On the receiver |
| `receiver-host-loss-before-intake` | `uncertain` | At the station |
| `receiver-joint-shift-before-intake` | `rejected` | On the ground, which the record did not show |
| A carrier that is still moving | Any | Unresolved, because it was not weighed |

The original record stays in the report. The inspection starts no flight and repeats no transfer. A parcel
that is not with the recipient needs a new mission. In code, `inspectCargoFleet` produces the modeled
readings and `reconcileCargoCustody` checks any set of readings, including contradictory ones. The scale,
tag and inspector are modeled and nobody's identity is checked.

## Fail either carrier at any moment

`--fail <carrier:kind:ms>` runs the nominal handover and fails one carrier for good at the chosen time. The
carrier is `source` or `receiver`, and the time is in milliseconds, in steps of 4. In code this is
`simulateCargoFleetFailure({ carrier, kind, atMs })`. It cannot be combined with
another `--scenario` or saved halfway.

| Kind | What stops |
| --- | --- |
| `kill` | The kill switch is active, so the motors stop |
| `host-loss` | The flight computer goes silent and the board lets its outputs expire |
| `position-loss` | No more position fixes, so the estimate runs out |
| `rc-override` | A pilot takes over. The software lets go at its next authority check, within 20 ms, and never takes the carrier back. The model has no pilot, so nothing flies it after that |

| When it fails | Where the parcel ends | What the record says |
| --- | --- | --- |
| Source, before it lets go | On the source | `not-released` |
| Source, after it lets go and before its receipt | At the station | `uncertain`, so the station does not move it |
| Source, after its receipt | On the receiver | Received. The receiver cannot tell where the source is, so it does not deliver |
| Receiver, before it takes the parcel | At the station | Intake `rejected` |
| Receiver, after it takes the parcel and before its receipt | On the receiver | Intake `uncertain` |
| Receiver, on the way out | On the receiver | Intake `received`, delivery `not-released` |
| Receiver, after it lets go and before its receipt | At the recipient | Delivery `uncertain` |
| Receiver, on the way home | At the recipient | Delivery `received` |

`tests/unit/cargo-fleet-failures.test.ts` fails each carrier in each way at several of these stages. Mass is
conserved, no record claims a parcel that did not arrive, and the inspection either finds the parcel or names
the failed carrier as still moving. The other carrier always ends on the ground with its motors off.

If the parcel never comes, the receiver gives up at its 60 s deadline and lands at its alternate. A failed
carrier falls where it is: this model has no parachute, no gliding descent and no ground contact forces.

## Late, foreign and replayed receipts

`--receipt <transfer:kind[:ms]>` runs the nominal handover and spoils the receipt of one transfer: `station`,
`intake` or `delivery`. The parcel itself moves as usual. In code this is
`simulateCargoFleetReceipt({ transfer, kind, delayMs })`. It cannot be combined with
another `--scenario` or saved halfway either.

| Kind | What the carrier sees | Result |
| --- | --- | --- |
| `late` | The right receipt, the given time after it should arrive | Accepted in time, otherwise `uncertain` |
| `foreign` | A receipt that names another transfer | `uncertain` |
| `replayed` | An earlier transfer's receipt until the right one exists | `uncertain`, even though the right one follows |

The carrier's request to let go expires after 1.5 s, and the parcel needs about 0.5 s of that to fall. The
receiver waits about 0.16 s for its intake receipt. A receipt after that changes nothing: the record stays
`uncertain`, the carrier lands at its alternate and an inspection finds the parcel. While the station
receipt is uncertain, the station does not move the parcel and the receiver never takes it.
`tests/unit/cargo-fleet-receipts.test.ts` covers each kind at each transfer.

## Two things at once

`--fail` takes two failures separated by a comma, and `--receipt` can be added to either form. In code this is
`simulateCargoFleetFaults({ failures, receipt })`, with up to two failures and one receipt or `null`.

The rules above still hold: mass is conserved, no record claims a parcel that did not arrive, and an inspection
finds the parcel or names a failed carrier that is still moving. A carrier that has not failed itself lands with
its motors off. If both carriers fail, neither has to land in a chosen place. A failure set for after a carrier has
finished changes nothing: the source is done about 23 s into the nominal handover.
`tests/unit/cargo-fleet-double-failures.test.ts` covers pairs of failures, and failures after a spoiled receipt.

## Retained world and explicit transport decisions

`createCargoFleetSession()` exposes `step`, `snapshot`, `decide`, `result` and
idempotent `close`. The one-shot `simulateCargoFleet()` uses that same world. Each
step requires exactly the next 4 ms epoch, starting at zero. Both retained vehicle
sessions, station and single physical point advance together. Snapshots are detached;
`result()` requires a terminal world and returns a detached complete report, including
initial loads, fault anchors and transfer history. Mutating a returned report cannot
rewrite later reads. Closing early revokes both actual board models
and reports their current neutral outputs without advancing the plant, changing the
last policy/measurement epochs or claiming that the moving parcel instantly stopped.
A closed world cannot resume. Closing is not a physical settling procedure. To continue
later, [save it first](#stop-and-continue-later).

The exported `CargoFleetOperatorDecision` is a strict, data-only declaration:

```ts
const state = world.snapshot()
if (state.atMs === null || !state.receiver || !state.stationSourceEventId)
  throw new Error('Wait for an active receiver and station event')
const outcome = world.decide({
  version: 1,
  evidence: 'modeled-cargo-transport-decision-v1',
  contextId: state.operator.contextId,
  bootId: 102n,
  sessionId: 202n,
  sequence: 1,
  issuedAtMs: state.atMs,
  reference: state.receiver.reference,
  sourceEventId: state.stationSourceEventId,
  action: 'cancel',
})
```

Call after observing an active receiving task and the actual station source event.
The fresh context UUID separates two otherwise identical worlds; it does not
authenticate an operator. Admission requires the exact world epoch, receiving
boot/session/reference and source event, and the next sequence from 1 through 32.
Accessors, extra fields and extra arguments are rejected. Wrong scope, old clock or
replayed sequence cannot touch the parcel or consume a sequence. A valid scoped
operational refusal does consume its sequence and records its reason. Closure during
declaration capture cannot admit later work. Decision history is bounded to 32 events.

`cancel` consumes any queued physical intake request and asks the station to stop.
Actual finite braking retains position, velocity, mass and work. The receiving mission
keeps its existing task/event deadline; the other carrier continues independently.
Cancellation does not reset an estimator, replace a body or renew a failed lease.

A later fresh `resume` needs the same pending receive task, current native authority,
captured source custody, a fully stopped station and no prior intake grant. The same
point resumes from its actual stopped position, with a new bounded rail duration and
cumulative mechanical accounting. At most eight station resumptions fit within the
original 180 s lifetime. An attempted intake remains uncertain even if cancellation
prevents its queued mechanism from executing; `intake-already-attempted` prevents a
second attempt. No inferred custody repair is performed.

Native Buddy and the copied standalone CLI expose four explicit fictional decision cases:

```sh
./buddy cargo:fleet-control --case cancel
./buddy cargo:fleet-control --case cancel-resume
./buddy cargo:fleet-control --case cancel-after-grant
./buddy cargo:fleet-control --case resume-after-navigation-loss
```

The default `cancel-resume` waits for actual moving transport, cancels it, waits at
least 1 s after its physical stop, then resumes the same receiver session and parcel.
It completes captured intake, final delivery and return. `cancel` retains the parcel
and lets the original receive deadline lead to an alternate. `cancel-after-grant`
withholds physical intake but retains attempted-intake uncertainty and refuses recovery.
`resume-after-navigation-loss` refuses recovery after native navigation authority fails.
These three cases exit 2. The completed case exits 0; invalid input, execution and output
failures exit 1. Each emits one JSON line within 16 KiB, including explicit decision
outcomes, source/receiver scopes and physical ownership. Identity authentication and
physical outputs remain disabled. These are fixed simulation declarations, not an
interactive control server or an arbitrary fleet mission interface.

## Stop and continue later

```sh
./buddy cargo:fleet-checkpoint --scenario source-holds-after-delivery --at-ms 30000 --output handover.json
./buddy cargo:fleet-restore handover.json
```

The first command runs to that moment, saves a new private file and stops. The second opens the file and runs to
the end, with the same exit codes as `cargo:fleet`. In code, `saveCargoFleet(world)` returns the text and
`restoreCargoFleet(text)` returns a world that takes its next step 4 ms later.

The file holds the scenario, the time, the operator decisions so far and a SHA-256 digest of the state. It holds no
positions or sensor data. Restoring replays the run from its start, which takes about a second here, and continues only
when it reaches exactly the saved state. The restored run then ends the same as one that never stopped.

- **Refused:** a changed file, a finished or closed run, and a build that no longer reaches the saved state.
- **Not noticed:** a build that behaves the same up to the checkpoint and differently after it. Use the same build.
- **Decisions:** used sequence numbers stay used. The file is not signed, and it restores no authority on real hardware.

## Evidence and remaining work

`tests/unit/cargo-fleet.test.ts` exercises actual two-session physics, intake mass changes,
source/receiver scopes, same-epoch admission, captured receipt ordering, retained mass,
backup continuation, both-link braking, the host/grant gap and uncertain loaded diversion.
`tests/unit/cargo-fleet-cli.test.ts` executes the native Buddy command and its bounded wire.
`tests/unit/cargo-fleet-operator.test.ts` exercises same-session recovery, braking,
foreign/stale/replayed decisions, close reentry, retained output observations and the
grant/execution gap. `tests/unit/cargo-fleet-failures.test.ts` fails either carrier at each stage, `tests/unit/cargo-fleet-receipts.test.ts` spoils each receipt, and `tests/unit/cargo-fleet-double-failures.test.ts` combines them. `tests/unit/cargo-fleet-control-cli.test.ts` exercises native command
exits and bounded reports. `tests/unit/cargo-fleet-checkpoint.test.ts` stops and restores runs at five phases and
with operator decisions. `scripts/qualify-cargo-fleet-cli.ts` exercises all sixteen scenarios (one nominal, eleven fault or
degraded cases, and four cases with a slow or blocking source), four operator cases, four inspections and two stopped runs through a copied standalone binary outside the
checkout and retains output hashes and factual outcomes.

These cases do not cover a complete fleet fault envelope. Three or more failures, manual
intervention at every phase, broader navigation degradation and containment campaigns,
general rendezvous and richer fleet planning
remain open under [#25](https://github.com/stacksjs/drone/issues/25) and its dependencies.
A holds nothing back for B, and there is no third aircraft. The wider measured hardware, endurance and operational evidence requirements remain open.
