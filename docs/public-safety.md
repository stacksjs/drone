# Owned public-safety collection

Issue [#23](https://github.com/stacksjs/drone/issues/23) requires coordinated search, fire and disaster observation, incident annotations, operator review, team handover, enforced access/privacy/retention and runtime handling of communications, incident boundaries and resources. The collection and runtime foundation connects to authenticated source, observation, review and managed retention APIs. Separately accepted local purge is disabled by default. Recipient-confirmed incident coordination handover and the [authorized read and command workspace](public-safety-workspace.md) connect persisted records to [live synthetic execution and deliberate source admission](public-safety-execution.md). A [sector responsibility ledger](#sector-responsibility) decides team ownership of sectors, and [signed-in members](public-safety-sectors.md) use the same rule in the workspace. Operational qualification remains required work.

The four explicit observation purposes are search and rescue, fire observation, disaster assessment and lawful police observation. There is no identity recognition, automatic person pursuit, detention or enforcement action. Purpose authority and retention are explicit declarations, not established legal authority. All fixtures are synthetic and physical outputs remain inhibited.

## Collection contract

The configuration selects one bounded sector for the existing owned quad survey mission. Other sectors remain unsearched. The planner validates simple polygon boundaries, all straight transit segments including takeoff/return, calibration, the existing mission task/time limits and power budget. The operating boundary differs from the search sector and no-observe zones.

The actual raw sensor, estimator, supervisor, controller, modeled independent board and rigid-body loop execute the survey. A scoped session binds incident, accepted revision and visit in the actual shutter requests and ACKs. Numeric thermal counts and visible RGBA are rendered at the capture epoch, retained by the same acknowledged shutter transaction and joined by session, sequence, reference and exact timestamps. Rendering truth supplies pixels; estimated pose supplies geotags and admission.

Thermal fields are synthetic centikelvin values. They are independent of visible colors and do not identify people, diagnose injuries, measure a real fire perimeter, establish physical radiometry or declare a structure safe. Per-pixel support is explicit: 0 unobserved, 1 observed synthetic ground, 2 privacy masked. A masked pixel is opaque black and has unavailable thermal value zero. Truth-ray no-observe masking happens before shutter storage. This only establishes the synthetic fixture's masking behavior; real pose/registration/uncertainty masking remains unqualified.

Events are emitted synchronously during virtual execution. They expose already observed epochs and confirmed capture identities. They are live within the simulation producer, not an external or wall-clock incident feed. Mutating a consumer event cannot alter the retained run. Consumer exceptions abort the producer, revoke modeled output and prevent publication of a successful recording.

## Incident changes and loss

Native mission instrumentation now accepts qualified per-epoch link and battery samples before supervisor and mission decisions. Supplied battery cannot exceed nominal modeled resources. Missing updates preserve the original timestamp and expire; omissions cannot silently restore resources or refresh link freshness. Invalid, future, stale, regressing or conflicting observations fail closed. Default mission/survey behavior is preserved.

Public-safety loss scenarios are anchored to actual confirmed collection where applicable. Link loss/staleness and battery depletion reach the real authority/mission loop. Incident boundary or endurance revisions invalidate the accepted plan and release targets. They retain the old graph, time/energy accounting and revision record, require a new pilot acceptance, and never silently start a replacement mission. A declared 3-sigma position margin also gates the operating boundary. These are fixture uncertainty assumptions, not measured physical containment.

An abort or authority loss releases targets and sets modeled thrust to zero. This is not a real emergency landing procedure. Physical lost-link/landing behavior requires its own reviewed implementation and measured validation.

## Search effort allocation

The collection mission flies one selected sector. `public-safety/search-allocation.ts` decides
which sector each available searcher should take, using standard search theory.

- **Probability of area:** each sector carries a POA. Whatever the sectors don't hold is the rest of
  the world, which no search here reduces.
- **Detection law:** sweep width W over track length L in area A gives coverage C = W L / A and
  POD = 1 - exp(-C). This is the random-search law, and the conservative one: a perfectly flown
  parallel sweep with a definite detection range reaches min(1, C).
- **Conditions:** a sector condition scales each modality's sweep width, for example thermal through
  canopy against visible.
- **Assignment:** every resource takes one sector per sortie after a round trip from its base to the
  sector centroid. The assignment is chosen exhaustively over up to 4 resources and 16 sectors,
  so it is the best one under the model.
- **Unsupported sectors:** a sector no available resource can add coverage to, because the
  modality's condition is zero or the sector is out of reach, is reported `unsupported`, never
  searched or merely unassigned.
- **After a sortie:** `updateSearchPoa` applies Bayes' rule when nothing was found, moving
  probability away from searched sectors and toward the rest of the world, and the next sortie
  follows it.

An independent check flies a billiard path with a definite-range sensor over uniformly placed
subjects. Over 20 seeds the detected fraction was 0.402, 0.638 and 0.871 at coverage 0.5, 1 and 2,
against 0.393, 0.632 and 0.865 from the exponential law. At coverage 3 a single path starts
re-covering its own lanes: 0.915 against 0.950. So the law can be optimistic for long, poorly
spread tracks, and conservative for planned parallel sweeps.

Sweep widths and conditions are declarations, not measured detection performance, and allocation
does not yet feed the collection mission.

## Sector responsibility

`public-safety/sector-responsibility.ts` keeps an append-only ledger of which team is responsible
for which sector. A sortie plan becomes coordinator offers, and nothing is assigned until a team
accepts.

- **One owner:** a sector has at most one owning team, and a team owns at most a declared number of
  sectors. A handover is an offer to another team while the current owner keeps the sector and can
  still report on it. Ownership moves in the same step as the recipient's acceptance, so there is no
  gap and no overlap. An offer that is declined, withdrawn or expires (default 2 min) changes nothing.
- **Contact loss:** any message from a team counts as contact. After the contact timeout, default
  60 s, its sectors show `out-of-contact` but stay its own. Only the coordinator can revoke them.
  Nothing is reassigned automatically. A revoked team's later reports are refused, and the coverage
  it already reported stays.
- **Coverage and POA:** only the owner can report coverage, which accumulates per sector. The view
  computes POD = 1 - exp(-coverage) and the cumulative probability of success. POA follows by Bayes'
  rule in closed form, which equals applying `updateSearchPoa` after every sortie. Sectors never
  covered are listed as unsearched.
- **Finds:** a reported find marks the sector and suspends new offers and acceptances until the
  coordinator resumes the search. A find changes no probabilities; that is the reviewers' call.
- **Events:** each event carries an id and a time. A repeated id with the same content is a no-op;
  the same id with different content, or a time earlier than the last, is refused.
  `replaySectorLedger` rebuilds the state and fails on any event that no longer applies.

`planAdmittedSectorMission(view, teamId, config)` plans the owned collection mission for
`config.sectorId` only when `sectorCollectionAdmission` admits the team. The team must own the sector
and be in contact, and no find may be under review. Otherwise planning is refused with the reason.

Actors are declared identifiers in this function. [Sector responsibility for signed-in
members](public-safety-sectors.md) runs the same ledger for incident members and stores its events.
Incident coordination and vehicle control stay separate.

## Coordinated incident simulation

`public-safety/incident-simulation.ts` runs a multi-team search sortie by sortie, joining search
allocation and the sector ledger. Each sortie the coordinator allocates over the sectors it may plan,
using the ledger's current POA. It offers each chosen sector to the team whose vehicles were assigned.
That team accepts, flies, reports its coverage and releases the sector. Run
`bun tests/fixtures/public-safety/incident.ts` for the tables below.

- **One team per sector:** where the allocation puts vehicles of two teams on one sector, the team
  with more swept area takes it. The other vehicles are allocated again over the sectors still
  free. Repeated passes are not jointly optimal.
- **Contact loss:** the team accepts, flies and falls silent. Its sectors stay its own and are left
  out of planning, first as owned and then, after the contact timeout, as out of contact. Nothing
  is reassigned until the coordinator revokes. When the team returns, its late report is refused
  for a revoked sector and counted for a sector it still holds.
- **Endurance change:** the vehicle is planned with the endurance it has left. The allocation may
  move it: in the example the halved thermal quadcopter gives the forest to the other team's
  thermal and sweeps the ridge.
- **Boundary change:** a sector that leaves the incident is revoked if owned and left out of
  planning.
- **Detection:** drawn from reported coverage only, POD = 1 - exp(-coverage), with a seeded random
  source. A sortie whose report never arrives counts as no coverage and no detection. A find made
  while out of contact is outside the model.
- **Candidates:** a detection, true or a declared false alarm, becomes an annotation that records
  sector, team and the modalities flown. It suspends offers until review. Review is simulated as
  correct: a true candidate is confirmed and the search ends, a false alarm is dismissed and the
  coordinator resumes. A confirmed find goes to people on the ground; nothing follows, tracks or
  acts on a person.

Two teams each fly a visible and a thermal quadcopter over four sectors (POA 0.35, 0.30, 0.15 and
0.10). Forest conditions reduce visible sweep width to 0.2 and thermal to 0.6.

| Scenario | Sorties | Outcome | POS | What happens |
| --- | --- | --- | --- | --- |
| Nominal, subject in the forest | 2 | found at sortie 1 | 0.755 | the thermal quadcopter's candidate is confirmed |
| North silent from sortie 1, never revoked | 5 | exhausted | 0.639 | river bank and forest held unsearched from sortie 2 |
| North silent from 1, river bank revoked at 3, back at 4 | 6 | exhausted | 0.879 | south takes the river bank at 3; north's late river bank report is refused, its forest report counts |
| North thermal endurance halved at 1 | 3 | exhausted | 0.823 | forest goes to the south thermal; north thermal sweeps the ridge at coverage 0.30 |
| Ridge leaves the boundary at 1 | 3 | exhausted | 0.802 | ridge held closed; the south thermal has no free sector |
| False alarms at 0.3 per report | 4 | exhausted | 0.871 | four candidates raised and dismissed |

Without disruptions or false alarms the sortie sequence is fixed until a find. The chance of a find
by sortie k is then the ledger's POS after k sorties. Over 3,000 trials with the subject drawn by
POA, 0.845 found within three sorties against 0.836 predicted.

Sweep widths, conditions, false-alarm rates and review are declared, not measured. The simulation
does not fly the collection mission or produce imagery; `planAdmittedSectorMission` does that for one
admitted sector.

## Native Stacks commands

```sh
./buddy public-safety:plan examples/public-safety.json
./buddy public-safety:simulate --output /tmp/incident-collected
./buddy public-safety:simulate --purpose fire-observation
./buddy public-safety:simulate --scenario link-loss
./buddy public-safety:simulate --scenario boundary-change
./buddy public-safety:replay /tmp/incident-collected/recording.json --at-ms 600
```

The standalone `drone` binary provides the same commands outside the checkout. `--seconds` is an integer from 8 through 120. A truncated run cannot count as a successfully demonstrated fault. Invalid replay epochs fail rather than rounding to another observation.

The private exclusive dataset contains the complete recording, actual PNG pixels, row-major uint16 little-endian thermal fields, uint8 support masks and a final completion manifest with exact byte counts and SHA-256 hashes. Files and directory entries are synced before the completion marker is published. A preexisting destination is rejected. Caller-owned data is snapshotted before asynchronous encoding. This is unsigned content consistency, not confidentiality, authenticated custody or tested hardware power-loss durability.

Replay re-executes the pinned `owned-public-safety-collection-v1` deterministic owned sensor/physics/shutter/incident profile and compares all retained data. This intentionally requires the matching software profile. It does not authenticate a producer or replay external physical sensors. Source and output bounds are 16 MiB and 32 MiB respectively.

Version 1 did not record which vector length calculation produced its route.
For retained sources the verifier checks the complete plan under the scaled
and direct sum-of-squares calculations. Only matching plans can enter replay.
One calculation must reproduce every canonical byte, including captured pixels,
telemetry, mission decisions and timing. No hash or stored row is rewritten.
New simulations use the scaled calculation. Exact sensor replay can still
depend on the host's other floating-point operations.

## Remaining full issue scope

- Extend native authenticated incident membership/roles to managed exports and future team event paths. Declared offline actor strings are insufficient.
- Extend explicit enrollment and hold review to managed files, redacted views and removal of controlled evidence copies. Current API access denies expiry and revocation; offline files do not enforce deletion.
- [Recipient-confirmed incident coordination](public-safety-handover.md) binds assignment, source and expiry to atomic acceptance and audit. [Sector responsibility](public-safety-sectors.md) applies the same accept-to-own rule per sector for signed-in members. Incident responsibility and vehicle control remain separate.
- Qualify shared team collection and partial searched/unsearched support beyond the current single-owner synthetic execution. The [coordinated incident simulation](#coordinated-incident-simulation) covers multi-team allocation, handover and contact loss at sortie level only.
- Measured visible/thermal calibration, timing/heading/georeferencing, communications, legal/jurisdiction/operator qualification, real team operations, external firmware integration and bench/HIL/vehicle campaigns.

The search, handover, access, retention, review and loss rules above are tested in simulation and with synthetic accounts only. The work in this list keeps issue #23 open.

## Authenticated coordination

The persisted [incident access API](public-safety-access.md) uses native Stacks accounts, tokens,
permissions, Gates and generated models for scoped incident membership, closure and paginated
audit. The [source and review module](public-safety-records.md) retains complete verified collection
sources, explicit supported-pixel observations and append-only reviewer declarations under the same
native access rules. [Retention custody](public-safety-retention.md) adds explicit inventory-bound
enrollment, minimal expired custody status and append-only hold decisions. Collection artifacts keep
their separate unsigned simulator evidence boundary.
[Accepted local purge](public-safety-purge.md) removes only explicitly accepted active DB payload
and registered private namespace entries, with a minimized custody receipt. It excludes offline
copies, historical diagnostics, backups and media residuals. The incident handover tracer
preserves source-bound uncertainty. The [authorized workspace](public-safety-workspace.md)
combines persisted records, human commands and live synthetic execution.
[Sector responsibility](public-safety-sectors.md) records which member is searching each sector.
Full operational qualification remains in issue #23.
