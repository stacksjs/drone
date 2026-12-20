# Synthetic airborne environmental sampling

This partial [issue #27](https://github.com/stacksjs/drone/issues/27) workflow acquires a scalar synthetic cell index through the owned multirotor mission, sensor, estimator, control and authority runtime. It includes calibration records, capture-time position, conditional uncertainty, unsigned provenance and reproducible local export. The unit `U` describes the digital fixture only. Physical atmospheric sensing, wildlife detection and operational authorization remain unqualified.

```sh
./buddy environment:simulate
./buddy environment:simulate --profile sensor-loss
./buddy environment:simulate --profile site-closure
./buddy environment:simulate --profile wildlife-sighting
./buddy environment:simulate --output /tmp/new-environment-dataset
```

The native Stacks command prints one bounded JSON summary. A demonstrated expected fault can exit 0 with `qualified:true` while preserving the native mission's `aborted` status and reason. Inspect both fields. An undemonstrated fault, unqualified nominal run, invalid input, unavailable result or output failure exits 1. `--output` requires a new destination with an existing parent. There is no overwrite or implicit retry.

The TypeScript library exposes `simulateEnvironment({ profile })`, `validateEnvironmentRun(run)` and `environmentSummary(run)` under `resources/functions/drone/environment/runtime.ts`. `writeEnvironmentDataset(directory, input)` creates and validates one fresh owned run before publishing. It never publishes a caller-supplied run.

## Mission and instrument

One native seven-task mission takes off, moves to a low sampling dwell, climbs to a second dwell, returns and lands. The plan uses a 100-second finite horizon and the existing 92-second worst-case mission/energy budget. Body dynamics run at 4 ms and the virtual instrument at 20 ms after the 600 ms support warmup. Sensor transport remains 60 ms, with a capture every 100 ms. Collection stops when the native runtime terminates; no post-retirement plant tail is fabricated.

The fixture's field is `40 + 2*north + east - 3*down + 4*sin(2*pi*t/10000)` U in fixed LOCAL_NED meters and milliseconds. The virtual detector has zero lever arm at the structural body origin. A discrete zero-order-hold cell with a 0.4-second time constant starts at the first actual render's field value. The 16-bit ADC uses 911 offset counts and 103 counts/U. Three reference standards determine calibration; separate held-out values and independent discrete convolution test the numerical model.

The conditional value bound is `0.01 + 0.5/103 + 0.25`, approximately 0.264854369 U, under the declared reference, quantization and clock/slew assumptions. It applies to the filtered cell state. Capture-time estimated position, covariance and source epochs accompany each admitted observation. The fixed origin is latitude/longitude 0/0 with WGS84 ellipsoid height 100 m; these coordinates are synthetic. Model payload mass, power, drag and rotor wash are not qualified.

## Faults and review

`sensor-loss` suppresses detector captures from 5,000 ms and demonstrates stale admission/native abort at the declared 5,060 ms deadline. `site-closure` applies a collection-policy revision at 8,000 ms, checks current estimated position with its uncertainty margin and requests native abort before later collection. It does not mutate the native mission geofence. `wildlife-sighting` reports one declared operator nest sighting at 8,000 ms, 0.88 m ahead of the vehicle on its way to the low dwell. The wildlife guard below, with the zones' position inflation, puts the vehicle inside the 1.1 m exclusion and requests native abort at that observe. Only this profile's policy carries the `wildlife` fixture, so the other profiles' runs and exports are unchanged. Both cases retain earlier genuine airborne observations, causal retirement records and zero current board commands, without claiming a subsequent physical landing.

The initial declared zone and later site closure demonstrate collection constraints only. Wildlife disturbance distances, detected wildlife, anti-poaching authority and real site authorization remain unverified. Every result requires human review. The custody chain consists of unsigned content-linked digital observation records; it supplies no authenticated physical sample identity or transfer.

## Wildlife disturbance and anti-poaching observation

`environment/wildlife.ts` enforces wildlife constraints that a site declares. It does not decide what
is safe for an animal: every distance, speed and descent rule comes from the site's permit, the
species guidance that applies there and the responsible ecologist.

For each declared species, `createWildlifeGuard` holds:

- a horizontal exclusion radius that applies below a declared height above the animal,
- an approach band outside it where closing speed is capped,
- whether descending over the animal is allowed inside exclusion plus band,
- a movement speed that grows the exclusion of a sighting nobody has refreshed.

`check(nowMs, position, velocity)` returns `withdraw` with a unit direction away from the deepest
violated exclusion, `restricted` with the speed cap inside a band, or `clear`.
`checkRoute` refuses a planned path that crosses any current exclusion before flight. Time must not
run backwards between checks.

Sightings from an operator or a detector constrain flight as soon as they arrive, and nothing
expires on its own. A detector sighting stays listed in `pendingReview()` until an identified
human reviews it. One immutable review per sighting confirms or rejects it, and the reviewer must
differ from the reporter. A rejection removes the constraint and that sighting identity cannot
return. An identified operator can also clear a sighting with a reason, for example after seeing
the animal leave. `record()` keeps the policy revision, sightings, reviews and clearances.

`admitPersonObservation` records an observation of a person only under an
`AntiPoachingAuthorization`. The authorization must come from an authority other than the operator,
name the operator, a circular area, a window of at most 24 hours and a retention period. Both
observer and observed positions must be inside the area. An admitted record is always pending
human review, never infers identity and triggers no automated action. Without a matching
authorization the observation is not recorded.

The sampling mission uses the guard in its `wildlife-sighting` profile; a withdraw decision requests
native abort and an approach or descent violation does too. Its 1 m fixture exclusion is scaled to
the small synthetic site and is not a disturbance distance for any species. No real sightings,
detector, species distances or permits have exercised the guard.

## Physical sample custody

`environment/custody.ts` keeps a signed custody log for a physical sample taken during a run.

- **Binding:** the first event, `collected`, carries the sampling observation's hash, its digital
  custody link, the calibration hash, the estimated position and a position sigma.
  `custodyCollection` builds it from a run and refuses a link that belongs to another observation.
- **Signing:** every event is hash-chained to the one before it and signed with Ed25519 by the key
  of whoever acts. The verifier takes keys from a declared registry with a role and a validity
  window each. Collection and sealing belong to the vehicle or a field operator, and opening to the
  laboratory.
- **Handoffs:** the holder signs `transferred`, naming the receiver. Only that key may sign the next
  event, `received`, which records the seal it found. Nothing else can happen while a sample is in
  transit.
- **Invalid log:** a changed field, a forged or unknown key, a key used outside its window, a
  dropped or reordered event, the wrong role or a non-holder acting makes the whole log invalid,
  with the index of the first bad event.
- **Ineligible sample:** a seal that doesn't match, a missing seal, a transfer before sealing or an
  opening past the declared holding time leaves the log valid but the sample ineligible for
  analysis.

**Sampler outcomes.** `decideSampleCustody` turns a sampling payload's acknowledgement into one of
three outcomes:

- **Custody opens** only for a confirmed acknowledgement for the commanded container that reports
  the container sealed. The collection is bound to the acknowledgement and the recorded mission
  trace up to it.
- **Container quarantined** for a missing acknowledgement, an uncertain outcome, an unsealed
  container or an acknowledgement for another container. It may hold water from an unknown place,
  so it is neither a sample nor reusable until someone inspects it.
- **Container unused** for an explicit rejection.

Run through the surface vessel's sampler, the `nominal` scenario opens custody, `sample-uncertain`
quarantines on its uncertain outcome and `sample-loss` quarantines on the missing acknowledgement.

The keys and signatures are software only. They show the chain can be checked, not that a real
person held a real key or that a real container was sealed.

## Completed dataset

A successful publication contains exactly five private files:

| File | Content and fixed cap |
| --- | --- |
| `mission.json` | Canonical native replay trace, at most 6,001 rows and 8 MiB |
| `diagnostics.ndjson` | At most 5,001 instrument rows, 512 bytes/row and 3 MiB total |
| `packets.ndjson` | At most 1,001 scheduled packet/disposition records, 512 bytes/row and 512 KiB total |
| `observations.ndjson` | At most 1,001 observation/custody pairs, 2,048 bytes/row and 2 MiB total |
| `manifest.json` | Model, policy, calibration, native outcome, counts, hashes and actual Bun identity, at most 16 KiB |

JSON/NDJSON byte measurements include LF. The five-file aggregate and complete run each have a 16 MiB cap; the CLI summary has a 16 KiB cap. Own-data traversal bounds property keys, encoded JSON string tokens, node count and depth before full serialization. String-token accounting is a subtotal, with separate full-result/file checks. These limits do not establish hard CPU, allocation or peak-memory bounds for arbitrary objects.

The unchanged completed-directory publisher uses exclusive files, private modes, file/directory fsync and a final manifest link. Validation, hashes and all budgets precede destination creation. Existing destinations remain untouched. A final manifest is a content/completion marker, without a hardware power-loss or authenticated-custody guarantee. The manifest embeds a summary with `dataset:null`; only the successful caller receipt includes its destination, final manifest hash and aggregate bytes.

Two fresh nominal exports were byte identical on the same actual Bun version/revision. Cross-version reproduction needs separate evidence. Native mission replay, independent calibration/field/position tests, real source CLI behavior and output-failure handling are covered by the source qualification. Compiled executable and integration CI qualification are separate gates.

Issue #27 remains open. Measured sensors/calibration/clock/heading, custody with real keys, containers and seals, real sightings, species distances and permits, broader payload faults and actual geofence/operational behavior still require implementation and qualification.
