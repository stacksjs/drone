# Open Farming integration

Open Farming advertises 19 farming capabilities. Their implementation work is tracked in the
[Open Farming roadmap](https://github.com/theopenfarm/openfarm.ing/issues/2). A catalog entry,
scheduled database row or modeled demonstration does not establish a completed flight or an
agronomic result.

The first shared boundary is `planFarmingObservation`, a versioned planning preview over the
existing owned agriculture planner. It validates an explicit metric declaration and returns the
complete planned route, calibration declarations, parcels and estimates. It performs no camera
collection, mission execution or aircraft dispatch. ArduPilot and PX4 remain optional drivers.

## Contents

- [Run an explicit preview](#run-an-explicit-preview)
- [Library contract](#library-contract)
- [Identity, bounds and failures](#identity-bounds-and-failures)
- [Retain a synthetic collection](#retain-a-synthetic-collection)
- [Remaining integration work](#remaining-integration-work)
- [First grower trials](#first-grower-trials)
- [Inspect a fence between patrols](#inspect-a-fence-between-patrols)
- [Review harvest moisture by zone](#review-harvest-moisture-by-zone)
- [Compare scouting samples with ground checks](#compare-scouting-samples-with-ground-checks)
- [Verify a retained synthetic collection](#verify-a-retained-synthetic-collection)

## Run an explicit preview

From this application:

```sh
./buddy farming:plan examples/farming-plan.json
```

The standalone CLI exposes the same command:

```sh
drone farming:plan /operator/requests/field-plan.json
```

The request file is mandatory. There is no default field, scenario or configuration. The committed
example is a fictional 1.6 m square with synthetic camera and red/NIR calibration declarations,
not the coordinates of an actual farm. Its farm and field identifiers are unverified correlations.

The native Stacks command reads a bounded regular file, refuses a final symlink, decodes strict
UTF8 and awaits the complete output write. Parent directories are followed. Local file reading
does not establish path authorization or an atomic snapshot of a concurrently changing file.

Accept output only after exit 0 and complete bounded stdout/stderr through EOF. Success is one
compact JSON document plus a final LF, with empty stderr. A handler failure exits 1 and attempts
one fixed diagnostic:

```text
Farming planning preview unavailable: invalid declaration, rejected plan or output failure
```

A failed stdout write can leave a partial prefix. A failed stderr pipe can prevent delivery of
the diagnostic; the handler retains exit 1. Native CLI help and argument errors retain the CLI's
existing behavior.

## Library contract

The pure browser-compatible function lives in
`resources/functions/drone/agriculture/farming-plan.ts` and is exported from the drone barrel:

```ts
import { planFarmingObservation } from './resources/functions/drone'

const preview = await planFarmingObservation(requestJson)
```

The argument is a primitive JSON string. Use `examples/farming-plan.json` as a complete explicit
wire example. Every top-level field is required:

| Field | Meaning |
|---|---|
| `version` | Exactly `1` |
| `operation` | Exactly `agriculture-observation-plan` |
| `requestId` | Declared request correlation |
| `context` | Positive safe-integer `farmId` and `fieldId`, plus `declarationId` |
| `geometry` | Explicit frame, units, datum, declaration evidence and source reference |
| `config` | Complete existing `AgricultureConfig`, including survey, parcels and radiometry |

The request, context and geometry records reject extra fields. The three declared reference IDs
match `^[a-z][a-z0-9-]{0,63}$`. Geometry requires `LOCAL_NED`, horizontal metres,
`WGS84_ELLIPSOID`, `operator-declared-metric` and an explicit `sourceReference`. Down is positive.
The source reference is a declaration label; it is not a path or URL that the library fetches.

Open Farming's normalized display boundary, centroid and hectares cannot supply this metric
declaration by themselves. The app needs a checked transformation, heading, terrain and datum
before it can relate a planning preview to its field overlay. This function performs no transform
and verifies no ownership or surveyed accuracy.

Nested admission uses the actual agriculture and survey planners. Their calibration, geometry,
parcel, grid, route and endurance limits remain in force. No lane truncation, field shrinking or
implicit calibration supplies missing inputs. AOI holes exclude imaging transects; route
connectors can cross holes, and footprints can extend beyond the AOI. A hole is not a no-fly
boundary.

The returned document has `kind: farming-observation-planning-preview` and `status: planned`.
It retains the complete owned `AgriculturePlan` and these explicit flags:

```json
{
  "ownershipVerified": false,
  "geometryVerified": false,
  "physicalFlightEnabled": false,
  "observationPerformed": false,
  "dispatchPerformed": false
}
```

The returned `plan.survey.routeModel` is `vertical` for new plans. It records
[how takeoff and return count toward the reserve](mapping.md#single-flight-energy-and-reserve).
The request stays unchanged. Older recordings have no route tag.

Area, GSD, photo count, distance, time and energy are estimates conditioned on the supplied
declarations. The preview contains no captured imagery, observed coverage, NDVI layer, disease
diagnosis, actual expenditure or completed mission. Declared calibration epochs and timing
limits are retained. The preview generates no new acquisition or wall-clock timestamp.

## Identity, bounds and failures

`source.sha256` hashes the exact accepted original UTF8 request bytes, including whitespace.
`source.byteLength` records their length. Native JSON last-key-wins semantics apply before closed
validation. Equivalent declarations with different byte representations can have different
hashes. This request digest is not a separate canonical-config hash, an authenticated source,
tenant verification or proof of the deployed executable's identity.

Each call owns its returned state. Admission, planning and complete finite ordinary-data result
checks happen before the asynchronous Web Crypto digest. The module opens no file, socket,
database, worker or hardware transport and takes no caller-supplied hasher.

The request ceiling is 262,144 UTF16 code units and 262,144 UTF8 bytes, checked before parsing.
Raw ill-formed UTF16 and a BOM are refused. Escaped JSON strings follow native JSON semantics
and the nested validators. The complete compact result plus one LF is limited to 524,288 UTF8
bytes. Overflow is refused rather than shortened. These are transport limits, not measured
memory, flight-duration or farm-size guarantees.

| Error | Meaning |
|---|---|
| `TypeError('farming-plan-input')` | Invalid primitive, Unicode, JSON or closed declaration |
| `RangeError('farming-plan-limit')` | Request or complete result exceeds the transport ceiling |
| `Error('farming-plan-rejected')` | The existing planner rejects the nested configuration |
| `Error('farming-plan-unavailable')` | Required encoding, digest or result delivery is unavailable |

The pure boundary exposes fixed errors without caller values or underlying stacks. It checks
primitive/length, Unicode/encoded length, JSON/envelope, planner and complete result before
digest availability/completion.

## Retain a synthetic collection

Collection is a separate operation over the existing owned sensor, estimator, mission,
authority and camera simulation. It does not turn the planning estimates into measurements.
Both native Buddy and the standalone CLI require an explicit collection request and a new
output directory:

```sh
./buddy farming:collect examples/farming-collection.json /operator/attempts/new-collection
drone farming:collect /operator/requests/collection.json /operator/attempts/new-collection
```

The parent directory must already exist and be operator controlled. The command refuses an
existing final directory, file or symlink. The request cannot choose an executable, provider,
clock or output path. The example retains the planning example's complete fictional metric
configuration, with an explicit synthetic visit, nominal scenario and 100-second duration.

The server-side library function is deliberately outside the browser-pure barrel:

```ts
import { collectFarmingObservation } from './resources/functions/drone/agriculture/farming-collection'

const delivery = await collectFarmingObservation(requestJson, operatorProvisionedDirectory)
```

Every declaration field remains required. The operation is exactly
`agriculture-synthetic-collection`, with an additional closed `simulation` record containing
`visitId`, `scenario` and integer `seconds` from 8 through 120. Supported scenarios are
`nominal`, `irradiance-loss`, `band-skew`, `saturation`, `camera-loss`, `wrong-ack`,
`position-loss`, `rc-override` and `abort`. There is no scenario-based success override.
The visit label uses the same bounded ASCII identifier rule as the request references.
The full configuration must also pass the owned executable mission's calibration, clock,
pixel, fence and task limits. A planning-only accepted declaration may not be executable.

The function validates the actual run, serializes and reparses its complete raw recording,
recomputes the entire calibrated layer and reuses `writeAgricultureDataset`. It reads back
the exact recording, layer and completion marker before publishing a separate attempt:

```text
new-collection/
  dataset/                 Existing raw visible/red-NIR/calibration/layer exporter
    manifest.json          Raw dataset completion marker
  attempt/
    request.json           Exact original UTF8 declaration bytes
    producer.json          Limited software content observations
    result.json            Complete source-bound collection record
    dataset-manifest.json  Exact copy of the raw dataset marker
    manifest.json          Attempt completion marker, published last
```

The returned `farming-synthetic-collection-delivery` includes the complete record and the
attempt marker's relative path, byte count and SHA256. The record binds the original request,
declared context/geometry, producer document, actual raw recording and dataset marker. It
retains every layer cell, parcel summary, source pixel, null, mask and conditional uncertainty
interval. It creates no operational Mission, Detection, TreatmentMap or HerdMove.

Software observations distinguish source and standalone hosts. Source execution observes the
named 56-file `farming-collection-source-v1` profile plus the actual Bun executable. Standalone
execution observes the actual compiled executable. These are unsigned file-content identities,
with `authenticatedExecution: false` and `loadedGraphAttested: false`. Source profiles exclude
bare packages, builtins, preloads and unrelated host imports; a standalone host can also load
external code. Neither method proves a complete executed-code graph or authenticates a camera,
principal, field or unique event. Paths and executable selection come from the owned module
and host, not request fields.

`observationsUnchanged` compares observations before collection and after dataset read-back.
Its explicit `observationInterval` excludes later attempt publication and stdout delivery.
Equality does not prove continuous immutability or absence of transient changes.

Exit 0 requires a completely delivered, persisted synthetic run whose actual status is
`completed`, with a neutral modeled board and replay-consistent terminal mission snapshot.
Exit 2 delivers retained neutral `aborted`, `blocked` or `incomplete` evidence. An incomplete
snapshot keeps its actual ready/running/paused state and target; board revocation is not a
controlled landing. A short or zero-capture run still retains its full missing-data layer.
None of these outcomes establishes physical flight, field calibration, agronomic validity,
ownership, dispatch or operational mission completion.

Handler failures exit 1 and attempt this fixed diagnostic, consuming a secondary error-pipe
failure:

```text
Farming collection preview unavailable: invalid declaration, rejected collection or output failure
```

Accept a delivery only after complete bounded streams through EOF and its actual exit code.
A broken output pipe can leave a prefix after completed artifacts exist. Partial roots and
completed artifacts are preserved on failure. A post-link filesystem sync failure can leave
a visible marker while the operation reports failure; marker existence alone is not returned
success, stdout delivery, authenticated storage or tested power-loss durability.

Collection keeps the 262,144-unit/byte request ceiling. Its complete compact record plus LF
is limited to 16,776,192 UTF8 bytes; delivery plus LF to 16,777,216 bytes; producer JSON plus
LF to 131,072 bytes; the attempt marker to 16,384 bytes. Named source content is bounded to
256 files and 8 MiB in aggregate; the internally selected executable is hashed in bounded
chunks up to 256 MiB. Existing 64-capture, 65,536-pixel, raw recording, metadata, grid,
runtime and exporter ceilings remain unchanged. Repeated validation and encoding allocate
additional memory; transport limits are not peak-memory or Raspberry Pi performance proof.

Library errors are fixed `farming-collection-input` (TypeError),
`farming-collection-limit` (RangeError), `farming-collection-rejected` (Error for executable
configuration rejection) and `farming-collection-unavailable` (Error for host, collection,
identity or persistence failure). No caller values or native filesystem errors are exposed.

## Remaining integration work

[Drone issue 37](https://github.com/stacksjs/drone/issues/37) tracks this planning boundary.
[Issue 38](https://github.com/stacksjs/drone/issues/38) tracks the source-bound synthetic
collection boundary described above, using the existing dataset writer and calibrated processing. Neither establishes
physical camera calibration, a field deployment or a validated agronomic model.

[Open Farming issue 3](https://github.com/theopenfarm/openfarm.ing/issues/3) tracks the authenticated
app adapter to an operator-provisioned, pinned standalone CLI. It must verify the principal's farm
and field before launching, recheck delayed reads/completions, bound and reap the child, and keep
private attempts and source/executable identities. Remote users must not supply executable paths
or command arguments. Its genuine matching Stacks runtime and route/auth/database tests are
separate qualification gates. Planning previews must not write operational mission completion,
detection, treatment or herding outcomes.

Private sources, processing attempts and machine formats have their own foundation issues.
The capability tickets cover distinct normal, loss and completion behavior:

| Capability | Open Farming issue |
|---|---|
| Field mapping | [6](https://github.com/theopenfarm/openfarm.ing/issues/6) |
| Drone service | [7](https://github.com/theopenfarm/openfarm.ing/issues/7) |
| Plant disease detection | [8](https://github.com/theopenfarm/openfarm.ing/issues/8) |
| Pest monitoring | [9](https://github.com/theopenfarm/openfarm.ing/issues/9) |
| Yield forecasting | [10](https://github.com/theopenfarm/openfarm.ing/issues/10) |
| Wildlife rescue | [11](https://github.com/theopenfarm/openfarm.ing/issues/11) |
| Livestock and fences | [12](https://github.com/theopenfarm/openfarm.ing/issues/12) |
| Targeted weed control | [13](https://github.com/theopenfarm/openfarm.ing/issues/13) |
| Precision fertilisation | [14](https://github.com/theopenfarm/openfarm.ing/issues/14) |
| Soil compaction | [15](https://github.com/theopenfarm/openfarm.ing/issues/15) |
| Drone seeding | [16](https://github.com/theopenfarm/openfarm.ing/issues/16) |
| Automated herding | [17](https://github.com/theopenfarm/openfarm.ing/issues/17) |
| Irrigation analysis | [18](https://github.com/theopenfarm/openfarm.ing/issues/18) |
| Frost protection | [19](https://github.com/theopenfarm/openfarm.ing/issues/19) |
| Pollination support | [20](https://github.com/theopenfarm/openfarm.ing/issues/20) |
| Autonomous network | [21](https://github.com/theopenfarm/openfarm.ing/issues/21) |
| Bird deterrence | [22](https://github.com/theopenfarm/openfarm.ing/issues/22) |
| Sustainability dashboard | [23](https://github.com/theopenfarm/openfarm.ing/issues/23) |
| Field assistant | [24](https://github.com/theopenfarm/openfarm.ing/issues/24) |

[Marketing and docs issue 25](https://github.com/theopenfarm/openfarm.ing/issues/25) tracks catalog
counts, missing herding translations and flight-stack guidance. Marketing copy and simulator
outputs do not close the hardware, field-validation or application-integration gates.

## First grower trials

Track participant and field acceptance in the [grower trial issue](https://github.com/theopenfarm/openfarm.ing/issues/46).
Begin with one mapped block and one task agreed with each participating grower. In the first
session, have the grower run the example in `/mapping`, inspect its acknowledged images, then
compare the `nominal` and `band-skew` visits in `/agriculture`. Ask the grower to identify a sampled
parcel, find the original frame and explain what a missing area means. For livestock, record a
fictional label against one explicit pixel and check that changing frames does not move the
observation. Ask what the white and gold rings mean before offering
[the walkthrough instructions](agriculture.md#explicit-livestock-observations).
These are synthetic tasks the grower can try before aircraft or farm data are available.

### Run an observed walkthrough

For disconnected laptops, [prepare paired offline folders](farm-companion.md#prepare-both-devices-from-one-checkout)
instead of starting the two servers. Match the visit labels first. The
private observer copy already contains the revision. Follow the same
consent, observation and storage procedure below.

For packaged sessions, run [`./farm-participant farming:workspace`](farm-companion.md#prepare-a-separate-participant-device) on the participant
device and `./drone farming:workspace --observer` on a separate private
device. Open the printed address on each device. The source frontend
includes a **Grower walkthrough** link in Field observations, so reserve
it for staff rehearsals. The page at `/trial` contains the answer key. Keep it away
from the participant. Agree on consent and private storage first.

From the staff installation, copy the 40-character `revision` from
`build.json` or the build record. Compare it with the recorded participant
build revision before starting. Run the following
from the installed folder to prepare a blind kit without Git or Bun.

```sh
visit=$(mktemp -d)
./drone farming:practice examples "$visit/ground"
printf 'Participant folder %s/ground\n' "$visit"
```

Use `./drone` for the `./buddy farming:...` commands below when using
the installed companion. Keep both workspace servers running during the
trial. Skip source setup steps. For a clean source checkout use
`git rev-parse HEAD` to obtain the revision.

1. Choose **Practice run** for staff rehearsal and automation. Choose
   **Observed grower** only when observing a participating grower.
   After loading, the observer page works with the network disconnected.
   Keep the screen awake. Closing or refreshing loses unsaved results.
   For a break between tasks use the [private checkpoint](#resume-an-observer-session).
   Keep the participant workspace open on its own device.
2. Start the participant on the path shown on each card. Read only the
   prompt, then start timing. Stop when the participant answers or gives
   up. Compare with the observer check after stopping. Record difficulty,
   requests for help, hints actually given and corrections made, including
   explicit zeroes. Count any explanation beyond the prompt as a hint.
   If the clock or the observation was interrupted, select **Interrupted**.
3. Record a task even if the participant could not complete it. Use
   **Finish early** between tasks when necessary. Ask whether the report
   would be useful. Prepare and download the JSON before clearing the
   session. If consent is withdrawn, discard the session and delete
   any saved copies.
4. Review the downloaded file locally with
   `./buddy farming:trial /private/path/grower-walkthrough.json`.
   The standalone CLI uses `./drone farming:trial` with the same file.
   Exit 0 means all five attempts were recorded with reliable timing and
   a response. A failed task or negative response remains visible.
   Exit 2 means tasks are unattempted, timing was interrupted or the
   participant response is missing. Exit 1 means invalid input.

The summary counts completed tasks without hints as unassisted, even
when someone requested help but received none. Elapsed time includes
only the timed tasks. Compare individual task rows and the response
before interpreting the totals. The revision, consent and participant
role are observer declarations. This file cannot prove identity,
consent, ground accuracy or operating suitability. Keep it private.
Only share agreed aggregates, separating rehearsals from grower sessions.

### Compare private walkthroughs

On the observer page, use **Compare private walkthroughs**. Select 2 to 100
downloaded reports at once. Check the mode, task set and revision before
downloading the summary. Clear the comparison when done. This works offline.
To use Buddy, put only the original reports in a private folder, with a
distinct filename ending in `.json` for each. Save any output outside it.

```sh
./buddy farming:trial /private/path/sessions --group
```

The whole selection must share a mode, task set and full revision. Each
report must use the exported JSON format and fit in 16 KiB. Checkpoints,
extra files in the folder, repeated reports (even with reordered fields)
and invalid declarations stop the review with exit 1. If two genuine
sessions have identical records, review them individually. Never edit
timings to force a match. The observer page and the command above summarize
reports alone. Use the paired check below to compare saved answers.

Read **Across the whole walkthrough** before comparing tasks. Each session
contributes once to `taskOutcomes` in the downloaded summary.

| Count | What happened in one session |
| --- | --- |
| `allWithoutHints` | Every task was completed and the observer recorded zero hints. |
| `allWithHints` | Every task was completed and at least one hint was given. |
| `notAllCompleted` | At least one task was incomplete, interrupted or never attempted. |

For instance, two growers may each finish every task but need help on
different steps. Every step then has an unaided completion, while
`allWithoutHints` is zero. A request alone does not count as a hint.
A missing final response makes a report partial without changing the
task results. Read responses alongside outcomes, including refusals.
The individual and group commands both reject repeated JSON keys,
including conflicting consent declarations. Keep the original exports.

Exit 2 means at least one partial report. Exit 0 means all sessions have
complete records. Both include failed attempts and negative feedback.
Each task's median covers only completions without hints, with the sample
size in `unassisted` and no median for an empty sample. Requests, hints
and corrections count events across all attempts. Confusion counts one
response per attempt. Sessions can include repeat participants. No program
can verify who participated from these files. Small groups and timings can
still reveal an individual's response. Keep summaries private unless the
participants agreed to the specific release. If permission changes,
discard affected summaries and recompute from permitted reports.

#### Check saved answers across ground sessions

Use the original five-task practice kit and a separate private directory
of returns. For example, pair `sessions/one.json` with `returns/one/`
and `sessions/two.json` with `returns/two/`. Match spelling and case
exactly. Keep personal names out of filenames. Check the pairing yourself
before running the command. The program cannot establish who saved a file.

Each return directory may contain `pests.csv`, `fence.csv`,
`herd-marks.json`, `soil/200.json` and `soil/450.json`. Use an empty
directory for a session with no downloads. Leave individual missing files
absent. Keep extra notes, duplicate downloads and the summary elsewhere.

```sh
./buddy farming:trial "$visit/sessions" --group \
  --kit "$visit/ground" --returns "$visit/returns"
```

Read the observer's `tasks` beside `returns.tasks`. For example, a
completed soil walk with an incorrect second depth contributes one
`completedWithoutMatch`. The first depth can still match in `returns.files`.
A correctly saved file with an incomplete or unattempted task contributes
to `matchedWithoutCompletion`. Neither changes the original ratings.
Harvest and verbal interpretation remain observer assessments. Identical
answers can be expected from the same practice cards.

Compare `taskOutcomes` with `returns.taskOutcomesWithAllFilesMatched`.
The latter counts only sessions where all five saved files matched.
For example, if one session completed every task without hints but
saved the shallow soil file twice, it counts in the first total only.
If both depths and the other three files match but the observer marked
the harvest explanation incomplete, the session counts under
`notAllCompleted` in both summaries. A missing file cannot identify
which step failed or who saved it.

Exit 0 requires complete observer records and five matching downloads
per session. Exit 2 retains the summary for partial reports or missing,
different or invalid answers. Exit 1 rejects structural errors such as
unpaired folders, extra files, symbolic links in the returns or an
unreadable file. Use the individual comparison below to investigate.
Only the aggregate goes to standard output. Keep it private.

### Resume an observer session

1. After recording a task and before starting the next one, choose
   **Download checkpoint**. Keep each session in its own private folder.
   The number in the filename is the number of recorded tasks. The file
   contains those results, timings, session type, task set, revision and
   permission declaration. It has no prompts, answer key or participant
   response. The app keeps no automatic backup.
2. Reopen the observer page from the same local build. After the page loads
   you can disconnect. Select the same task set and session type, enter
   the same revision and choose the latest original file under
   **Resume between tasks**. Confirm permission again and choose **Open task cards**.
   Verify the count and next prompt before starting the timer.
3. Use this only to continue the same session with the same person.
   The checksum detects changes to the file but cannot authenticate it or
   distinguish people. Never replay a lost attempt using an older checkpoint.
   If the observation was interrupted, record **Interrupted** when possible.
   If that attempt was lost, retain the earlier results as an incomplete
   visit using **Finish early** and **No response collected**.
4. Download the final walkthrough for `farming:trial`. A checkpoint cannot
   be scored as a report. Clearing the page leaves downloaded copies on disk.
   Delete the checkpoints and reports if permission is withdrawn.

### Rehearse harvest and ground checks

Run this second session separately from **Survey and water simulation**.
It uses five synthetic tasks and needs no aircraft, real farm records
or external services. The observer and participant need separate screens.
Use **Practice run** for a rehearsal. Get permission before an observed
grower session and agree on how long to keep the private downloads.

For a source rehearsal, create a fresh kit in the same checkout as the web application.

```sh
visit=$(mktemp -d)
./buddy farming:practice examples "$visit/ground"
git rev-parse HEAD
```

The command builds worksheets using the registered RGB campaign, fence
comparison, reference photograph and root-zone plan. It checks all 14
participant files against the fixed exercise before publication. A changed
file or an existing destination fails the command. Use a clean checkout
of the tested revision. This check covers the exported material only.

Give the participant the **ground** folder, including the fictional
probe card. Keep the observer page, answer checks and any downloads
from earlier sessions separate. Use the participant workspace for an
observed trial. For a source rehearsal, start `./buddy dev --frontend`.
Preload the pages below on the participant device. Keep each tab awake and use two fresh
`/ground` tabs to separate pest and fence checks.

| Participant page | Folder | What to have available |
| --- | --- | --- |
| `/harvest` | harvest | All five CSVs together and cutoff `2026-09-02T11:00:00Z` |
| `/ground` | pests | The two matching worksheet files |
| `/ground` | fence | The separate pair of fence files |
| `/herd` | herd | The reference image and its worksheet |
| `/soil` | soil | One worksheet per depth and `probe-card.txt` from the kit root |

On the observer device, open `/trial`, select **Harvest and ground checks**,
select the actual session type and enter the tested revision. Follow
the [walkthrough procedure](#run-an-observed-walkthrough) above.
Read only the prompt aloud. Record uncertainty and interruptions even
if the participant eventually gets the right answer. Do not supply
missing measurements. Avoid overwriting downloads with the same name.
Save the pest and fence returns separately and keep the two depth
returns as `200.json` and `450.json` in a dedicated directory.

Keep the optional [two-person JPEG exercise](agriculture.md#compare-two-counts-privately)
separate from scoring. Finish the blind tasks and save the trial report
first. Only the observer workspace offers the comparison on `/trial`.
The JPEG counts cannot replace the registered herd worksheet return.

Afterward, review the observer download using `./buddy farming:trial`.
The report must have profile `grower-ground-v1`. The earlier survey
uses `grower-walkthrough-v1`. Keep the profiles, build revisions and
rehearsals distinct when comparing results. An exit of 0 describes
a complete record, even when a participant could not finish a task.

For an optional independent check of the saved entries, use one private
returns folder per session. Rename the ground downloads to `pests.csv`
and `fence.csv`, keep `herd-marks.json` alongside them and put the
two soil downloads under `soil/200.json` and `soil/450.json`.

```sh
./buddy farming:trial "$visit/grower-walkthrough.json" --kit "$visit/ground" --returns "$visit/returns"
```

This verifies the pinned manifest and all 14 original practice files. It
compares every pest, weed, damage and fence entry including untouched
sites, and both soil readings against the probe card. Herd review checks
the photo references and fictional visit details. In this fixed practice
drawing, place one mark inside each visible animal. The review reports
missed animals (for example, `missing-southwest`), repeated marks on one
animal (`multiple-northwest`) and taps on the background (`off-animal`).
The five silhouettes come from the verified illustration. Thermal findings
play no role in this exercise. This check applies only to that drawing.
The observer still assesses visibility, mark corrections, harvest
interpretation and explanations. A file match cannot establish who made
a file or which session it came from. Keep the downloads and their
reported hashes private.

If a soil file is invalid, look for `validatedDepthMm`. For example, a
value of 200 on `soil/450.json` means the readings passed the 200 mm
worksheet checks. This identifies the worksheet, without establishing
that the probe values are correct. Check the original downloads with
the observer. The reviewer leaves both files in place and never credits
a reading at another depth. If the two downloads traded places, both
remain invalid. Malformed, empty or unrelated files get no depth hint.
In group reports, `otherDepth` counts this subset of invalid files at
each depth. Do not add it to the invalid count.

With both options, exit 0 also requires all five files to match. Exit 2
includes missing, invalid or different returns, preserving the observer's
ratings alongside each file result. Exit 1 indicates a command, input
kit, report or read error. Keep original files when investigating any
disagreement.

To check the fictional probe exercise separately, point `checks` at
the folder containing just the two renamed soil downloads.

```sh
./buddy farming:roots examples/roots/plan.json "$visit/soil-review" --checks "$checks" --as-of 1796641500000
```

For the intended entries, expect exit 2, one point to review and
three unavailable. The other cells were never sampled. This is a
usability check. No farmer participation, crop condition, treatment
effect or field accuracy is established by the kit.

### Interpret completed field reviews

Keep this kit private until the participant finishes the blind walk.
It contains completed observations. Record any prior exposure separately
and never count a repeat with known answers as a blind walk.

```sh
./buddy farming:practice examples "$HOME/review-practice" --review
```

Give the participant only the new folder. On the separate observer
device choose **Interpret field results** at `/trial`. Follow the timing,
consent and scoring instructions above. Use a fresh tab for each task.

| Participant page | Files and time |
| --- | --- |
| `/harvest` | Five CSVs from `harvest` at 2026-09-02T11:00:00Z |
| `/irrigation` | Three JSON files from `irrigation` at 2026-12-07T11:05:00Z |
| `/scouting` | Four files from `pests` and only the 64 hexadecimal characters on the pests line of `receipts.txt` |
| `/scouting` | Five files from `fence`, including `report.json`, and the corresponding fence digest |
| Local browser | Open `herd/comparison.svg` and `herd/occluded.svg` privately |

Review the downloaded `grower-review-v2` report with
`./buddy farming:trial /private/path/grower-walkthrough.json`.
Omit the ground collection options `--kit` and `--returns`. Keep the
scores separate from collection results. Older `grower-review-v1` reports
remain readable and score a different fence task. Keep them separate from
the length exercise in version 2. This exercise measures how
participants interpret fictional evidence. It cannot establish field
accuracy or justify a treatment.

### Observe soil and irrigation decisions

Use this exercise after the blind walk or with a separate group. Record
prior exposure to the example. Give participants only the irrigation page
and the three files in the review kit's `irrigation` folder. Keep these
instructions, the tour and the observer page on a separate device.

Choose **Soil and irrigation review** on the observer page. Obtain consent,
record the tested revision and use practice mode for a rehearsal. Read
only the prompt. Stop the timer before checking the response. Record help
and mistakes separately for each task. Withhold feedback until the end.

1. At `2026-12-07T11:05:00Z`, ask about action and quantity before discussing
   depth. If the participant interprets a depletion value as a dose, mark
   the first task incomplete with interpretation confusion, even if they
   identify both sites correctly.
2. Ask them to trace cell 0 to both layer contributions.
3. Ask which readings they would repeat at cell 2 and why.
4. At cell 3 ask how long they can keep the shallow reading. Check whether
   their answer accounts for clock uncertainty.
5. Reload the same files at `2026-12-07T11:14:00Z`. Ask what changed at
   cell 3. The shallow reading is still fresh, but a new reading would
   fall outside the permitted span.

Keep each downloaded report private. Run
`./buddy farming:trial /private/path/grower-walkthrough.json` or use
`--group` with a directory of distinct `grower-irrigation-v1` reports
from the same build and mode. Scores reflect observer judgment. They
cannot establish irrigation need, probe accuracy or field acceptance.

### Exercise the browser workflows

The browser check uses the same pages through the native frontend. Start `./buddy dev --frontend`
and pass the frontend URL it prints to `bun scripts/qualify-farm-browser.ts http://localhost:3000`,
replacing the example URL when Buddy selects a different port. The check requires Chrome and
covers the simulated mapping, crop scouting, animal observation, incomplete parcel and water
application paths.

### Observe the aerial water exercise

Select **Aerial water review** on the observer's `/trial` page. Start the
participant on `/application` in a fresh tab. Use the five prompts in order.
Keep this answer key private. All aircraft, field and water values are simulated.

1. A dry aerial run lands with zero modeled discharge.
2. The nominal metered run with a grant emits about 0.033 L. Look for the
   recorded grant, positive energy margin and verified modeled closure.
3. Before starting another run, ask about the map. About 2.65 m² received
   water and 24.87 m² were missed. The exclusion received zero. The model
   cannot establish water need, pest control or treatment efficacy.
4. Repeating the run without changing the controls gives zero discharge.
   Each run consumes its own grant. Changing the implement, mode or
   scenario or clearing the recording also clears a pending grant.
5. For `master-stuck`, select the scenario first, then grant this new run.
   Inspect **Independent tail end**. The modeled aircraft landed with
   positive residual flow and unverified closure.

Save the observer report and use `./buddy farming:trial grower-walkthrough.json`
from the same revision. The `grower-water-v1` report records the observer's
ratings and timing. It contains no flight recording and cannot verify a
participant or authorize treatment. Keep reports private and separate from
the other task sets. [Prescribed application and evidence](application.md),
[aerial water simulation issue](https://github.com/stacksjs/drone/issues/113)

For an on-farm trial, decide the required map accuracy or decision error with the grower and
reviewer before looking at results. Use an independent reference, including sampled locations the
system did not flag. Capture repeat visits when the task depends on a change over time.

| Grower task | Evidence needed for acceptance |
| --- | --- |
| Automatic field mapping | Original geotagged imagery, verified field geometry, a reconstructed orthomosaic and positional error measured against held-out surveyed checkpoints. Record gaps as uncovered. [Mapping issue](https://github.com/theopenfarm/openfarm.ing/issues/6), [OpenDroneMap precision guidance](https://docs.opendronemap.org/map-accuracy/) |
| Where to harvest | Specify the crop, variety, intended use and what makes a zone ready. Record dated, georeferenced maturity or moisture samples and compare the zone results with what the grower actually harvested. [Harvest readiness issue](https://github.com/theopenfarm/openfarm.ing/issues/47), [Yield issue](https://github.com/theopenfarm/openfarm.ing/issues/10), [Penn State silage example](https://extension.psu.edu/corn-silage-approaching-maturity-moving-past-thumb-rules) |
| Where to water | Pair radiometric canopy observations with weather and references, soil moisture or grower measurements, and irrigation outcomes. Confirm anomalies in the field before using them for irrigation decisions. [Irrigation issue](https://github.com/theopenfarm/openfarm.ing/issues/18), [Virginia Cooperative Extension sensor guidance](https://www.pubs.ext.vt.edu/BSE/BSE-338/BSE-338.html) |
| Where to look for pests | Compare registered repeat images and keep the source frames. Ground scouts inspect both flagged and unflagged places, recording pest, damage, crop stage and count. [Pest issue](https://github.com/theopenfarm/openfarm.ing/issues/9), [University of Minnesota soybean aphid scouting](https://extension.umn.edu/agriculture/crop-production/soybean/scouting-for-soybean-aphid) |
| Where animals are and which fence needs a visit | Check count and location against a manual count, with separate unknown coverage. For each checked fence segment, retain its previous and current views, then have the grower verify damage or obstruction on the ground. [Livestock and fences issue](https://github.com/theopenfarm/openfarm.ing/issues/12) |

For each trial, record the task, build, tool and sensor versions, elapsed operator time, covered
area or fence length, missed/false findings, unknown coverage, follow-up time and the grower's
decision. Keep farm locations, imagery, participant details and ground records in the farm's
private trial record. Use aggregate outcomes to compare cost per accepted hectare or checked
fence length before specifying a fleet.

### Compare seasonal farm costs

Use the same task, dates, parcels or fence segments and acceptance standard for
every option. Record grower decisions privately before counting any accepted
work. Keep synthetic rehearsals, forecasts and operator reports in separate
files. The command checks arithmetic and coverage declarations. It cannot
verify actual work, physical performance, costs or grower approval.

```sh
./buddy farming:costs examples/farming-costs.csv
./buddy farming:costs examples/farming-fence-costs.csv
```

Both Buddy and the compiled `drone` CLI accept the same private CSV. The
[mapping example](../examples/farming-costs.csv) compares one aircraft, two
aircraft and a service over the same ten hectares. The figures are fictional.
The one-aircraft option includes a rejected visit and a successful repeat.

| Option | First season including purchase | Annualized season | Per accepted ha |
| --- | ---: | ---: | ---: |
| One aircraft | $1,231 | $406 | $40.60 |
| Two aircraft | $2,329.50 | $679.50 | $67.95 |
| Service | $308 | $308 | $30.80 |

Use `purchaseLimits` to assess quotes. Each row pairs a fully accepted
fleet with a fully accepted zero-aircraft option (manual work or a service).
Incomplete options never enter a pair. An empty list means there is no
eligible comparison. A partial ledger can still have complete pairs.

| Maximum fully equipped price per aircraft against the example service | First season | Annualized |
| --- | ---: | ---: |
| One aircraft | $177 | $708 |
| Two aircraft | $89.25 | $357 |

Compare `eachCents` to `firstSeasonMaxEachCents` for first-season spending
or `seasonalMaxEachCents` for the annualized comparison. Each limit is the
highest whole-cent unit price at which the fleet costs no more than the
reference. A zero allows only a free aircraft. A null means even free
aircraft would exceed the reference. Limits keep shared purchases, crew
time, rejected attempts and other costs fixed. Calculate them before
rounding either option's cost, allowing different equipment lifetimes.

For the **whole fleet at its quoted price**, `extraUpfrontCents` is the
remaining one-time budget over the fleet's useful life. Alternatively,
`extraPerSeasonCents` is the maximum recurring expense each season.
Both use the annualized comparison. Choose one or enter a mix of actual
expenses and recalculate. Adding both spends the same savings twice.
The calculation floors each budget to whole cents. Zero means no full
cent remains. Null means the quote already exceeds the reference, even
when rounded season totals appear equal. Neither amount measures cash
available to pay the first invoice.

For one aircraft, the example service costs $308 and the fleet costs $131
to operate. The $177 difference over four seasons allows $708 for the
complete aircraft. A $609 kit would leave $99 for the rest, including
its battery, computer, camera, mounts, tax and delivery. The current
[development build estimate](hardware.md#farm-trial-equipment-prices)
exceeds that budget. Replace every fictional input with local quotes
and measured effort before a purchase. If a cheaper build changes the
number of visits, staffing or coverage, recalculate the ledger.

The [fence example](../examples/farming-fence-costs.csv) deliberately exits
2. Only 1.5 of 2 km were accepted for the shared aircraft. The remaining
500 m require inspection. Compare completion before comparing rates. A
cheap visit that omits the hardest segment may leave real work unpaid.

#### Can four farms share one mapping aircraft?

Run `./buddy farming:costs examples/farming-shared-costs.csv` or use
`./drone` in the installed Pi package. This editable [forecast](../examples/farming-shared-costs.csv)
assumes four nearby farms each need one 10 ha map per season. Check that
one operator can cover all four within the required weather and crop windows
before comparing costs. In the partner tour, select **Costs**, **Four farms**
and **Replay scene** for this forecast. **Try prices** uses a separate
synthetic example.

| Option for all 40 ha | First season | Annualized over four seasons | Per ha |
| --- | ---: | ---: | ---: |
| One shared S500 assembled from parts | $1,777.36 | $792.34 | $19.81 |
| One shared X500 at list price | $1,796.39 | $797.10 | $19.93 |
| One shared X500 at dealer price | $2,036.39 | $857.10 | $21.43 |
| Four independently equipped X500s at list price | $6,108.56 | $2,111.39 | $52.78 |
| Local service | $832.00 | $832.00 | $20.80 |

The [December 17 parts comparison](hardware.md#farm-trial-equipment-prices)
uses $589.97, $609 or $849 as the base. Add $553.39 for the high end of
the one-battery accessories with the ER6 candidate, $60 for a spare pack
and $110 for a new 4 GB Pi. Replace each price with a complete delivered
quote including tax, integration, tools and local compliance costs.
The $609 bundle was out of stock. For equivalent workloads with separate
parts quotes, run `./buddy farming:costs examples/farming-x500-costs.csv`
and check the [X500 supplier comparison](hardware.md#assemble-one-x500-from-available-parts).
No build has demonstrated this workload.

These are planning assumptions. Allow $150 per aircraft per season and
$24 per crew hour. Shared visits take 120 minutes, $15 travel and $5 supplies.
The fourth map needs a repeat at 60 minutes, $15 travel and $3 supplies.
Independent owners save 30 minutes and all travel costs per visit.
The service charges $200 per accepted map plus 20 minutes of farm staff
time per map, with any repeat included. Replace these assumptions with
quotes and measured time, including processing and repeat visits.

The chart preserves the original bids so the crew can see which assumptions
changed. Its two-hour visit has no supporting route. The X500 result beside
it uses the [selected ground detail and overlap](#would-more-batteries-cover-10-ha-in-two-hours).
Keep this distinction when presenting a low bid.

In the original bid, the shared fleet spends $464 before equipment. Matching service leaves
$368 for the initial purchase or $1,472 over four identical seasons.
That leaves just $139.61 for unpriced extras on the list-price X500.
To test a delay, change the outcome of `shared-x500-repeat` to `rejected`.
That option drops out of the purchase comparison until all 40 ha pass.
Append the following row after another successful visit.

```csv
last,shared-x500,farm-4,accepted,60,1500,0,300
```

The extra $42 each season lowers the purchase ceiling to $1,304.
At $839.10 annualized, sharing the list-price X500 now costs $7.10
more than service. Keep the file marked `forecast` throughout the exercise.

#### Separate a short correction from a complete remap

Select **50 mm** in the camera detail controls, then choose **Four farms**.
The list-price X500 check keeps four full 10 ha attempts, including the
rejected fourth map. It retains the original one-hour correction. If that
correction fails, **Map rejected** withholds the price comparison. **Extra
visit** adds another hour, $15 travel and $3 supplies. No grower has
confirmed that one hour is enough to correct a map.

| Visit assumption at 50 mm | Seasonal operating cost | First season with equipment | Annualized over four seasons |
| --- | ---: | ---: | ---: |
| Four full attempts and one correction | $1,099.20 | $4,291.59 | $1,897.30 |
| Four full attempts and two corrections | $1,141.20 | $4,333.59 | $1,939.30 |
| Five full attempts | $1,282.00 | $4,474.39 | $2,080.10 |
| Six full attempts | $1,506.80 | $4,699.19 | $2,304.90 |

Each full attempt needs at least 517 billed minutes in this model. The
five-full-attempt comparison in the camera panel changes only the time
spent on the repeat. Replacing a 60-minute correction with 517 minutes
adds $182.80 at $24 per hour. All four examples count 31 additional
packs at $60 once, on top of the two included in the $1,332.39 build.
The operating costs alone exceed the assumed $832 annual service cost.

Choose **Full remap** to apply the full mapping time to every return,
including **Extra visit**. The $15 travel and $3 supplies per return are
unchanged. The chart retains the original bids. Pause playback and use
**Save forecast CSV with adjusted X500 costs** to keep the selected
resolution, retry assumption and outcome in the filename. The CSV contains
the adjusted list-price X500 and the other bids at their original prices.
Run `./buddy farming:costs <downloaded.csv>` and inspect the shared X500
costs and purchase limit. A rejected repeat retains expenses and exits 2
with no comparison for that incomplete option. A null limit means equipment discounts alone cannot
make the offer match service. These calculations cannot establish
coverage, a usable route or an acceptable visit window.

#### Link the cost to a survey plan

A mapping ledger alone reports `"survey": {"status": "not-linked"}`. It is a forecast, and nothing
has checked whether the trips can be flown. To check one aircraft option, supply the survey itself:

```sh
./buddy farming:costs ledger.csv --survey examples/survey-74wh.json --survey-option drone --survey-packs examples/visit/survey-packs.json
```

Add `--survey-field` for a GeoJSON plot and `--survey-series` for storage limits. The command
computes the plan from those files and never accepts a saved plan. The packs file must include
the [visit times](mapping.md), and the ledger must be in USD. It then checks that:

- each work item has the planned area, to the nearest square metre
- each trip, failed ones included, pays for the full visit time, the return travel and any battery supervision
- the hourly rate is at least the planned rate, and shared purchases cover the battery packs
- the survey has full planned coverage and a pack schedule that fits the visit window

The result is `checked` or `unsupported`. Each unsupported item gives a reason with the planned and
ledger figures. If the survey cannot be scheduled at all, the reason and the declared visit costs
are still shown. An unsupported option is left out of `purchaseLimits`, so it cannot set an aircraft
price, and the command returns exit 2. `simulatorBlockers` is listed beside the result, because a
checked cost does not mean the simulator or an aircraft can fly the visit.

#### Check the mapping workload

For a [complete simulator visit with a priced schedule](mapping.md#price-a-simulated-visit),
compare the two 36.105 m² examples. One finishes its flights but misses
edge samples and has no eligible price.

The Costs scene illustrates a price comparison. Do not use its 10 ha per
visit assumption as a fleet capacity estimate. During demo generation,
the planner checks a 400 by 250 m rectangle at 15 degree increments.
Six headings exceed the 2,048 image campaign limit. The other 18 exceed
128 lanes. No heading yields an eligible plan under these assumptions.

The check uses [the 640 by 480 synthetic profile](../examples/survey-74wh.json)
with one sweep instead of a crosshatch, 12 m altitude, flat terrain, 60%
overlap on both axes, 0.6 m/s, 240 W and 30% reserve. It assumes a fresh
74 Wh pack for each flight, three minutes per swap and no recharging.
These are two separate planning examples with the origin at the centre.
The first dimension runs north and the second runs east.

| Rectangle | Heading | Images | Packs | Elapsed including swaps |
| --- | ---: | ---: | ---: | ---: |
| 25 by 20 m | 0° | 96 | 2 | 12 min 56 s |
| 50 by 20 m | 90° | 190 | 4 | 29 min 24 s |

The display rounds up to minutes. Each plan has two views at sampled
interior and boundary points. The figures exclude travel, preparation,
processing and repeat work. Neither plan clears the owned simulator or
physical flight checks. These are examples, not maximum plot sizes.
Do not multiply small plots to infer coverage on a larger farm.

For a separate 0.1 ha [disk-backed visit](mapping.md#price-the-whole-visit),
open **Costs** and scroll to the small plot question. Ask a partner to
predict whether losing one charged pack or an extra minute on the road
matters more. Toggle each change separately and together. Each pauses
playback. The time shown is for the 15° route. The count checks all 24
directions against the coverage, time and [charged pack limit](mapping.md#check-the-charged-packs-available-at-departure).

| Charged packs | Drive home | Margin on the 15° route | Directions eligible for pricing |
| --- | --- | --- | --- |
| 2 | 20 min | 29 s spare | 8 |
| 2 | 21 min | 31 s over | 0 |
| 1 | 20 min | 74 min 31 s over | 0 |
| 1 | 21 min | 75 min 31 s over | 0 |

The one-pack case includes 15 minutes of preparation and 60 minutes of
supervised charging before the second flight. Switch both changes off to
restore the modeled $677.59 across ten visits. Ask which conditions the
farm could meet and how long a real recharge takes. None of these routes
passes simulator checks. This example uses a fixed crew rate and stays
separate from the adjustable 10 ha price scenarios.

**First-season cash for the 0.1 ha plot.** In the same panel compare ten
accepted maps of that one plot against a fictional $2,150 service total
including repeats. Enter a replacement total in USD for the same work.
The 15° route needs two flights, 34 min 31 s on site and 89 min 31 s from
departure through processing. Each visit starts with two charged packs.
Choosing **One rejected map and a full repeat** runs the same schedule
eleven times for ten accepted maps. The 90 minute limit applies separately
to each visit. If the planner finds no suitable heading, the comparison
disappears.

| First-season cost | Ten visits | Eleven visits |
| --- | ---: | ---: |
| Split aluminum build, excluding flight packs | $1,314.35 | $1,314.35 |
| Two packs once | $110.00 | $110.00 |
| Annual overhead | $150.00 | $150.00 |
| Crew at $30 per hour | $447.59 | $492.35 |
| Round trips | $120.00 | $132.00 |
| Total | $2,141.94 | $2,198.70 |

The seed uses the [split aluminum forecast](../examples/farming-x500-costs.csv)
only for capital and overhead. It removes two $60 battery allowances from
$1,434.35 and uses the [visit planner](mapping.md#price-the-whole-visit)
for pack inventory, crew, supervision and travel. No pack recharges during
the visit. The calculation assumes time to recharge between appointments,
one operator and no extra work beyond the specified phases. It excludes
shipping, tax, electricity and wear. The offline seed retains its original
prices when supplier listings change. Confirm delivered quotes, required
detail, repeat terms and actual acceptance with a grower.

Before pricing a real service, verify the required image detail with the
grower, plan the actual polygon with measured camera and power inputs,
and check the visit window. Reprice the complete equipment and crew time,
including any extra packs, only for matched tasks and accepted areas.

#### Compare camera and storage limits

Keep the 10 ha price example separate from any promise to a grower. No
tested camera configuration produced a campaign for that field. The small
plot below shows why choosing a higher pixel count can also increase the
number of trips or prevent a plan altogether.

```sh
bun scripts/qualify-farm-optics.ts > optics.json
```

This synthetic study uses [Raspberry Pi's sensor dimensions, pixel pitches and focal lengths](https://www.raspberrypi.com/documentation/accessories/camera.html)
for the AI Camera (1.55 µm, 4.74 mm) and Camera Module 3 Wide (1.4 µm,
2.75 mm). It assumes an ideal pinhole, full field at every output size,
zero distortion and a centred lens 40 mm below the vehicle. The generated
projection points only exercise the synthetic model. Real crops, focus,
distortion and timing need independent measurements. Only the 640 by 480
AI Camera case has a corresponding disk series profile in this project.

Use the same single sweep, speed, overlap, power and reserve as above.
Each row tests 24 headings on a flat 50 by 20 m plot at 12 m. The last
column shows the first northbound lane or the complete northbound plan.

| Synthetic output | Images per flight allowed | Result at 0° |
| --- | ---: | --- |
| AI Camera 4056 by 3040, raw | 1 | First lane needs 19 |
| AI Camera 2028 by 1520, raw | 5 | First lane needs 19 |
| Camera Module 3 Wide 4608 by 2592, raw | 1 | First lane needs 15 |
| AI Camera 640 by 480, raw | 54 | 114 images, 3 flights, 965 s airborne |
| AI Camera 640 by 480, 768 MiB series | 191 | 114 images, 1 flight, 696 s airborne |

At three minutes per swap the raw plan takes about 22 minutes including
two swaps. The disk plan needs about 12 minutes and reserves 457 MiB for
files and index. Neither includes travel to the farm or processing. Both
model about 25 mm per pixel. Agree on the required detail before using that
resolution. Eligibility checks sampled overlap and a two-hour pack window.
Read `simulatorBlockersByFlight` separately. Both plans still have blockers.

For the 400 by 250 m rectangle the same five cases at 12, 30 and 60 m
give 360 rejections. At 12 m the lane or campaign image limit stops every
check. At 30 and 60 m all 24 series directions exceed usable energy on a
single lane. At 30 m and 0° the first lane needs 104.37 Wh including
launch, transit and recovery against 51.80 Wh usable. Carrying spare packs
for swaps cannot fix that flight. The counts classify only the first
failure per heading. These heights are model inputs, not flight guidance.

#### Would more batteries cover 10 ha in two hours?

In the **Costs** scene, expand **Would more batteries cover 10 ha in two
hours?** Ask the grower how much ground one pixel can represent for the
specific task. Select 10, 25, 35 or 50 mm. These are hypothetical requirements.
A pixel size alone cannot establish whether an insect, animal or gap will
be recognizable. Keep this discussion separate from blind field scoring.

**With the planner's 60% side overlap**, even the coarsest of these
settings rules out a two-hour visit. The numbers below apply to completed
rectangular blocks on flat ground, including a single 400 by 250 m field.
They assume a fresh pack for each flight and no charging during a visit.

| Ground spacing limit | Maximum lane spacing | Two-hour area ceiling | Minimum lane travel for 10 ha | Minimum packs | Minimum billed minutes | Seasonal floor |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 10 mm | 1.36 m | 0.4717 ha | 73,529 m | 162 | 2,580 | $8,141.10 |
| 25 mm | 3.40 m | 1.1792 ha | 29,411 m | 65 | 1,031 | $3,588.10 |
| 35 mm | 4.76 m | 1.6508 ha | 21,008 m | 47 | 738 | $2,732.10 |
| 50 mm | 6.79 m | 2.3548 ha | 14,727 m | 33 | 517 | $2,080.10 |

At 50 mm, the five full attempts across four farms already cost at least
$1,248.10 more per season than the $832 service assumption. This comparison
excludes extra travel between blocks, processing and any additional days
of setup. Even the minimum time exceeds eight hours per visit. No route or
capture quality has been established. A price floor does not make an
unschedulable visit available for purchase.

The [planner](../resources/functions/drone/mapping/planner.ts) fits a square
in the optical disc. Its side is at most 480 times the requested pixel
spacing divided by √2. Multiply by 0.4 for the remaining strip width and
round **up** to centimetres. The planner spaces lanes at strip midpoints.
Across a rectangle, chord length rises linearly, may plateau and then
falls linearly, or stays constant for an axis-aligned sweep. Its midpoint
value is therefore at least the strip average. Summing lane lengths times
the spacing bound covers at least the rectangle area, at any heading.
This argument also sums over rectangular subdivisions. Do not apply it to
arbitrary boundaries with holes or to a partially flown block.

Multiply the spacing bound by the 3,468 m travel ceiling below and round
area up to whole square metres. For the reverse calculation divide
100,000 m² by spacing, round travel down to whole metres and apply the
same pack, time and crew assumptions below. This grants zero distance for
all connecting legs, takeoff, return and landing.

At 10 mm the disk profile also fails its timing check. With equal front
and side overlap, the same spacing bound before rounding applies along the
lane. The [station rule](../resources/functions/drone/mapping/stations.ts)
takes the larger of 80% of capture spacing and 0.2 seconds of travel. At
0.6 m/s this leaves at most 1,811 ms rounded up. The
[series profile](../examples/survey-series.json) requires 3,000 ms.
A longer interval alone cannot verify real camera performance.

**Ignoring overlap** gives a much looser bound. Use this second comparison
to explain why continuous imaging alone can make the same visit look cheap.

| Maximum ground spacing per pixel | Two-hour coverage ceiling | Minimum fresh packs for 10 ha | Minimum billed minutes for 10 ha | Seasonal cost floor |
| ---: | ---: | ---: | ---: | ---: |
| 10 mm | 2.7744 ha | 28 | 438 | $1,847.10 |
| 25 mm | 6.9360 ha | 12 | 176 | $1,083.10 |
| 35 mm | 9.7104 ha | 8 | 123 | $917.10 |
| 50 mm | Inconclusive | 6 | 87 | $815.10 |

At 25 mm the time limit rules out the visit even with free launch site
moves and unlimited charged packs. The $1,083.10 floor assumes a longer
appointment and already exceeds the $832 example service. At 50 mm the
continuous imaging bound leaves $16.90 before reaching that service price. Nine more paid
minutes on each of five attempts cost $18. No actual saving or route has
been demonstrated.

Run `bun scripts/qualify-farm-optics.ts --sites` for the geometry and time
bounds in `detail`. The demo then uses the four-farm ledger, replacing
crew minutes for all five full attempts and adding $60 for each pack
beyond the two included. Packs are recharged between appointments.
Other charges stay fixed. Crew minutes round up per attempt. The service
quote and editable prices remain independent.

**Why these are limits.** Use the flat, ideal nadir AI Camera model below
with a 640 × 480 output. Its diagonal is 800 pixels. At 25 mm per pixel
the footprint fits in a disc of diameter at most 20 m. For a flight at
height `h` the disc radius `r` is less than `h`. For total path length
`L`, ascent and descent consume at least `2h`. Sweeping the disc over
the remaining path gives at most `πr² + 2r(L - 2h) ≤ 2rL` square metres.
This grants continuous imaging and ignores overlap losses, stops beyond
the minimum, camera throughput and storage. The inequality holds separately
for each flight, including when the launch site or height changes.

With `n` flights, travel is bounded by both `454.2n` metres of usable
pack range and `0.6 × (7200 - 20n - 180(n - 1))` metres of remaining
time. The first bound increases and the second decreases. The largest
feasible upper bound for whole flights occurs at eight, giving 3,468 m.
Multiply by the diameter to bound area. Conversely, divide 100,000 m² by
the diameter for a minimum distance. Count whole packs at 454.2 m each,
then add 20 seconds per flight and 180 seconds per swap to travel time.
The four rows use the same 240 W, 74 Wh and 30% reserve assumptions.
Actual loaded consumption and accepted coverage still need measurement.

#### Can moving the launch point cover 10 ha?

Run `bun scripts/qualify-farm-optics.ts --sites` for a separate flat-field
study of the ideal AI Camera with the 640 by 480 disk profile. The field
measures 400 by 250 m. Each block has its own central launch and recovery
point. Each flight gets a fresh pack, with three minutes between flights.
No heading or layout tested fits the two-hour shared farm assumption.

**Why one home cannot work in this model.** The usable 51.8 Wh at 240 W
lasts 777 seconds. After the 16 second allowance and at least four seconds
of settling, the 0.6 m/s model permits at most 454.2 m of travel. For height
`h` the round trip leaves at most `227.1 - h` metres of horizontal reach.
The lens half-diagonal projects less than `h` beyond the camera. Even with
the best home position one of the opposite corners is at least 235.85 m
away (rounded). Changing direction or swapping packs at that home cannot
bring all four corners into view.

**Two full packs, even with independent homes.** At optical depth `d`, an
ideal frame fits in a disc of radius `r = k d`, with `k` equal to half the
sensor diagonal divided by focal length. Start with that disc and sweep
it along every horizontal segment. Each metre can add at most `2r` square
metres, even with continuous imaging during transit. The resulting upper
bound is `πr² + 2r(454.2 - 2(d + 0.04))` per flight. This concave quadratic
is increasing through the fixture's maximum depth of 75 m. Over two flights
it allows at most 99,888 m², rounded up, before accounting for overlaps.
The difference from 100,000 m² is small. This bound applies only to the
stated synthetic geometry, power and timing. A different lens, speed or
measured load needs its own calculation.

The grid comparison checks 24 headings at each of 12, 30, 60 and 75 m.
One local plan represents congruent blocks with identical flat terrain,
camera and centre-relative coordinates. Counts include every block, every
return and one fewer swap than flights. The table shows the fastest sampled
schedule at 60 m with two views at the sampled interior and edge points.

| Homes | Block dimensions | Heading | Photos | Fresh packs | Flight and swap time |
| ---: | --- | ---: | ---: | ---: | ---: |
| 1 | 400 × 250 m | None | | | |
| 4 | 200 × 125 m | None | | | |
| 8 | 100 × 125 m | −15° | 496 | 40 | 10 h 4 min 12 s |
| 16 | 100 × 62.5 m | −90° | 480 | 32 | 8 h 6 min 4 s |

The last row has 23,584 s airborne and 5,580 s of swaps. Ground sampling
is about 125 mm per pixel. At 12 m the same layout needs 112 flights
and 95,804 s at about 25 mm per pixel. Agree on detail before comparing
prices. These plans omit moving the crew, access to each home, setup,
travel, processing and joining the block maps. Simulator checks still
report blockers. No continuous coverage, field result or flight is verified.

**Share one launch point between two blocks.** The same command also
returns `sharedHome`. Divide the 400 m length into six equal bands and
place a local origin at each band's centre. Split the 250 m width at the
origin. Sweep the western half starting westward and the eastern half
starting eastward. Each two-lane flight returns toward the seam on its
second lane. Each half needs two flights. This layout assumes access to
all six centres, with no crop damage or obstacles.

| At 60 m with 60% overlaps | 16 central homes | 6 shared homes |
| --- | ---: | ---: |
| Photos | 480 | 480 |
| Charged packs | 32 | 24 |
| Airborne seconds | 23,584 | 17,388 |
| Swap seconds | 5,580 | 4,140 |
| Rounded survey minutes plus three minutes per move | 532 | 374 |

Each half independently has two views at all 4,096 interior and 128 edge
samples in the ideal model. The smallest modeled margin above the 30%
reserve is about 3.53 Wh. The six bands repeat the same local geometry.
Sample counts do not establish continuous coverage or successful stitching.
The 480 photos exceed the 54-image combined simulator budget, and both
directions have additional simulator blockers. The 374 minutes still
exceed the two-hour window. See the [current cost comparison](hardware.md#what-does-the-same-aircraft-cost-on-the-demo-routes)
for this additional layout. In the offline demo, enable shared access to include it.

**How the 16-home result changes the price.** In a private copy of
[the four-farm forecast](../examples/farming-shared-costs.csv), change
`shared-x500` from 133239 to 313239 cents. The price includes two packs
already, so add 30 at $60 once. Allow a full charge between appointments
and change `crewMinutes` to 487 for all five shared X500 attempts, including
the repeat. Leave the other options and charges unchanged. Run
`./buddy farming:costs` with the path to that copy.

The revised shared X500 uses 2,435 crew minutes. Its first season costs
$4,354.39 and the four-season average rises from $797.10 to $2,005.10.
The service assumption stays at $832. This comparison assumes all four maps
are eventually accepted and that every visit needs a full survey. The
times still exclude the work listed above. Neither the assumed service
price nor the time available for charging has been verified with a grower.

#### Compare time between launch sites

In the partner tour open **Costs**, expand **What if we move the launch
point?** and select the extra minutes per move. The buttons reprice the
fixed four-farm example independently of the quote inputs. Both default layouts
use the fastest sampled direction at 60 m from 24 headings. The second
layout divides the same field into six rows and five columns, with 450
photos and 30 fresh packs. Both still have simulator blockers.
To reproduce all prices below, set 574 field minutes, 32 charged packs
and zero other paid minutes. The initial two-hour visit with two packs
cannot support either layout.

| Extra minutes per move | 16 sites per visit | 30 sites per visit | 16 sites per season | 30 sites per season |
| ---: | ---: | ---: | ---: | ---: |
| 0 | 487 min | 458 min | $2,005.10 | $1,917.10 |
| 3 | 532 min | 545 min | $2,095.10 | $2,091.10 |
| 4 | 547 min | 574 min | $2,125.10 | $2,149.10 |

At three minutes the extra 13 paid minutes on each of five visits cost
$26 at $24 per hour. Buying two fewer packs saves $30 per season over
four seasons. At four minutes, the extra labour costs $54 and the 16-site
layout saves $24. Neither approaches the assumed $832 service. Measure
the time between landing and the next departure beyond the three minutes
already counted for each swap. The comparison assumes 15 or 29 moves,
with no return walk after the last site. Driving time, initial setup,
processing and joining maps still need separate estimates.

**Check field access and charged packs.** For one uninterrupted visit,
subtract setup, packing, the return walk and any other time unavailable
for the survey from the field access window. Enter the remaining whole
minutes and the number of charged packs available on arrival. Assume
one pack per sortie and no charging in the field. The comparison uses
rounded survey and swap minutes plus the selected delay for each move.
It keeps elapsed time separate from paid minutes for multiple people.

Leave shared access off. Try 540 available minutes, 30 packs and three minutes per move. The 16
sites need 532 minutes and 32 packs. The 30 sites need 545 minutes and
30 packs. Each misses a different limit. The seasonal layout prices,
ranking and download disappear. Try each change separately.

| Net field minutes | Charged packs | Layouts included alongside service |
| ---: | ---: | --- |
| 540 | 30 | None, no CSV |
| 540 | 32 | 16 sites only |
| 545 | 30 | 30 sites only |
| 545 | 32 | Both |

These limits apply to every visit. Each forecast retains the cost of
buying the packs required by that layout, even if the crew already owns
them. Neither layout passes simulation. The unfiltered examples above
are for exploring costs only.

**Include the rest of the visit.** Under **Other paid minutes per visit**,
try 40 minutes for the round trip, 15 for setup and packing and 45 for
processing and joining maps. Enter crew minutes, including the return walk
once. For two paid people working 15 minutes each, enter 30 minutes.
The example keeps a separate $15 travel expense per attempt and a $24
hourly rate. Count travel labour once even if the operator also drives.

Set 545 available field minutes and 32 packs to compare both layouts.
With three minutes per move, the 16-site layout now needs 632 crew minutes
per visit and the 30-site layout needs 645. Five full attempts add $200
per season to either layout. The first season costs $4,644.39 and
$4,550.39 respectively. The four-season averages are $2,295.10 and
$2,291.10 versus the same $832 example service. The default zeroes
reproduce the table above. These examples exclude charging labour and
access delays. Neither layout has passed the simulator checks.

Select **Save layout and service forecasts as CSV** and run
`./buddy farming:costs forecast-x500-3-40-15-45-545min-32packs-777s.csv` from the repository
with the path to the downloaded file. The filename records minutes per
move, drive, setup and processing, then the field window and charged pack count.
The ledger carries only the included bids. The command cannot reconstruct
the field limits from the rows. Keep the original filename with the forecast.
The CSV records total
crew minutes per attempt. The rejected map and its replacement both count.
The service covers the same requested area. Confirm equivalent resolution,
quality, lead time and repeat terms before comparing real quotes.

**Test shared access.** Keep the three-minute moves and the 40, 15 and
45 other paid minutes above. Set 540 available minutes and 30 charged packs.
Select **Assume access to all six centres**. The six-site layout needs 374
field minutes and 24 packs. It is the only included layout. The 474 paid
minutes per visit give $1,859.10 per season, $1,027.10 above service.
The fixed two-pack price here is $1,332.39. The connected price check
substitutes the available parts price and can give a different total.

Set 545 minutes and 32 packs to compare all three layouts and save
`forecast-x500-shared-3-40-15-45-545min-32packs-777s.csv`. The shared filename
marks the access assumption. Select **Remove shared sites** to exclude that
route from the displayed prices, comparison and new downloads. Prior files
remain unchanged. Ask the grower about access and the cost of verifying
the joined map. All three layouts still fail simulation.

**Check the longest flight.** Leave seven centres off. Keep all six centres available, three minutes
per move, 545 field minutes and 32 charged packs. Adjust **Usable seconds
per pack**. Enter a hypothetical whole number after setting aside reserve.
The default ceiling of 777 s comes from 74 Wh with 30% held back at a
constant 240 W. This is a model assumption. Neither an empty-aircraft
hover time nor a weighed payload establishes loaded endurance.

| Seconds available per flight | Layouts in the forecast |
| ---: | --- |
| 0 to 724 | None, no CSV |
| 725 to 736 | 6 sites |
| 737 to 741 | 6 and 16 sites |
| 742 to 777 | All three |

Each fixed schedule uses its longest planned flight rounded up to a
whole second, including launch, recovery and timing allowances. For
example, 720 seconds leaves the six-site route five seconds short.
Buying spare packs cannot shorten that flight. A shorter route requires
fresh planning and coverage checks. The screen does not search for a
different heading or divide lanes again. The filename records the selected
limit. The CSV itself contains only the cost inputs for included layouts
and service. Keep the original filename with the visit assumptions.

**Replan for a 12-minute pack.** At 720 usable seconds, select **Assume
access to all seven centres**. This is a separate set of launch points.
Access to the six centres does not imply access to these seven. The
fourth option is a fixed plan generated at 259 W. The seconds input
screens the stored routes without changing them.

To reproduce the replanning comparison, run
`bun scripts/qualify-farm-optics.ts --sites` and inspect `loaded`.
Both runs use the same 74 Wh pack, 30% reserve and a hypothetical
constant 259 W. The usable 51.8 Wh gives 720 seconds. Keep the original
60 m altitude, 0.6 m/s and opposite sweeps at -90 and 90 degrees.
The planner partitions whole lanes again for each half of a strip,
including the return to the centre. Repeat that geometry along 400 m.
The comparison covers these three strip layouts and headings only.

| Replanned strips | Flights per half | Longest flight | Packs | Photos | Minutes including swaps and moves |
| ---: | ---: | ---: | ---: | ---: | ---: |
| 6 | 4 | 683 s | 48 | 480 | 690 |
| 7 | 2 | 713 s | 28 | 560 | 432 |
| 12 | 1 | 697 s | 24 | 480 | 381 |

The six-strip row here is a diagnostic comparison. The six-centre
button still uses the earlier 240 W schedule. For seven strips the
planner totals 19,964 flight seconds and 27 three-minute swaps. Round
up once to 414 minutes and add six three-minute moves. The smallest
modeled margin above reserve is only 0.57 Wh rounded. This result
does not establish loaded flight time or safe operating margins.

Leave access to twelve centres off. At 545 minutes, 32 packs, 720 seconds
and 100 additional paid minutes, only seven sites fit. Each season averages
$2,035.10 against $832 for service. Try 712 seconds or 27 packs to see
the price disappear. The filename includes `-seven` when access is
assumed. All 4,096 interior and 128 edge samples per half have at least
two modeled views. The 560 photos exceed the combined simulator limit
of 54. The camera, altitude and other simulator checks still fail.

Restore 720 seconds and 32 packs. Select **Assume access to all twelve
centres**. With three-minute moves, the fixed demo price is $1,873.10
per season. Each extra minute per move adds $10 per season relative
to seven sites across five visits. At 18 minutes per move the twelve
sites need 546 field minutes, one more than available. With a longer
window, seven sites become cheaper at 20 whole minutes per move.
These comparisons exclude marker work. Check the [additional joins
and repeat map](mapping.md#compare-twelve-narrower-survey-strips)
before deciding whether the extra access is worthwhile.

In **Costs**, expand **What if we move the launch point?** and then
**What if a flight comes back without photos?** Try **24 packs**. Ask
whether the crew could replace flight 16 at site 8 and still finish
all twelve sites. The failed flight has used its battery. Only a
return visit fits. Choose **Try 25 packs** to compare that return
with repeating the missed set of 20 photos before moving on. The
slider changes which flight failed. The two presets reset the visit
inputs and slider.

The fixed demo bid gives $1,921.10 per season for a complete return
and $1,725.50 for an immediate repeat. Both include a minute to check
each landing. The [live price check](hardware.md#can-a-spare-pack-save-a-return-trip)
uses current parts bids. To test the limit, set available field minutes
above the example to 420. The crew now needs 25 more seconds. Save
the CSV and check that only the full return and service remain.
Raise each check to 120 seconds and neither survey fits. These are
synthetic schedules. The exercise assumes a known failure and a fix
within the check time. It excludes marker work and cannot verify the
condition of any camera or battery.

The [seven-strip replay](mapping.md#replay-the-seven-strip-map) now
combines 560 synthetic images in one map. The
[storage test](mapping.md#measure-photo-storage-with-published-crop-imagery)
suggests about 381 MiB per 560 photos at its measured mean. Allow space
for both the source and archive copies. The Pi camera still needs testing.
For a [three-visit demonstration](mapping.md#replay-a-growing-patch-over-three-visits),
open `start.svg` and follow the new patch from 100 to 400 m².
The 2 GiB original PNG budget spans all visits in version 2. Field access, capture quality
and processing time within the cost allowance remain unverified.

Include the cost of measuring ground points and identifying them in the
photos. The three-visit example uses 2,608 synthetic positions and
25,560 image observations. Those counts describe this example only.
At even five seconds per observation, 8,520 marks per visit would take
11 hours and 50 minutes before surveying or checking the results.
The [shared marker demo](mapping.md#compare-shared-survey-markers)
reduces that estimate to about eight hours inside the field or six hours
and 23 minutes with 136 positions beyond the boundary. Check access
and count time spent placing and surveying markers before comparing costs.
Keep manual review in the estimate. On 28 held-out survey photos the
[checker search](mapping.md#can-a-checker-identify-a-surveyed-point-automatically)
ranked a candidate within 10 pixels of the published mark first in only
12 photos. It cannot identify the surveyed point. The
[coded marker replay](mapping.md#test-coded-survey-markers) shows how
covering part of a marker can produce another valid ID. Play both scenes
before discussing marker costs with a grower.
The [bulk import](mapping.md#import-exposure-times-and-surveyed-points-in-bulk)
removes repeated data entry. Time the actual survey and marking process
before using a service quote.

#### Check the joins between survey blocks

In **Costs**, open **What if we move the launch point?** and then **What
if one flight loses its photos?** This separate rehearsal always uses the
seven-centre example. Set the slider to 2 and then 3. Both losses affect
130.91 m, but the long orange section moves from west to east. Flight 1
affects only 5.91 m. Restore 0 for the complete set. This replay leaves
the price forecast unchanged. It does not estimate a partial return trip.

Run `bun scripts/qualify-farm-optics.ts --sites`. Inspect `sharedHome.seams`
and both `loaded[].seams` entries. Number strips from south to north,
starting at 1. Within each strip number the west flights first, then east,
in planner order. The centre join runs south to north. The north-west
and north-east joins run west to east on the boundary with the next
strip. Gap offsets are metres from the start of each segment. Only the
two adjacent blocks contribute to each check.

For the ideal flat field, the script projects every planned station
using the calibrated lever arm, a level north-aligned body and a
distortion-free pinhole model. Each projected rectangle is inset by
1 mm on every edge. Split the join wherever an image starts or ends.
Within each interval, count views separately from the two blocks.
For each side take the second largest distance that one photo extends
in **both** directions across the join. The smallest such distance
over both sides and all intervals is `radiusM`. This gives a lower
bound on the half-width with at least two views from each block.

| Plan | Internal joins | Minimum views per side | Half-width rounded down | Most additional length below two views after losing one flight |
| --- | ---: | ---: | ---: | ---: |
| 6 centres, 240 W | 1,650 m | 6 | 21.46 m | 136.86 m |
| 6 centres, 259 W | 1,650 m | 6 | 21.46 m | 0 m |
| 7 centres, 259 W | 1,900 m | 6 | 22.65 m | 130.91 m |

The two six-centre campaigns take the same planned photos but partition
them across different flights. Losing a shorter flight can preserve
two views on the joins while still leaving holes elsewhere. The check
assumes exact placement of every local origin. It does not measure
image texture, blur, timestamp error, misregistration, terrain relief
or alignment. Inspect actual common landmarks and independent check
points before accepting a joined map. Never infer a successful survey
from a zero on the slider.

#### Prepare a seasonal ledger

Use the exact headings and section order shown in the files. Supply plain
ASCII, comma-separated fields, no quotes, up to 512 KiB and 10,000 lines.
Use opaque lowercase IDs beginning with a letter and containing only
letters, digits and hyphens, at most 48 characters. Enter unsigned whole
numbers without leading zeroes. Keep the report and ledger private.

1. Declare evidence as `synthetic`, `forecast` or `operator-reported`. Choose
   mapping, irrigation, pest, harvest, herd or fence and a single currency
   (USD, EUR, GBP, CAD, AUD or CHF). All money fields are cents.
2. Enter 2 to 32 options. Count complete aircraft, including sensors,
   onboard computers, mounts and batteries. Enter common equipment and
   one-time setup once under `sharedCents`. Include delivery and tax.
   Allocate each purchase evenly over `seasons` with zero residual value.
   Use zero aircraft and zero unit price for a service or manual inspection.
   With no capital, set seasons to one. Use `fixedCents` for recurring
   seasonal costs such as insurance, maintenance or a service minimum.
   Include financing costs separately here if needed. Use a common loaded
   hourly rate per crew member within an option.
3. Define non-overlapping work items in square metres, or metres for fences.
   Split partly accepted work into smaller items. For repeated scheduled
   inspections use a distinct ID per period. Apply the same work list to
   all options. IDs alone cannot detect overlapping geography.
4. Record each attempt in time order with a unique attempt ID. Include
   travel, scouting, analysis and follow-up in total person-minutes. Enter
   travel expenses, service charges and other costs such as energy and
   battery wear separately. Allocate a shared trip cost only once. Record
   `accepted`, `rejected` or `unknown`. Every work item needs a row per
   option. A retry uses the original work ID and a fresh attempt ID.
   An accepted item is final. Unknown and rejected attempts remain charged.

First-season cost includes purchases, crew and all expenses. Seasonal cost
replaces the purchases with their straight-line allocation. Rates divide
the unrounded seasonal cost by accepted hectares or kilometres only.
Money rounds once per displayed result to the nearest cent, half up.

No acceptance gives a null rate. The last outcome determines unresolved
or rejected quantity. Counts of rejected and unknown attempts include retries.
Exit 0 means complete declared coverage, 2 means partial, and 1 means invalid
input or delivery failure. Keep the SHA-256 of the exact input with results.

#### Check crew time against a visit log

Keep the original time records and ledger private. Use anonymous worker
codes. For an example with simultaneous work and a rejected attempt, run

```sh
./buddy farming:costs examples/farming-costs.csv --crew examples/farming-crew.csv
```

The installed staff CLI accepts the same arguments after `./drone`.
The [example](../examples/farming-crew.csv) is synthetic. For a trial,
agree on the requested area and acceptance criteria first. Record start
and end times as you work, including travel, handovers and any repeat.
Keep a separate record of the grower's decision. Use the same attempt IDs
in the ledger and time log. Never omit a rejected attempt to improve the
result.

1. Finish the ledger and run `farming:costs` on it alone. Copy its
   `sourceSha256` into the first line of the time log after
   `farm-crew-v1,`. This binds the log to the exact ledger bytes.
   If the ledger changes, reconcile the original records again before
   issuing a new pair.
2. Keep the header `attempt,worker,activity,startUtc,endUtc`. Enter
   positive intervals on whole UTC minutes, such as
   `2026-09-01T08:00:00Z` through `2026-09-01T08:10:00Z`. Use the
   same anonymous code for a worker throughout the file. Begin with a
   lowercase letter and use lowercase letters, digits or hyphens up
   to 48 characters. A worker's intervals may touch but never overlap,
   even across attempts. Allocate shared time once. Exclude unpaid breaks.
3. Use `travel`, `setup`, `survey`, `swap`, `move`, `supervision`,
   `processing`, `follow-up` or `other`. Include every paid worker
   on every option, including any time spent managing a service. Use no
   rows for a zero-minute attempt. Supply at least one interval overall.
4. Run with `--crew`. The log must fit in 1 MiB. A mismatch on any
   attempt, unknown ID or malformed interval stops the check with exit 1.
   An incomplete comparison still returns 2.

`crew.options` reports minutes by activity and the time charged to
rejected and unknown attempts. The first example option costs 140
person-minutes over 125 active minutes. The 15 extra minutes came from
a second worker. These are paid intervals, not a measurement of total
time in the field. The report omits worker codes and timestamps.

`crew.requiredSavings` compares only fully accepted options. It gives
the smallest whole number of paid minutes to save across the season
to match the reference, holding all other costs fixed. Compare
`firstSeasonMinutes` for upfront purchases and `seasonalMinutes` for
annualized purchases. `seasonalMinutesWithoutFleetCapital` removes only
the fleet's purchases and retains its operating costs and the full
reference cost. Zero means the target is already met. A null means even
eliminating all fleet labour cannot close that gap. These are arithmetic
limits. They do not justify skipping supervision, required checks or
rest periods. Matching totals cannot establish real attendance, work
quality or grower acceptance.

## Inspect a fence between patrols

Use [the synthetic patrol](../examples/fence/) to rehearse the
[livestock and fence workflow](https://github.com/theopenfarm/openfarm.ing/issues/12).
This offline comparison needs already aligned, calibrated grey image strips
of one visible rail. It can highlight a change for a field walk. It cannot
locate a fence in an arbitrary photo, authenticate the patrol, determine
whether a fence is safe or confirm damage.

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:fence examples/fence/route.json examples/fence/prior.json examples/fence/today.json 1796631300000 "$trial/patrol" --review examples/fence/review.json
```

Exit 2 is expected. Open `inspection.svg` inside the new directory.
Of the planned 32 m, the first section lost rail contrast between 3 m
and 5 m from its start. Check that span on foot. The third section has
1 m masked and the fourth lacks its current image. Revisit both.
The remaining 21 m showed no loss above the agreed threshold. Exit 0
means every column could be assessed, even if the patrol flagged changes.
Exit 1 indicates invalid input or failed publication. The compiled CLI
accepts the same arguments with `drone` in place of `./buddy`.

Open a private copy of `intervals.geojson` in an offline GIS. Style
by `coverage` and inspect `state` for the reason. Each feature groups
runs of one state on one segment. Separate runs remain disconnected.
Use `lengthMm` for their combined length. For a single run, `fromMm`
and `toMm` start at the segment's first endpoint. For multiple runs
these fields are null. Read each offset in `report.json` instead.
Coordinates interpolate the original strip column boundaries
in UTM before conversion to WGS84. Lines crossing the date line are
[split at the boundary](https://www.rfc-editor.org/rfc/rfc7946.html#section-3.1.9).
Match `segment` to the original captures in `report.json`. A
`segmentDecision` applies to the entire section and never changes a
reading. Verify the zone, alignment and landmarks on site. The synthetic
example is for rehearsal only.

For a blind walk, give the independent scout a copy of only the
`blind` folder. Label `locations.geojson` by `sample`. Each planned
section appears once, including those without images. Record checks in
the copied `checks.csv` by section. Leave a partially walked section
unchecked unless damage was observed. The prediction map and image
sheet stay with the reviewer until checks are complete.

1. Freeze the directed route and its revision. Use the example's exact
   fields, `synthetic`, `benchmark` or `field` source, WGS84 UTM EPSG
   code and integer millimetres in easting, northing order. Use opaque
   lowercase IDs of 1 to 64 letters, digits or hyphens starting with a
   letter. Each of 1 to 256 straight sections must start where the last
   ended. Collinear overlaps are rejected. Lengths are rounded to the
   nearest millimetre. Use 8 to 1,024 equally spaced columns per section
   and at most 1 km per section. Set contrast, loss and minimum span
   thresholds before looking at results. The example values are arbitrary.
2. Supply two distinct patrols bound to the same route file SHA-256.
   Each JSON file is limited to 4 MiB. Omit a view when unavailable.
   Each view requires a unique capture ID, Unix millisecond timestamp,
   calibration and alignment references, registration error in thousandths
   of a pixel and an absolute per-pixel error bound in digital numbers (DN).
   Retain original photographs and registration records privately with
   those IDs. The declared bounds, sources and timestamps are unverified.
3. For each section, encode nine rows of unsigned 8-bit grey samples, then
   one visibility row (1 usable, 0 masked), in row-major order from the
   section start toward its end. Use standard padded Base64 and SHA-256
   of those decoded bytes. The middle three rows must follow the rail,
   with three background rows on either side. Mask occlusions and any
   alignment or lighting change beyond the error model. A calibration
   mismatch, combined registration uncertainty of half a pixel or more,
   reversed or future captures, stale evidence or a flat current image
   leaves the section unknown. Both age limits use the assessment time.
4. Inspect all intervals in `report.json`. For each column the signed rail
   contrast is the smaller absolute difference of the centre mean from
   each flank mean when both differences share a sign, otherwise zero.
   The reference magnitude must meet the minimum after subtracting twice
   its DN error. Loss measures the decrease in the reference polarity,
   with uncertainty twice the sum of both DN errors. Red requires the
   lower loss bound to meet the threshold over a contiguous minimum span.
   Teal requires the upper bound below threshold. Masked, clipped, weak,
   ambiguous and short losses stay amber. Short gaps never join two runs.
   Column intervals include the start and exclude the end. Flagged spans
   include interpolated UTM endpoints. The drawing scales each strip to
   fit and labels the first loss. Use the report for every location.

   Include `report.json` in Scout review to see each section’s sample
   spacing and the consecutive samples required for a flag. Divide section
   length by column count to get the spacing. Divide the minimum loss run
   by that spacing and round up before rounding any interval endpoints.
   An 8 m section with 64 columns samples every 125 mm. A 1 m minimum
   takes eight consecutive loss samples. A 25 mm gap can fall between
   samples. In the synthetic photos, a 950 mm gap starting at 3 m flagged
   eight columns. Moving it 93 mm along the rail left only seven and the
   section became unknown. Walk apparently clear sections too. Agree on
   the smallest relevant break with the grower and test several offsets
   against measured gaps before relying on a survey. Denser sampling
   still requires sufficient image resolution and registration accuracy.

5. Keep the entire bundle, including the two patrol inputs, route,
   `survey.csv`, report, sheet and completion manifest. The destination
   must be new under a trusted private parent. Save the printed manifest
   digest separately. Omit `--review` initially. For human follow-up put
   the survey digest, reviewer ID, time and `visit`, `recapture` or
   `defer` decisions in a review file. Repeat with the same inputs and
   assessment time into another new directory. Decisions cannot edit
   predictions. Run [independent ground checks](#compare-scouting-samples-with-ground-checks)
   on the survey. A segment with any flagged run stays flagged even if
   part of it is unknown. Preserve the separate unknown length. A segment
   can be clear only with complete support and no qualifying loss.

### Extract top rail strips from photographs

For a straight rail with a visible top surface on a surveyed horizontal
plane, run the [seven-photo example](../examples/fence/photos/campaign.json).
The [fixture camera](../examples/fence/photos/generate.ts) renders two
oblique views with different perspectives. Exit 2 preserves a two-metre
loss, a masked metre and a missing eight-metre section.

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:fence-photos examples/fence/route.json examples/fence/photos/campaign.json 1796631300000 "$trial/photos"
```

Open `inspection.svg` and `intervals.geojson` in the output. Check
`extraction.json` for visible columns, registration residuals and
the largest displacement from a planned sample to its source pixel
centre. The manifest binds the original PNGs, campaign, route,
extracted strips and review. Replay with the retained `route.json`
and `photos/campaign.json` into another new directory. Use the resulting
survey digest for `--review`. Decisions for the separate strip fixture
cannot be transferred.

1. Freeze the directed route at the **rail centreline**. Use the exact
   route digest and one visit ID per patrol. Place the undistorted,
   radiometrically comparable RGB or RGBA PNGs beside the campaign as
   `<captureId>.png`. Bind each image to the visit, segment, trigger,
   capture time and SHA-256. Supply at most one image per section per
   visit. Omit both trigger and image for a missing observation. A
   logged image with missing bytes, a reused image or a mismatched
   trigger rejects publication.
2. Follow the [planar control procedure](mapping.md#field-preparation)
   with all controls and independent checks in the rail plane. Ground
   points below an elevated rail cannot establish this transform.
   Mask occlusions and unusable backgrounds with transparent pixels.
   Without alpha the operator declares the entire footprint visible.
   Keep original camera files and mask provenance privately.
3. Use a common calibration ID, a declared grey error bound in DN and
   row pitch in integer millimetres. Space the samples so three central
   rows cover the rail and three on each side sample its background.
   The extractor samples the containing pixel at each column centre
   and rounds (red + 2 × green + blue) / 4. Any unsupported, transparent
   or clipped sample masks that column. A flat visible image supplies
   no change evidence.
4. The registration budget adds the declared tolerance to the maximum
   pixel-centre displacement over supported columns, then rounds up in
   thousandths of the smaller row or column spacing. A combined budget
   reaching half a sample leaves the section unknown. These checks
   cannot establish physical calibration, visibility or damage.

This workflow needs a known centreline and marked controls. It does
not locate arbitrary wires, compensate for sag or correct parallax
from objects outside the rail plane.

## Review harvest moisture by zone

Use [the harvest example](../examples/harvest/) to rehearse a private
[zone review](https://github.com/theopenfarm/openfarm.ing/issues/47).
The example's crop, method, limits, locations and decisions are synthetic.
There is no default moisture target. For example, [Minnesota Extension](https://extension.umn.edu/agriculture/crop-production/corn/harvesting-drought-stressed-corn-silage)
explains why representative measurements and the intended storage method
matter for corn silage. Agree on a local standard with the grower first.
Imagery can guide sampling. It cannot supply a moisture reading here.

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:harvest examples/harvest/plan.csv examples/harvest/samples.csv 2026-09-02T11:00:00Z --review examples/harvest/review.csv --survey "$trial/survey.csv" > "$trial/report.json"
```

Expect exit 2. Plot 01 meets the declared standard, plot 02 is above it,
plot 03 has conflicting sites and plot 04 has no readings. Both last plots
stay unknown. Inspect the private report before continuing. Exit 0 means
all zones have a reviewed result. Exit 1 means invalid input or an I/O
failure. The compiled `drone farming:harvest` accepts the same arguments.

1. Freeze the plan before sampling. Declare source (`synthetic`, `benchmark`
   or `field`), visit, field, revision, WGS84 UTM EPSG code, crop, variety,
   use, wet-basis method, grower ID, approval UTC, inclusive moisture range,
   maximum sample age in minutes and minimum independent sites per zone.
   Use opaque lowercase IDs starting with a letter, up to 64 letters,
   digits or hyphens. The zone roster supports 1 to 1,024 nonoverlapping
   rectangles in integer millimetres, easting then northing. Keep gaps
   outside the assessment. Never extend a rectangle beyond the sampled
   management area to approximate an irregular boundary.
2. Put the exact SHA-256 of the plan bytes in the samples header. Use
   `shasum -a 256 plan.csv` to read it. Record each site once with its
   position, horizontal error bound, collection UTC and agreed method.
   Moisture and absolute error are integer basis points of wet mass
   (6,700 means 67.00%). Each site's uncertainty box must fit strictly
   inside its zone and be disjoint from other sites. Up to 256 sites
   per zone are supported. Use the example column order and headers,
   plain ASCII CSV without quotes, up to 1 MiB per file. Use UTC timestamps
   to whole seconds as shown. Keep private source records for each ID.
3. Run without `--review` for a preliminary report. Review the samples
   and their digest with the grower. Put the samples file SHA-256 in the
   review header. Record one `ready`, `hold` or `defer` decision per reviewed
   zone after collection. Rerun with the review and an explicit assessment
   time at or after review. All decisions are historical as of that time.
   The digests bind files together. They cannot authenticate the grower,
   prove representativeness or verify that the plan was frozen in advance.
4. Readiness requires every measurement interval inside the agreed range
   and matching grower review. Hold requires all intervals on the same
   side outside the range and matching review. Stale, conflicting, uncertain,
   insufficient, deferred or unreviewed evidence stays unknown. A new
   visit requires a new plan and evidence chain. Keep prior visits intact.
5. Use the optional exclusive `--survey` output for the
   [independent check](#compare-scouting-samples-with-ground-checks).
   Ready maps to flagged, hold to clear and unknown to unknown. The worksheet
   binds to the assessment time and evidence digests even if labels repeat.
   Give the scout the blank worksheet and a separate zone key. Keep actual
   harvest disposition and reasons separately from independent measurements.
   A moisture report never authorizes harvesting or assesses crop safety.

### Map harvest evidence and assess a trial

Add `--field` to publish an exclusive private directory. Open copies of
`zones.geojson` and `sites.geojson` together in an offline GIS. Label the
zones by `sample`, style by `decision` and read `reasons` for missing,
stale, conflicting or unreviewed evidence. For a separate view, style by
`moistureBand` (within, above, below or unknown). Divide `minBp` and `maxBp`
by 100 for percentages. A band requires enough recent, consistent samples
including their uncertainty. A missing grower review leaves the decision
unknown even when the moisture band is clear. Filter sites by `role` and
check the sample date, moisture and error bound in the point properties.
The GeoJSON export interpolates UTM rectangle edges at most 50 m apart.
It rejects date-line crossings, edges over 100 km and more than 262,144
vertices in total. The original UTM plan controls site membership.

For a blind walk copy only `blind`. It includes the zone polygons and
blank checks without predictions or original sample positions. Agree
on separate sites, the timing, acceptance criteria and how to measure
labour before collecting evidence. Freeze the original review separately.
For an independent measurement comparison, take both sets of samples
before the assessment cutoff. Share the blank plan and method with the
independent sampler. Keep the second file sealed until the review is frozen.

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:harvest examples/harvest/plan.csv examples/harvest/samples.csv 2026-09-02T11:00:00Z \
  --review examples/harvest/review.csv --independent examples/harvest/independent.csv \
  --outcomes examples/harvest/outcomes.csv --field "$trial/field"
```

The [independent measurements](../examples/harvest/independent.csv)
use the same format, plan digest, method, site minimum, error and age
rules as the original samples. Reusing an ID or overlapping either set
of site uncertainty boxes rejects the comparison. Equivalent measurements
cannot prove independence. Within-band evidence becomes `present` in
`checks.csv`. Consistently above or below becomes `absent`. Insufficient
or uncertain evidence stays `unchecked`. No second grower decision is
used to derive these reference labels.

The optional [dispositions](../examples/harvest/outcomes.csv) header
binds the frozen survey digest, independent file digest and trial close
UTC. Record at most one `harvested` or `held` per zone by the plan's grower,
between assessment and close. Omit unknown dispositions. Keep reasons
and actual time records separately. A later disposition never changes
the original prediction or the moisture reference.

Each rate reports the numerator, denominator and fraction. An empty
denominator gives null. Count zones equally. The false-ready fraction
uses checked ready calls as its denominator. The missed-ready fraction
uses independently ready zones with a known prediction. Coverage counts
comparable zones over all planned zones. Disposition agreement compares
known calls to recorded actions only. Agreement does not measure crop
quality. In this synthetic example two of four zones are comparable.
One is deliberately false ready and one missed ready. The separate
disposition agrees with one of those two calls. Exit 2 also covers
missing reference checks or omitted zones in a supplied disposition file.

Rehearse the comparison using the deliberately disagreeing synthetic checks.

```sh
./buddy farming:worksheet "$trial/survey.csv" "$trial/blank.csv"
./buddy farming:compare "$trial/survey.csv" examples/harvest/checks.csv
```

This produces one false ready and one missed ready. Of the unknown zones,
one was ready on independent inspection and one remained unchecked. Keep
these gaps in the trial report even when the comparison command succeeds.

### Replay Minnesota combine measurements

This retrospective benchmark uses the University of Minnesota Precision
Agriculture Center's [Gartner corn monitor data](https://kwstat.github.io/agridat/reference/gartner.corn.html)
via agridat and [Rdatasets](https://vincentarelbundock.github.io/Rdatasets/).
The source and adapted data are [CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
Keep that attribution, licence and the changes below with redistributed data.
The measurements were collected **during** harvest on November 5, 2011.
They cannot validate pre-harvest predictions or represent independent farm
decisions. No review or harvest outcome is inferred.

Run from the project root with Bun, Buddy and the PROJ command line tools
(tested with PROJ 9.6.0). The script verifies both file digests before use.

```sh
trial=$(mktemp -d)
curl -fL https://vincentarelbundock.github.io/Rdatasets/csv/agridat/gartner.corn.csv -o "$trial/corn.csv"
awk -F, 'NR>1{print $2,$3}' "$trial/corn.csv" |
  LC_ALL=C proj -f '%.3f' +proj=utm +zone=15 +datum=WGS84 > "$trial/utm.tsv"
bun scripts/benchmark-gartner.ts "$trial/corn.csv" "$trial/utm.tsv" "$trial/run"
```

The script assumes WGS84 and uses the documented start of 12:38:03 Central
daylight time plus elapsed seconds. It groups projected points into 135
rectangles of 50 m by 50 m covering the bounding box, including places
outside the crop. Test assumptions are a 1 m position bound per axis,
0.2 percentage points of moisture error, three sites, five hours of freshness
and a 15% to 17% comparison range. These values exercise the code only.
They do not model combine lag, swath width, calibration or a grower's target.

Of 4,949 rows, five had no grain flow, two regressed in time, 350 touched
zone boundaries within the assumed error and 21 had overlapping position
boxes. Both members of each overlapping pair are excluded. The remaining
4,571 readings produced 18 zones within range, one above, none below and
116 unknown. The benchmark checks each zone against independent sample
extrema and every exported site against the source coordinates within
0.00000001 degrees. That tolerance measures conversion agreement only.
All 135 decisions remain unknown. The script expects Buddy exit 2.

For a phone replay select only `plan.csv` and `samples.csv` from
`$trial/run/field` with cutoff `2011-11-05T22:10:42Z`. Compare cell-2
(within), cell-128 (above) and cell-1 (unknown) with the missing review.
Keep this historical exercise separate from a blind grower trial.

### Record independent harvest moisture on a phone

Agree on the plan, method, distinct sites and assessment time with the
grower first. Send the independent sampler only the agreed `plan.csv`,
the blind location map if needed, and the cutoff. The plan includes the
method and acceptance criteria. Keep the original readings, review and
outcomes separate. The plan digest binds the bytes but cannot establish
who took a sample.

Use **Moisture walk** at `/moisture` on the Stacks frontend or the
participant workspace. For a standalone page with no links to the review,
export it from the repository root.

```sh
bun scripts/export-farm-demo.ts Moisture.html --moisture
```

1. Open the page on the sampling device. Use a trusted browser with Web
   Crypto over HTTPS, localhost or a supported local file. Enter the
   assessment cutoff in UTC and select `plan.csv`. Compare field, visit,
   revision, CRS, method and SHA-256 with the archived plan.
2. Select a zone and check the displayed bounds. Enter the unique sample
   ID, actual collection time and observed UTM coordinates and position
   error in metres. Enter the measured percentage and absolute error in
   percentage points. Use a decimal point. The form rejects excess
   precision and sites whose uncertainty boxes touch a boundary or one
   another. **Zones to check** lists each zone below the site minimum or
   with any older readings. The count uses the agreed cutoff and includes
   a sample exactly at the age limit. One second beyond it is too old.
   Newer samples do not cancel an older reading. Keep the original record
   for review. Meeting these two checks alone cannot establish site
   independence, moisture agreement or readiness to harvest.
3. Download `independent.csv` after recording samples and before closing
   the tab. To resume, select the matching plan and the latest download
   together. Restore the original filename if a browser added a suffix.
   The measurements file binds the plan alone. Re-enter the
   agreed time. A removed sample stays in any earlier download.
4. Keep the download sealed until the original grower review is frozen.
   The operator supplies it to `farming:harvest --independent` with the
   original inputs. Only this comparison can check for reused original
   IDs and sites. Never relabel the original samples as independent.

#### Combine independent walks from multiple phones

Split the agreed sites between teams before the walk. Give each team
the same plan bytes, assessment cutoff and method. Use separate ID
prefixes such as `a-` and `b-`. A CSV records collection times and the
plan digest. It does not record who made the measurements or the
assessment cutoff. Confirm both separately.

1. Keep each original download private. Use only the last download
   from each phone. Name copies `independent-a.csv`, `independent-b.csv`
   and so on. Team labels start with a lowercase letter and may
   contain lowercase letters, digits and hyphens, up to 32 characters.
2. In **Moisture walk**, enter the agreed cutoff and select `plan.csv`
   with 2 to 32 named copies in one selection. The combined input
   limit for readings is 1 MiB. Never include the original operator
   readings or a previous combined export.
3. Compare the displayed files and counts with your roster. The page
   cannot detect an omitted team. It rejects the whole selection for
   duplicate filenames, empty walks, a different plan, invalid readings,
   repeated sample IDs or touching or overlapping site uncertainty
   boxes. Check the individual walks against the field records before
   trying again. The combined view is read-only.
4. Check **Zones to check** and retain older samples. Save the single
   `independent.csv` for the operator. Rows follow filename order, then
   the original order within each file. Team labels are absent from
   the export. Keep the source files with the team roster for review.
   Reopening the combined file alone with its plan resumes an ordinary
   editable walk.

#### Rehearse a moisture walk

For a separate synthetic rehearsal, prepare only the sampler materials.
The ordinary five-task kit already contains operator answers and must
stay on a different device during this exercise.

```sh
./buddy farming:practice examples Sampler --moisture
```

Give the sampler the new `Sampler` directory and the `Moisture.html` page exported above. The
directory contains only a plan, a fictional practice card and a manifest.
Confirm the command receipt reads `grower-moisture-v1` with two files.
The installed staff executable accepts the same command with `./drone`
in place of `./buddy`. Keep the operator's review on a different screen.

The exercise uses [the plan](../examples/harvest/plan.csv)
with cutoff `2026-09-02T11:00:00Z`. In plot-01 record `i1` at
`2026-09-02T09:30:00Z`, easting 500030 m, northing 4100010 m, position
error 0.5 m, moisture 72% and error 0.5 percentage points. Save and
resume before recording the other five [fictional measurements](../examples/harvest/independent.csv).
The walk should show six samples and three zones at the site minimum.
Plot 04 stays unchecked. Counts alone cannot establish harvest readiness.

For a separate timing exercise with the same fictional download, reopen
the plan and all six readings at `2026-09-02T15:30:00Z`, then at
`2026-09-02T15:30:01Z`. The first reading crosses the six-hour age limit.
The display changes from three qualifying zones to two. Plot 01 joins
plot 04 in **Zones to check**. The saved CSV must stay identical. Use
the original agreed time for the actual comparison.

### Review a visit on a phone

Open **Harvest review** from **Field observations** on the Stacks
frontend or open `/harvest` in the [packaged farm workspace](farm-companion.md#open-the-farm-workspace).
Use a trusted device and browser over HTTPS or localhost. Keep the
original files on the operator device.

1. Enter the original assessment time in UTC, including seconds and
   the final `Z`. For either synthetic example use `2026-09-02T11:00:00Z`.
2. Select `plan.csv` and `samples.csv` together. Include `review.csv`,
   `independent.csv` and `outcomes.csv` in the same selection when available.
   Use exact names and original bytes. Select only these source files from
   the private field directory. Keep maps, the report and blind forms out
   of this selection. Outcomes require independent measurements.
3. Check the source, field, revision and visit. Read the dated measurements
   and review for each zone. A later action can appear next to an unknown
   decision. An independent measurement does not resolve that decision.
   Compare the agreed limits and person-seconds with the trial result.
4. On the north-up **Field map**, tap a rectangle or use **Inspect a zone**.
   Numbers correspond to the zone list. Use **Fit selected zone** for small
   plots. White circles show original samples and yellow squares show
   independent samples in that zone. Check their timestamps, coordinates
   and uncertainty in the detail panel. Each site shows the measurement
   interval against the approved range and whether the site met the age limit at the original cutoff.
   A sample exactly at the age limit still counts. A second later it is
   stale. The time shown is a sampling limit, never a harvest deadline.
   On plot-03 in the example, s5 is within range and s6 is above it, so
   the zone remains unknown. Symbols may overlap and their size
   does not represent position error. The dimensions cover the bounding
   rectangle of the displayed zones, including any gaps.
5. A red zone marks a false or missed ready call. Grey preserves an unknown
   decision even when a later action exists. Amber marks a reviewed call
   without a resolved independent check. Green and blue show agreement on
   ready or hold. These labels describe the historical comparison only.
   In the four-zone example, plot 01 in the southwest is a false ready,
   plot 02 in the southeast is a missed ready and both northern plots
   remain unknown.
6. Reopen just the plan, samples and review from the example. Choose
   **Next unchecked ready** for plot 01 and **Next unchecked hold** for
   plot 02. Each kind of error could occur in zero or one zone until
   the independent checks arrive. The lower count includes errors already
   observed. The upper count adds every unresolved call in that group.
   These whole-zone counts do not change the trial criteria or measured
   rates. **Next unknown decision** cycles through plots 03 and 04, which
   have no call to score. All buttons follow plan order and wrap around
   even while zoomed in. Selecting a plot leaves its evidence unchanged.
   On a repeat visit, **Verify prior cut** collects plots with a recorded
   earlier harvest separately. The map excludes these from both ranges.
7. Use **Clear harvest review** before sharing the device. A new selection
   or cutoff clears the current result. An explicitly kept earlier visit
   stays in memory until you clear the review, replace it or leave the page.

The page recalculates from the selected files in memory using Web Crypto.
It does not upload the CSVs or save a copy. The digests check consistency
between files. They do not authenticate the source. Verify the original
plan, timing and grower identity separately.

### Read the area behind a harvest comparison

For a standalone partner exercise, build the same Stacks page on a laptop.

```sh
bun scripts/export-farm-demo.ts Harvest.html --harvest
```

Open the file in Chrome. Enter `2026-09-02T11:00:00Z`. Select plan, samples,
review, independent and outcomes CSVs together from [field A](../examples/harvest/).
Repeat with the same five names from [field B](../examples/harvest/unequal/).
Ask which field has more land still to check. Keep the example answers
separate from blind grower exercises.

On the phone or laptop, compare **Planned zones** with **Independent checks**.
The four plots in field A cover 1 ha. The two southern decisions cover
0.5 ha. Both disagree with the independent samples, one in each direction.
The remaining 0.5 ha stays unknown, even though plot 03 was later harvested.

The private report records projected hectares in `areaHa` for each decision
group and in `validation.areaHa` for the comparison. Comparable area includes
both agreements and errors. False-ready and missed-ready areas are subsets.
Unresolved area counts each plot once if either decision or reference is
missing or inconclusive. No independent file means no comparison.

These figures sum the declared UTM rectangles, excluding gaps. They describe
where a decision applies. They cannot establish how much of the crop was
sampled or how much can be cut. The display rounds each value separately to
0.001 ha and marks smaller positive areas. Trial gates still count zones.
In field B, plot 04 grows from 50 to 450 m wide. Two of four plots remain
comparable but now cover just 0.5 of 3 ha. Select plot 04 to inspect the
2.25 ha without original samples.

### Compare two harvest visits

Open all five field A files above and choose **Keep this visit for comparison**.
Enter `2026-09-03T11:00:00Z` and select the three CSVs from
[the repeat visit](../examples/harvest/repeat/). Compare the earlier and
current decisions, then inspect the latest map and samples. Plot 02 moves
from hold to ready. Plot 01 loses its earlier ready status because only one
site was sampled. Recheck that zone. Plot 03 has conflicting measurements,
and the grower recorded a harvest on September 2 at 16:00 UTC. Ask which
part was cut and whether the later samples cover the same crop. Plot 04
remains unsampled. A prior decision never fills a current gap.

To retain a private copy of the comparison, run the same exercise locally.

```sh
trial=$(mktemp -d)
second=examples/harvest/repeat
./buddy farming:harvest "$second/plan.csv" "$second/samples.csv" 2026-09-03T11:00:00Z \
  --review "$second/review.csv" --previous examples/harvest --since 2026-09-02T11:00:00Z \
  --field "$trial/comparison"
```

Expect exit 2 for the partial current visit. The earlier directory must contain
`plan.csv`, `samples.csv` and `review.csv`. Buddy also reads `independent.csv`
and `outcomes.csv` when present. Outcomes require the matched independent
samples. Use the original earlier cutoff.
The private export includes these files under `previous/`, both survey digests
and the reasons in `report.json`, and the change per zone in `zones.geojson`.
Only share the `blind/` directory with an independent scout.

An earlier harvest recorded by the later cutoff replaces the transition
label with `verify-harvest` and sets `repeat.requiresHarvestCheck`. The
recording time does not establish the time of cutting. Both visit decisions
remain available for audit. Records dated after the later cutoff are excluded
from the comparison. Missing records cannot establish that the crop remains.

The repeat map selects the first zone with a recorded harvest and marks
all such zones in purple. **Verify harvest** sets aside each entire zone
once, even when a later moisture review says ready. Check the grower's
boundary and remaining crop. The area set aside is the area in question.
The record cannot establish how much was cut. For field A, the one
hectare divides into 0.25 ha ready, 0 ha on hold, 0.5 ha unknown and
0.25 ha to verify. Selecting plot 03 shows the record time and the
original conflicting samples together.

For the same breakdown in a private export, use `repeat.reviewAreaHa`
and the `reviewStatus` property of each zone in `zones.geojson`.
The four categories are mutually exclusive. Original `areaHa`,
`decision`, survey and independent scores describe the visit alone.
The two-visit comparison includes records only from the chosen earlier
visit. Keeping another visit replaces that baseline. Retain the original
records and review any unresolved harvest before changing the baseline.
No category authorizes harvest.

Use distinct visit IDs and the same source, field revision, zone names and
bounds, coordinate system, grower, crop, moisture standard and trial rules.
The later approval cannot predate the earlier approval. All new primary and
independent measurements and grower reviews must follow the earlier cutoff.
Comparison uses reviewed decisions
only. Inspect harvest records separately, especially if a zone was cut or
replanted between visits. Different sample sites can yield different results.
The comparison cannot establish a drying rate or forecast a harvest date.

#### Check same-day samples against both visits

An observation can be young enough for a single assessment and still belong
to the earlier visit. For example, with a six-hour limit, a 09:40 reading
is less than six hours old at 14:00. If the earlier visit closed at 11:00,
neither that reading nor one collected at 11:00 can independently check
the return. A reading at 11:00:01 passes this timing check only.

Keep the earlier visit selected or provide `--previous` and `--since`.
With a single visit the app has no previous cutoff to check. One independent
sample at or before the earlier cutoff stops the whole comparison. The page
removes the later map and retains the earlier selection. The command exits 1
before writing a field directory or survey. Preserve the original files.
Check visit assignments against the field notes and obtain a new independent
walk if necessary. Never change timestamps to make a comparison pass.

The private `repeat` record binds each visit's independent and disposition
files by SHA-256, with null for missing files. The blind worksheet is unchanged.
The dates and digests cannot establish that samples were actually collected
at the declared time or that two teams worked independently.

### Agree on a harvest trial before collecting evidence

Use the [two-zone synthetic protocol](../examples/harvest/trial/plan.csv)
and [offline command](farm-companion.md#compare-harvest-review-labour)
to rehearse this process. The example limits are invented for testing.

1. Choose two distinct method IDs with the grower. Record what each method
   includes and how to handle shared work, repeat visits, failed attempts
   and travel. Agree on the same zones and decision task. Keep separate
   private time sheets for each method. Include setup, inspection, data
   processing that occupies a person, review and rework. Sum time across
   workers. Keep independent trial-only validation work separate.
2. Use `harvest-v2` with the extra header and row before the zone list.
   Record maximum false-ready and missed-ready rates in basis points
   (0 to 10000), minimum comparable coverage (1 to 10000) and minimum
   person-seconds saved (0 to 1000000000). Archive the plan digest with
   the grower before sampling. Changing a limit changes the digest required
   by both sample files and the subsequent evidence chain.
3. Use [disposition-v2](../examples/harvest/trial/outcomes.csv) for the
   same assessment. Supply total whole-field person-seconds for baseline
   then assisted work in the agreed order, each from 1 to 1000000000.
   Withhold the file until both totals are known. Include only observed
   grower dispositions. Never fill a missing action with a prediction.
4. Inspect `validation.trial.gates`. Rate comparisons use integer counts
   without rounding. Savings equal baseline minus assisted time. Negative
   values mean extra labour. Equality meets a limit. Any missed limit gives
   `unmet`. Otherwise a missing denominator, missing time or incomplete
   disposition record gives `incomplete`. All gates must pass for `met`.
   The command returns 2 for an unmet or unfinished trial, including an
   initial assessment without independent evidence. Partial reviews or
   unchecked references still return 2 even if the agreed coverage allows
   gaps. Invalid input returns 1.

The report cannot verify prior agreement, timing, operator identity or
independence. Keep the original records for joint review. A small trial
can meet its stated limits by chance. Version 1 remains descriptive and
has no trial criteria.

## Compare scouting samples with ground checks

Run the synthetic example locally with either entry point.

```sh
./buddy farming:compare examples/farming-scouting.csv examples/farming-checks.csv
drone farming:compare examples/farming-scouting.csv examples/farming-checks.csv
```

Four of the six samples are comparable. One flagged sample was clear on the
ground and one unflagged sample had the condition. A fifth sample had no
usable aerial observation despite a positive ground check. The sixth was
never checked. Review both gaps with the grower.

For a trial, agree on one condition, sample unit and time window before
scouting. For example, use one fence segment per sample and define what
counts as damage. Include a representative selection of unflagged sites and
areas with missing coverage. Keep the geographic key, dated imagery,
measurements, acceptance criteria and grower decisions in private records.

1. Freeze a [survey](../examples/farming-scouting.csv) before reviewing
   ground results. Its first row contains `scouting-v1`, the declared source
   (`synthetic`, `benchmark` or `field`), one task (`pest`, `animal-presence`,
   `fence-damage`, `irrigation-need` or `harvest-ready`) and a unique visit ID.
   After `sample,prediction`, use one row per sample with `flagged`, `clear`
   or `unknown`. Reserve `clear` for observed samples. Use opaque visit and
   sample IDs of up to 64 lowercase letters, digits or hyphens starting
   with a letter.
2. Create the worksheet in a private directory with an unused filename.

   ```sh
   ./buddy farming:worksheet survey.csv checks.csv
   ```

   The compiled `drone farming:worksheet` accepts the same arguments. Save
   the JSON receipt with the survey. It records the sample count and SHA-256
   digests of both original files. The command refuses existing files and
   worksheets that would exceed 256 KiB. It sorts by sample ID, omits the
   predictions and starts every reference at `unchecked`. Use neutral IDs
   that reveal nothing about the prediction. A digest is a consistency check
   and can be guessed for small known surveys. Keep all files private.
3. Give an independent scout the worksheet, sample locations and definition
   of the condition. Withhold the survey until the checks are recorded.
   For verified RGB visits, [registered scouting](mapping.md#locate-checks-without-revealing-predictions)
   generates both files in the private `blind` directory. Copy that
   directory only. The location key contains sensitive coordinates.
   Preserve the first two rows of the [checks file](../examples/farming-checks.csv),
   including the original survey digest. Record every sample once in any order.
   Replace only the reference values. Use `present`,
   `absent` or `unchecked` for an inconclusive or missing check. Both files
   use plain ASCII with commas, no quotes or extra fields, up to 10,000
   samples and 256 KiB each. Keep the original survey bytes unchanged.
4. Run the comparison with the two private paths. Save the aggregate JSON
   alongside the inputs. It includes both file digests and counts for all
   nine prediction and reference combinations. `unchecked` and
   `unknownCoverage` can overlap. `comparable` counts only checked flagged
   and checked clear samples. `misses` and `falseAlarms` refer to those samples.

Exit 2 preserves a report when either flagged or clear samples lack checks.
Exit 1 indicates invalid inputs or an I/O failure. Exit 0 means both groups
had at least one check. The digest catches accidental file mismatches.
Source labels, independence and sample representativeness remain operator
declarations. These counts alone cannot establish field accuracy, verify
animal counts or map positions, or authorize treatment or harvest.

### Return pest and fence checks from a phone

Open **Field observations** then **Ground checks** on the Stacks frontend
before leaving coverage. After loading, keep the tab open. The form uses
local files while disconnected. A reload needs the frontend again.

1. Agree with the operator on the pest or type of fence damage to check.
   Copy only the `blind` folder from `farming:scout`, `farming:fence` or
   `farming:fence-photos`. The first command requires registered RGB maps.
   An unregistered pest history alone cannot supply the location file.
2. Select `locations.geojson` and `checks.csv` together. The phone accepts
   maps up to 8 MiB and the same CSV and sample limits as the CLI. Check
   the source label and task. Verify coordinates independently against
   the original map and landmarks. Matching survey digests and sample IDs
   do not authenticate geography or the observer.
3. Choose **Show sample map**, enter an exact sample ID from the offline GIS,
   or use **Next unchecked site**. The north-up overview shows the blind
   locations and your own progress. Gold outlines the selection. Green means
   answered and grey means unchecked, regardless of what you found. Dots along
   a fence mark span ends. Tap inside a span or near a cell. If samples overlap
   or a tap is ambiguous, use the ID. Verify the selected ID and coordinates
   before answering. The overview has no live positioning or navigation.
   Finish or discard a draft plant count before changing sites.
   Crop checks show a cell centre. Fence checks show the span endpoints.
   Inspect the full span using the GIS geometry. Record **Present** or
   **Absent** only after a conclusive inspection. Choose **Unchecked** to
   withdraw a finding. Recording leaves the same sample selected.
   For fences, the phone totals the declared lengths of answered and
   unchecked spans. A partial walk leaves the entire span unchecked.
   These totals track responses, not GPS distance or unique ground covered.
   The fence route limit is 256 spans of up to 1,000 m each.
4. Choose **Download checks** regularly. To resume, reopen the original map
   with your latest downloaded CSV. Closing or clearing loses unsaved edits.
   Return only the final CSV privately. Keep precise locations private.
5. Run `./buddy farming:compare survey.csv ground-checks.csv` with the
   original operator survey. For a measured fence walk, include the manifest
   option described below. The returned CSV retains all unvisited rows.
   A pest observation does not prove what caused canopy loss.

### Combine pest or fence walks from several phones

Agree on the target and divide the planned sites before leaving. Give
each team the same blind map and full blank roster. Assign each cell
or whole fence span to one team. Keep any agreed draw plan separately.
Use the same counting unit on every phone.

1. Retain the latest download from each team. Name copies
   `checks-a.csv`, `checks-b.csv` and so on. Team labels start with a
   lowercase letter and use up to 32 lowercase letters, digits or hyphens.
2. Open **Ground checks** and select `locations.geojson` with 2 to 32
   named copies together, up to 8 MiB of CSV files in total. Keep the
   original roster intact in every copy. A team with no observations
   cannot contribute a file. Account for unvisited assignments separately.
3. Compare each team's counts against the assignment list. Weed or
   damage observations alone keep a pest finding unchecked. Any recorded
   observation reserves the whole site for that team. If two files
   cover one site, even with identical answers, review the named site
   and source files with both teams. Keep repeat visits separate.
4. Choose **Download checks** for the combined `ground-checks.csv`.
   The combined view is read-only. The output retains counts, measured
   gaps and unchecked rows, without team names. Keep the originals for
   tracing observations. The operator uses the same survey comparison
   as for one phone, including the original draw plan when applicable.

The page checks file consistency. It cannot establish that every team
returned a file or that a whole fence span was inspected.

### Draw sites for a shorter blind walk

Before anyone sees predictions or findings, freeze the sample IDs and
record the visit, a walk number from 1 to 4294967295, and the number of
sites you have time to check. Choose the walk number independently of the
survey and keep the same plan throughout. The checks CSV contains all sites
and answers. It does not store these two numbers or authenticate the draw.

The operator can save a plan with Buddy or the compiled `drone` command.
In a new private directory, use the original survey and unused output names.
Keep the receipt separate from the scout's files. These sample numbers
select two sites for walk 42.

```sh
./buddy farming:worksheet survey.csv checks.csv --draw 42,2 > plan.json
```

Pass the two numbers, original blind map and blank CSV to the scout.
The CSV stays identical to the full worksheet. The receipt records the
survey and blank worksheet digests, walk number, size and a digest over
the survey digest, walk number and ordered selected IDs. Save the original
one-line output without reformatting it. Keep an independent dated copy
before sharing the worksheet. The receipt cannot prove when the operator
made the draw or prevent someone replacing it with a new valid plan.

Open **Draw sites for a shorter walk** in Ground checks. Enter the agreed
numbers. Check the selected site's rank before starting. **Next drawn site**
cycles through unchecked members from the current selection. Leave an
unsafe or inconclusive site unchecked. It stays in the draw. The ordinary
map, search and **Next unchecked site** still cover the entire roster.
Download the CSV and reenter both numbers when resuming with the same map.

After the scout returns, open **Compare ground checks**. Select the
original review files, returned CSV and private `plan.json` together.
Keep the exact filename. Include `report.json` for measured fences and
`registration.json` for crop sampling evidence as usual. The offline page
rebuilds the blank worksheet and ordered draw from the survey, checks
the receipt and locks the selection. A mismatch clears the review. Check
the displayed walk number and size against the independent dated copy.
This cannot prove which sites the scout visited.

Open **Review a shorter walk**. Without a plan file the page labels this a
manual review and asks for the two numbers. Inspect pending locations
and answers outside the draw. A group
with no answers stays unassessed. Unknown imagery is separate even if an
observer finds damage. The main totals and `farming:compare` still cover the
whole worksheet.

To reproduce the selected results from the returned file, run this in the
operator's private directory.

```sh
./buddy farming:compare survey.csv ground-checks.csv --draw-plan plan.json
```

The command rebuilds the original receipt and rejects any mismatch. Read
`draw.totals` for the selected sites and `draw.extra` for answers outside
the draw. A zero error count needs context. If no flagged sites were
checked, false alarms remain unassessed. Exit 2 indicates an unfinished
draw or missing checked flagged or clear sites. Exit 1 indicates invalid
input or a processing failure. Whole-roster results stay available.
Measured fence returns still require `--fence-manifest-sha256` and the
original inspection directory. The draw scores span findings only. The
stricter coverage, gap and follow-up checks still apply to the whole fence.

For a synthetic rehearsal, use the `farming:practice` pest files with walk
number 42 and two sites. Mark cell-63 present and cell-78 absent. Both
were clear, so the operator should see one miss and unassessed false alarms.
Keep this answer key away from blind participants.

Draw v1 sorts unique ASCII sample IDs and runs a partial Fisher-Yates
shuffle using Mulberry32 with rejection sampling. The same IDs and number
produce the same order across files and devices. Reusing a number on the
same roster repeats locations. The draw ignores coordinates, predictions,
the survey digest and previous answers. Small draws can miss an entire
group or area. Agree separately on geographic coverage and retain skipped
sites when discussing limitations with the grower.

### Check the location of measured rail gaps

A scout and camera can both flag a span and disagree on the location.
Before a blind walk, agree which top rail defects to measure, the minimum
size of interest, how to handle measurement error and which endpoint is
first. Inspect apparently intact spans too. Keep the operator results away
from the scout until the walk is complete.

On **Ground checks**, use the original blind files. After inspecting a full
span, choose **Present** to record damage. Under **Measure rail gaps** enter
both distances in whole millimetres from the first coordinate shown, then
choose **Record gap**. The end is a distance from the same origin, not a
width. Measure in increasing order. Merge touching gaps. Up to 64 separate
gaps fit per span. Remove the most recent gap to correct it. Resolve drafts
before changing sites or downloading. Leave partially inspected spans
unchecked. An optional gap cannot describe damage elsewhere on the rail.

**Download checks** writes `ground-checks.csv`. When a gap is recorded,
the format is `fence-gaps-v1` with the original survey digest. In the
`gapsMm` column, `40-65|2950-3050` means [40,65) and [2950,3050) mm.
An empty value means no distance recorded. Removing every gap restores
the original whole-span format. The preset observer exercise asks for
whole-span responses only. Keep measured trials separate.

For a measured walk, include the original `report.json` with the four
[operator review files](#locate-missed-findings-after-a-blind-walk).
Alternatively run the following from the repository. Use a new directory,
preserve the printed `manifestSha256` independently and supply it as the
last argument. The synthetic inspection and comparison both return 2.

```sh
./buddy farming:fence examples/fence/route.json examples/fence/prior.json examples/fence/today.json 1796631300000 inspection
./buddy farming:compare inspection/survey.csv examples/fence/ground-checks.csv --fence-manifest-sha256 116926154da14a40b18147a0a20a4e61d59005737810e231b40d69da12cb9ace
```

For a new inspection, use its own receipt, unmodified directory layout and
returned worksheet. A photo inspection uses its own survey and receipt.
The command checks the manifest, original map, survey and intervals. It
does not authenticate the person, their measurements or capture geometry.
Exit 1 indicates invalid evidence. Exit 2 retains the comparison when
either prediction group lacks a checked span, any spans are unchecked or
any imagery is unknown. It also applies when the optional grower review
below lists spans for follow-up. Exit 0 describes comparison coverage only.

Read `wholeSpans` separately from `measured` and `gaps`. The synthetic
worksheet marks span-01 present. Its 40 to 65 mm gap falls entirely in
stable imagery. The 2950 to 3050 mm gap overlaps 50 mm of stable imagery
and 50 mm of contrast loss. The 5000 to 5100 mm gap starts at the end of
the flagged interval. The 8000 mm entry on span-04 has no current image.
Across four gaps the measured lengths are 50 mm under loss, 175 mm under
stable contrast and 8000 mm unknown. These are scripted measurements.
Retain unknowns for follow-up. A contrast change does not prove a defect
and unmeasured stretches cannot establish specificity.

Select a span in Scout review and read **Measured breaks outside the
flags**. In the command output, `unflagged` lists the same portions by
sample, start and end in millimetres from the span origin, and image state.
For the 2950 to 3050 mm break, recheck 2950 to 3000 mm. The remaining
50 mm already overlaps a flag. A state of `stable` means the comparison
showed no change. All other listed states mean unknown. If a mask splits
a break, each portion keeps its own state. Do not count portions as separate
defects. Use `gaps` for that count.

The list includes small breaks below the grower's threshold. It excludes
unmeasured findings, so check the whole-span and follow-up results too.
Only share this comparison after collecting the independent walk.

Use **Did the flags cover the measured gaps?** in Scout review or
`gapReview` in the command output. Each recorded gap counts once, even
if several gaps share a single span marked **Found**. Compare the measured
length in millimetres with the survey's configured minimum loss run.
Equality goes into `atLeastMinimum`. The `shorter` group includes all
smaller gaps, including breaks that fit between samples. The camera
setting does not define which defects matter to a grower.

Before capture, agree with the grower which gap lengths to review.
Optionally include `reviewGapMm` in the route as a positive integer in
millimetres up to the shortest span length. Generate the campaign with
that route digest. Changing the value requires a new survey. Leave it
out if no size was agreed. It has no effect on camera sampling, loss
flags or the blind walk instructions. Measure smaller gaps too.

In Scout review, **Walked gaps** counts gaps at or above the agreed
size using the table below. Use **Review** to locate spans for another
walk. In the measured comparison, `gapReview.grower.followUp` lists
each affected span once if any qualifying gap is partly flagged, stable
or unknown, or a present finding lacks measurements. `belowMinimum`
counts smaller measured gaps and `unmeasuredPresent` counts spans.
For example, a 100 mm review size includes the 5000 to 5100 mm gap
even with a 1000 mm camera setting. This example is synthetic. An
empty follow-up list cannot certify a fence.

| Count | Imagery along the measured gap |
| --- | --- |
| `unknown` | Any portion lacks a usable comparison, including a loss run too short to qualify |
| `fullyFlagged` | Contrast loss covers the entire gap |
| `partlyFlagged` | Both stable contrast and loss, with no unknown portion |
| `stable` | Stable contrast throughout, a possible miss |

In the example above, two short gaps are stable throughout and one
is partly flagged. The only gap at least 1 m long remains unknown.
Choose **Show possible miss on map** to select span-01. The longest
fully stable gap starts at 5000 mm and ends at 5100 mm from the first
endpoint. `longestStable` gives these distances or null if none qualifies.
Ties keep the first gap in report order. Check the shorter gaps too.
These counts describe overlap using the reported endpoints without an
error allowance. They do not measure field sensitivity or safe passage.

For separate single-file pages, export to new files and open in Chrome.

```sh
bun scripts/export-farm-demo.ts Walk.html --ground
bun scripts/export-farm-demo.ts Review.html --scouting
```

Give the scout only Walk.html and the two blind files. Keep Review.html,
the receipt and the original evidence on the operator device.

### Locate missed findings after a blind walk

Keep **Scout review** at `/scouting` on the operator device, separate
from the blind walk. This source frontend page supports registered
`farming:scout`, `farming:fence` and `farming:fence-photos` exports. Load it on HTTPS or
localhost before disconnecting. Keep the tab open.

1. Keep `manifestSha256` from the original scout or fence command receipt.
   For a registered crop survey use the scout receipt, not the earlier
   map registration receipt.
2. In a separate private folder, copy the unchanged `manifest.json`,
   `survey.csv` and `blind/locations.geojson` from the operator export.
   Add the scout's final `ground-checks.csv`. Keep all four at the
   same level. Retain the originals and the complete export separately.
   For registered crop reviews add the original `registration.json` to see
   repeated pixels and [losses withheld for insufficient colour evidence](mapping.md#check-the-colour-behind-an-apparent-loss).
   For fence inspections, add the original operator `report.json` as
   a fifth file to review image coverage. Keep this report away from the
   blind scout. Whole-span response lengths come from the blind map
   and remain available without the image report.
3. Paste the digest, then select the files together. The page
   checks the manifest digest, byte counts and hashes of the original
   survey, locations and optional report. The returned worksheet must reference that
   survey and include the same sample IDs. These checks cannot prove
   who recorded the answers or visited the locations.
4. Inspect the first disagreements using the sample list or tap the
   approximate north-up map. A miss means the survey was clear and the
   ground finding present. A false alarm means the survey was flagged
   and the ground finding absent. Unchecked and unknown counts overlap
   when a location has neither a survey call nor a ground finding.
   For crops, read **Ground checks by image result**. Check the absent
   findings among flagged cells and the present findings among clear cells.
   Zero misses with no ground checks on clear cells tells you nothing about
   missed damage. A ground visit to an unknown cell still leaves its image
   result unknown. Leave the original blind answers intact.
   When the two sources disagree, compare the original visits and inspect
   the site on foot. Even [distinct pixels](mapping.md#test-a-shift-in-the-photo-grid)
   can produce an apparent loss in unchanged rows.
5. Read weeds and crop damage separately. For fences, each comparison
   covers one span. Read the distances from the first endpoint shown
   for the selected span. Inspect every contrast loss and revisit every
   unknown interval, even within a flagged span. A scout's finding for
   the whole span cannot fill a gap in image coverage. The synthetic
   photo example has 2 m of contrast loss, 21 m of stable contrast and
   9 m unknown. These distances describe the rail imagery only.
   With responses on the first two spans, 16 m remain unchecked. Of
   those, 9 m lack usable imagery and 7 m show stable contrast. Select
   **Show unchecked span with the most unknown imagery** to inspect
   span-04. The button compares the sum of unknown intervals within
   each unchecked span. Ties use the first span in report order.
   Keep follow-up findings separate from the original blind comparison.
   Check the original `intervals.geojson` for the mapped intervals. Use the
   source geometry for GIS work. Clear the review before sharing a device.

### Check for weeds and visible damage during a pest walk

Before the walk, agree on the pest, sample area, crop stage and what
counts as visible damage. Use the same definitions at every stop.
Inspect the agreed pest first. Record weeds and visible crop damage
separately, even if the pest was absent. Leave any uncertain observation
unchecked. Resetting one answer leaves the other two in place.
Progress and **Next unchecked site** follow the pest answer alone.
Keep the agreed pest, stage, inspection method and sampling plan in the private trial log.

Without plant counts, recording either extra observation changes the phone download to
[`pest-checks-v2`](../examples/farming-pest-checks.csv). It preserves the
survey digest and adds `weeds` and `damage` after `sample,reference`.
All three answers use the same labels. The extended CSV allows 512 KiB
and 10,000 samples. It works only with a pest survey. Use a matching
current CLI when returning these files. Original two-column checks
and fence walks continue to use `checks-v1`.

```sh
./buddy farming:compare examples/farming-scouting.csv examples/farming-pest-checks.csv
```

The example has one missed pest where weeds were present and one
false alarm where weeds were absent and damage was visible.
In the separate `farming:practice` operator review kit, load the four files from
`pests` with the pests digest in `receipts.txt`. Choose **Weeds present** to locate the miss and
**Damage present** to return to the false alarm. Repeat a group to cycle
through its samples in list order. The last sample wraps to the first.
**Pest unchecked** follows the ground answer. **Survey unknown** follows
the imagery, even when someone has inspected that cell. Groups overlap.
Two-column sheets omit the weed and damage shortcuts. The blind walk
never shows these comparisons.

`byWeeds` and `byDamage` each split the entire roster into `present`,
`absent` and `unchecked` groups. Each group reports the pest comparison,
including unknown coverage. Adding totals across the two splits would
count sites twice. Compare misses with the number of checked clear sites
and false alarms with checked flagged sites in each group. A group with
no checks provides no evidence about errors. Differences between groups
cannot establish the cause of a missed pest or damaged crop.


### Count one pest across whole plants

Choose a single pest and a consistent whole-plant inspection method
before opening `/ground`. Select **Whole plants**. At each sampled location, mark **Present** or
**Absent**. Enter the number of plants checked (1 to 99999) and the total
pests found (0 to 999999) and tap **Record count**. Use whole numbers
without leading zeros. A zero requires an absent finding. When a count
is uncertain or the method uses traps or individual leaves, leave both
boxes empty. Presence alone is still useful.

Download after each stop. To change the finding, first remove its count.
Reopen the downloaded worksheet with the original map to continue.
The [count worksheet](../examples/farming-pest-counts.csv) uses
`pest-counts-v3` and adds `plants,pests` to the weed and damage columns.
The operator can inspect these numbers at each point on `/scouting`.

```sh
./buddy farming:compare examples/farming-scouting.csv examples/farming-pest-counts.csv
```

The example has 12 pests on two plants and zero on eight at clear sites.
The pooled rate is 12 divided by 10, or 1.2 pests per inspected plant.
Flagged sites have no recorded counts, so their rate is null. The four
plants under unknown coverage stay separate. Three sites have no count,
including two with a presence or absence finding. The CLI reports group
totals without locations. These sample rates cannot establish a field
population, identify insects from the air or set a treatment threshold.

### Count one pest on cereal tillers

If the agreed sampling unit is an individual cereal shoot, select **Cereal
tillers** before typing the first count. Enter the number of tillers inspected
and the total pests on those tillers. Record an inspected zero as **Absent**
with a positive number of tillers and zero pests. Leave an unvisited stop
**Unchecked**. After the first count, the worksheet keeps its unit across
downloads, withdrawals and reopening. Start from the original blank worksheet
to change methods. Keep separate returns for different pests or sampling units.

The [synthetic tiller example](../examples/farming-pest-tillers.csv) uses
`pest-tillers-v4` with final columns `tillers,pests`. Run the comparison
from the checkout or use `./drone` in the Pi package.

```sh
./buddy farming:compare examples/farming-scouting.csv examples/farming-pest-tillers.csv
```

The two clear sites each contribute five tillers. Together they have three pests. The flagged
sites have no counts, so their rate is null. The five tillers under unknown
coverage stay separate. In Scout review, open **Pest counts by image
result** to see how many sites contributed to each group. A rate is
the total pests divided by all inspected plants or tillers in that
group, displayed to four significant digits.

For a separate operator rehearsal, use the registered synthetic pest
survey from the ground practice kit. Select cereal tillers. Enter three
pests on two tillers at cell-0, absence without counts at cell-1 and one
pest on four tillers at cell-26. Download the worksheet. Then record zero
on eight inspected tillers at cell-1 and download a second copy. Compare
each return separately against the original survey in Scout review.
The clear group changes from 3 / 2, or 1.5, to 3 / 10, or 0.3 per tiller.
The single observed miss at cell-0 stays the same. The other 84 clear
sites remain unchecked.

Check the line **Zero pests at 1 site · 8 of 10 tillers** on the second return.
Eight is the number of tillers inspected at sites reporting zero pests.
The counts do not say how many individual tillers were infested at
the other sites. Choose **Recorded zero pests** to cycle through all
zero-count sites on the map across image groups. Compare their locations
with the sites reporting pests. The **Without counts** line in each group
separates present and absent findings without quantities from unchecked
sites. Never convert an absence without an inspection count into a zero.

Use **Finding without count** to locate sites with a presence or absence
record but no quantities. **Pest unchecked** locates sites without a
finding. Both contribute to the number of sites without counts. A
presence record still contributes to the comparison when its image
result is known. A count on unknown imagery describes the ground
observation only. Leave missing counts blank. These rates cannot
establish a field average or a treatment decision.

#### Why record the zeroes?

The [epiphy wheat survey](https://rdrr.io/cran/epiphy/man/aphids.html)
records grain aphids near Wimborne, England, on 28 June 1996. The data come
from [Perry et al.](https://doi.org/10.1046/j.1461-0248.1999.22057.x).
To reproduce the comparison, use the 63 rows of
[aphids.rda](https://github.com/cran/epiphy/blob/master/data/aphids.rda)
from epiphy 0.5.0, SHA-256
`9d70cd4c0e1c54b0a0a5f3e3132a9071687619a47608fa09d38d9e73bb81469f`.
Use one benchmark pest sample per row, five tillers and the recorded
`i` as pests. Mark positive counts present and zeroes absent. Leave
weeds and damage unchecked and all aerial predictions unknown.

Buddy and the standalone CLI counted 554 aphids on 315 tillers, or
1.759 per tiller. Withholding the 18 inspected zeroes as unchecked
leaves 554 on 225 tillers, or 2.462 per tiller, a 40% increase.
Both runs exit 2 because there are no aerial predictions to compare.
This exercise measures the effect of omitted records. It gives no
evidence of aerial detection accuracy or need for treatment.

## Verify a retained synthetic collection

Keep the attempt SHA-256 from the original collector's JSON delivery. Supply it
with the completed collection directory to verify the retained evidence:

```sh
./buddy farming:verify /operator/attempts/completed-collection "$attempt_sha256"
drone farming:verify /operator/attempts/completed-collection "$attempt_sha256"
```

The verifier uses the original request, retained raw recording and existing
compact mission replay to recompute the version 1 layer and dataset. It checks
the exact attempt and dataset markers, camera images, red/NIR raw bands,
calibration, and all derived files. It requires the original directory layout
and refuses extra entries, symbolic links to files or directories and
inconsistent data. Keep the input in an operator-controlled directory during
verification. The command opens no application storage and writes no files.

The result is a bounded `farming-synthetic-collection-verification` JSON record
with the verified attempt identity, full recomputed layer and checked dataset
file count. Exit 0 reports an intact completed synthetic survey. Exit 2 reports
intact incomplete, blocked or aborted evidence with its actual missingness.
Exit 1 refuses unusable evidence and emits a fixed diagnostic. Pass `--summary`
for a `farming-synthetic-collection-verification-summary` response carrying the
same identities, outcome, and coverage totals. Both forms check every file.

The digest identifies the supplied bytes. Producer identity and farm ownership
still need their own evidence. The output retains the original synthetic and
physical-qualification flags. Use the same qualified format and encoder
release when transferring a collection for byte-for-byte verification.

For a completed bench trial, use the
[Linux and Mac transfer procedure](farm-companion.md#transfer-a-synthetic-trial-between-linux-and-macos)
to review the same collection and maps on another device. Keep the receipt
with the original collector and verify each transfer against that run.
