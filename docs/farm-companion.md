# Offline farm companion bench

This personal bench package contains the standalone Drone CLI, its embedded Bun runtime,
the project licence, build metadata and synthetic farm examples. It targets a 64-bit
Linux ARM64 system with glibc. It requires no Git, Bun install, root privileges, browser,
network, flight controller, camera or service startup for the synthetic checks. It includes
the optional IMX500 still worker, ten participant tools, a private observer page and a separate presentation. Board firmware is separate.

## Contents

- [Install under your account](#install-under-your-account)
- [Check the offline examples](#check-the-offline-examples)
- [Replay a camera survey after installation](#replay-a-camera-survey-after-installation)
- [Present the offline tour](#present-the-offline-tour)
- [Prepare a separate participant device](#prepare-a-separate-participant-device)
- [Open the farm workspace](#open-the-farm-workspace)
- [Check one Pi AI Camera still on the bench](#check-one-pi-ai-camera-still-on-the-bench)
- [Budget a survey offline](#budget-a-survey-offline)
- [Compare pack inventory](#compare-pack-inventory)
- [Check how far repeat landmarks support a scouting map](#check-how-far-repeat-landmarks-support-a-scouting-map)
- [Rehearse an uncertain loss on the installed companion](#rehearse-an-uncertain-loss-on-the-installed-companion)
- [Compare sequential storage](#compare-sequential-storage)
- [Compare a camera run with the survey](#compare-a-camera-run-with-the-survey)
- [Check the plan against recorded passes](#check-the-plan-against-recorded-passes)
- [Inspect the trial](#inspect-the-trial)
- [Take the grower workspace offline](#take-the-grower-workspace-offline)
- [Review a grower walkthrough](#review-a-grower-walkthrough)
- [Qualify the installer with 16 KiB pages](#qualify-the-installer-with-16-kib-pages)
- [Check a paired index map](#check-a-paired-index-map)
- [Issue a blind herd count](#issue-a-blind-herd-count)
- [Compare repeat harvest visits](#compare-repeat-harvest-visits)
- [Compare harvest review labour](#compare-harvest-review-labour)
- [Check concurrent capture and telemetry](#check-concurrent-capture-and-telemetry)
- [Measure companion memory](#measure-companion-memory)
- [Record Raspberry Pi 5 health during the farm bench](#record-raspberry-pi-5-health-during-the-farm-bench)
- [Collect a root-zone profile](#collect-a-root-zone-profile)
- [Rehearse a blind soil comparison](#rehearse-a-blind-soil-comparison)
- [Transfer a synthetic trial between Linux and macOS](#transfer-a-synthetic-trial-between-linux-and-macos)

## Install under your account

Use a trusted private account on disconnected 64-bit Linux ARM64 with
glibc, a POSIX shell, GNU coreutils, tar, gzip and cmp. Copy the matching
`.sh` installer and `.tar.gz` archive into one private folder. Keep their
original names. Obtain the installer SHA-256 from the builder through
a trusted separate channel. Comparing against a checksum received alongside
the installer cannot authenticate the publisher. This unsigned transfer
is for testing outside the flight runtime update and trust system.

In that folder set the exact installer filename and independently supplied
digest. The second command runs only if the installer checksum matches.

```sh
installer='REPLACE_WITH_INSTALLER_NAME.sh'
expected='REPLACE_WITH_INSTALLER_SHA256'
printf '%s  %s\n' "$expected" "$installer" | sha256sum --strict -c - &&
  /bin/sh "./$installer"
```

The installer uses a new private directory under your home directory each
time. It verifies a private copy of the archive against the embedded digest
before extraction, checks all packaged files, runs the synthetic bench and
compares its output with the saved receipt. Only use the result after a zero
exit and the final installation path. An interrupted or failed attempt can
leave a partial directory. No boot settings, system packages or PATH settings
are changed on your account.

Change into the printed installation directory for later commands. The
`trial` folder and `result.json` sit one level above it. In the examples
below set `install_dir=$(dirname "$PWD")` while inside that directory.

Open `docs/farm-companion.md` inside the installation for offline use.
The [Pi setup](raspberry-pi.md), [trial protocol](open-farming.md#run-an-observed-walkthrough)
and [crop and herd examples](agriculture.md) travel with the package. Links
to source files outside the package use the build revision and need internet access.

## Check the offline examples

Use the staff installation with the aircraft disconnected. These examples
need no hardware, network, account or checkout. Keep the
[partner sheet](partner-walkthrough.md) and the
[supplier questions](x500-supplier-request.md) on this device.

Run each line separately in the installation directory. Nine examples
intentionally return status 2. Check the reported concern before continuing.

```sh
./drone telemetry:inspect-px4 tests/fixtures/px4-source-export.txt
./drone telemetry:inspect-px4 tests/fixtures/px4-source-export.txt --pm02
./drone payloads:inspect-mass tests/fixtures/installed-mass.csv
./drone telemetry:inspect-current tests/fixtures/px4-current.csv 200000
./drone telemetry:inspect-imu tests/fixtures/px4-imu.csv
./drone telemetry:inspect-compass tests/fixtures/px4-compass.csv 12040
./drone telemetry:inspect-compass tests/fixtures/px4-compass.csv 12093
./drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500
./drone telemetry:inspect-position tests/fixtures/px4-position.csv 2499
./drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500 --gps tests/fixtures/px4-gps.csv --gps-limit-us 105000
./drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500 --gps tests/fixtures/px4-gps.csv --gps-limit-us 104999
./drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500 --gps tests/fixtures/px4-gps.csv --gps-limit-us 105000 --gps-publication-limit-us 107500
./drone telemetry:inspect-position tests/fixtures/px4-position.csv 2500 --gps tests/fixtures/px4-gps.csv --gps-limit-us 105000 --gps-publication-limit-us 107499
./drone farming:herd-split examples/herd/split.csv
sha256sum examples/herd/split-protocol.txt examples/herd/split.csv
```

Compare the two hashes with `protocolSha256` and `inventorySha256`, in
that order. Stop if either differs. For this synthetic exercise only,
the following commands pin the shipped inventory and prediction bytes.
Confirm the first command returns the prediction digest used in the second
before opening the labels. For real data, retain the agreed protocol and
inventory separately and freeze the predictions before scoring.

```sh
inventory=e67ba068a056b5ce64d297ef09e645d1b1881937b76640013ada9a70116c8770
predictions=ff4d750324329361e658863685d1f6582cfed78cd1d75bc1f3560d67b62e68db
./drone farming:herd-split examples/herd/split.csv --inventory-sha256 "$inventory" --predictions examples/herd/predictions.csv
./drone farming:herd-split examples/herd/split.csv --inventory-sha256 "$inventory" --predictions examples/herd/predictions.csv --predictions-sha256 "$predictions" --labels examples/herd/labels.csv
./drone farming:herd-boxes examples/herd/labels.csv examples/herd/predictions.csv
./drone farming:costs examples/farming-x500-costs.csv
./drone farming:costs examples/farming-x500-costs.csv --airframes examples/farming-airframes.csv
./drone mapping:simulate --sorties --seconds 120 --config examples/survey-strip.json --packs examples/survey-strip-packs.json
./drone mapping:simulate --sorties --seconds 120 --config examples/survey-strip-east.json --packs examples/survey-strip-packs.json
```

- Compare the last two simulations. Both finish three flights and show
  2,560 grid centres with multiple views. A thin strip lies between grid
  columns. With 154 photos the first sweep misses 67 of 256 edge samples
  and sees two only once. With 160 photos the 90 degree sweep sees all
  256 at least twice. The first command exits 2 with no selected cost.
  The second models $692.17 for ten visits to this 36.105 m² plot,
  including three packs, crew time and travel. See the
  [simulation pricing checks](mapping.md#price-a-simulated-visit).
  A full repeat adds $52.72 on the same schedule. The
  [24-direction comparison](mapping.md#compare-simulated-visits-before-choosing-a-sweep)
  tests alternative sweeps using the same files.
  To inspect the difference, repeat each command
  with `--output` followed by a different new directory outside the
  installation. Open each `map.svg` offline. Orange dots mark missing
  views and yellow dots mark single views. These simulated samples
  cannot establish real field coverage or accuracy.
- The [airframe comparison](hardware.md#compare-installed-aircraft-and-repeated-labour)
  adds assembly, mounting and extra crew time to both airframes. The S500
  costs $7.01 more over four seasons in this forecast. It checks no
  listing, delivered cost or hardware.
- The [installed mass](hardware.md#cross-check-the-installed-mass) example
  exits 2. The increase exceeds the module by 7,500 to 11,500 mg. The
  inputs are fictional and do not establish payload capacity.
- The saved parameter example exits 2 for the pilot source and USB
  startup policy. Adding `--pm02` also exits 2 and reports eight missing
  battery parameters. Missing values cannot verify power or usable energy.
  The synthetic IMU example has three matching rows.
  Neither verifies a physical controller.
- All three synthetic compass IDs match 12040. Repeating with 12093
  exits 2 for a different M10 profile. Neither establishes heading quality.
  See the [compass review](hardware.md#check-the-external-m10-compass).
- The synthetic current check exits 2. Rows 2 and 3 exceed 30 A, row 3
  reaches 65.48 A and row 4 has no usable current. The readings are
  fictional and cannot establish loaded endurance.
  The power estimate covers 0.4 seconds and omits 0.2 seconds.
  Its 635.36 W mean describes only the covered intervals.
  See [sampled energy](hardware.md#read-the-sampled-energy-estimate).
- The synthetic position example peaks at 2,500 microseconds. Lowering
  the limit by one flags the second row and exits 2. Both reports keep
  physical position health false.
- With the GPS example, the largest difference is 105,000 microseconds
  between GPS row 1 and local update 2. Lowering the GPS limit by one
  exits 2. At local publication the difference reaches 107,500 microseconds.
  A publication limit of 107,499 alone triggers review even when the other
  limits pass. Physical fix age remains unverified. For your own
  logs, see [GPS timing](raspberry-pi.md#was-there-a-distinct-gps-sample-time-at-each-local-update).
- The cattle comparison matches two boxes and counts one suggestion
  on an image with no labels. This is a synthetic scoring exercise.
- The four-farm quote example gives $822.59 per season for split-aluminum.
  It assumes accepted maps and forecast labour. See
  [the field time comparison](open-farming.md#compare-time-between-launch-sites)
  before interpreting that price.

## Replay a camera survey after installation

From the installation directory, use a new output folder for each run.

```sh
./drone mapping:simulate --sorties --seconds 120 --field examples/field-simulation.geojson --config examples/field-diagonal.json --output "$install_dir/diagonal"
```

Check for one completed flight, 54 photos, `landed` and `boardNeutral`
set to true. Open `diagonal/map.svg` from the parent directory to inspect
the source photos. Using `examples/field-vga.json` and a new output
directory gives a shorter three-lane comparison with 36 photos.

During packaging, the builder also tests the diagonal route with a copy
of the settings that reduces `power.availableWh` to 11.66. Two separate
flights must land with 20 and 34 captures. The `surveyReplay` receipt
records the campaign manifest digest and capture counts for each case.
Buddy, the standalone binary and the extracted installation must agree
on the same builder. The check verifies the image, quality, map and
geolocation files and the combined coverage of 4,096 interior and 128
boundary samples. All three cases use the synthetic camera.

## Present the offline tour

Open the exported HTML file directly in Chrome. From a checkout, create a new file
with `bun scripts/export-farm-demo.ts farm-tour.html`. For the installed farm
package use `./drone farming:workspace --demo` and open the printed local URL.
Close the presentation before a blind grower trial. The participant and observer
servers exclude this page. Never use the presentation as a trial response.
For a business partner session, keep a private copy of the
[observation sheet](partner-walkthrough.md) with the facilitator.

Record unaided answers first. Then open **Partner debrief** below the
scene to pause playback. Choose an answer or **Unsure** and confirm it
for each scene. **Back to tour** keeps progress in the same tab.
After eight questions, compare the answers with the examples and discuss
any differences. A matching answer can be a guess.

If any answers are marked **Discuss** or **Unsure**, choose **Replay topics
to revisit**. Each scene plays on its own with the first answer and
explanation visible. Use **Pause**, **Previous topic** or **Next topic**
to set the pace. **Back to answers** returns to the original responses
and restores the paused tour. Choosing another scene or restarting the
tour leaves the replay sequence. Replays do not change saved answers.

With permission,
save the JSON locally outside the checkout. It contains the questions,
choices made and explanations. It omits prices, names and field data.
Clear answers before handing the device to anyone else. Reloading also
clears the tab. Saved files remain on the device.

### Choose topics for a second partner discussion

With permission, put one original download per walkthrough in a dedicated
private folder outside the checkout. Rename files to avoid overwriting
earlier downloads. Keep the contents unchanged. From the checkout run

```sh
./buddy farming:partner-summary "$HOME/Private/partner-discussions"
```

Read `replay` for the order to revisit scenes. Topics with the most
unmatched or unsure answers come first, with ties in tour order.
Look at `discuss` and `unsure` separately. If partners picked an insect
diagnosis, replay **Pests** and ask what they would inspect on foot.
If they were unsure about **Dry run**, ask what actually flowed.
Use the private observation sheets for what they understood unaided.

Each of the 1 to 256 files counts once. For example, `repeatedGroups: [3, 2]`
means three files give the same eight answers and a different pattern
appears twice. Check for accidental copies before interpreting counts.
There are no participant IDs, so identical answers cannot establish
duplicate participants. The command checks every export against the current
questions and explanations. Edited files, unrelated data or nested folders
stop the whole review. A valid export cannot prove who answered or whether
the discussion took place. Keep these counts separate from grower trials.

### Play individual scenes or a complete tour

Choose **Play tour** for eight 12-second scenes. **Pause** holds the current
frame. Select a topic for a still view, then **Play scene** to run only that
example. **Loop** repeats the selected mode. **Speed** cycles through 1×, 2×
and 4×. **Restart tour** returns to mapping and plays every scene. The moving
line indicates playback time only. Examples come from separate synthetic
fixtures and do not represent a single field or measured performance.

1. Start at **Mapping**. Point out the five planned passes. No aircraft collected these photos.
   Select **Explore simulated photo coverage** to switch to the separate
   [6 × 2 m rehearsal](mapping.md#rehearse-a-direction-in-the-simulator).
   Ask which corner needs another pass. The southwest corner contains
   146 unseen cells in red and 42 single views in yellow. **Add second flight**
   or **Replay scene** shows the combined map. The simulator captured 147
   of 148 expected photos, yet every sampled cell has multiple views.
   Green means overlapping views. It says nothing about crop health or
   positional accuracy. Both north-up images come from the same simulation.
   Select **Check field edges** for a different simulated field. Each row
   follows a side of the boundary, with the same 32 samples even on the
   3 cm tip. Ask which parts need a closer look. **Try 90° sweep** or
   **Replay scene** compares the two three-flight surveys from the
   [offline examples](#check-the-offline-examples). Even the second
   sweep cannot verify the ground between samples.
   **Back to lane plan** restores the five-pass example.
   Select **Replay separate PX4 flights** to pause the tour for a PX4 example.
   Pick a flight, press **Replay** or drag the slider. Each recording plays in 25 seconds.
   Compare the minimum charge against the 30% reserve. Flight 2 reached 79% during
   flight and reported 83% after landing. Point out the orange gap on lane 5 of
   flight 1. Neither track proves camera coverage. **Back to farm tour** preserves
   the scene and clock. Press **Resume** to continue a paused tour.
   Choose **Check real survey errors** for a separate [photo benchmark](mapping.md#check-one-photo-alignment-with-reserved-targets).
   Ask whether a 7.35 cm horizontal root mean square error means both targets
   are within 10 cm. Reveal the individual errors, then switch to **Run 2**.
   Both reconstructions miss target 3 horizontally and target 4 vertically.
   These are repeated measurements on one forest road dataset. The offline
   tour includes only the offsets, with no photos or surveyed positions.
2. Compare the **Irrigation** deficit intervals with the trigger. Ask why site 3 needs another check.
   Choose **Explore soil layers** for a separate [Colorado maize example](agriculture.md#replay-wet-and-dry-layers-from-colorado).
   Compare wet upper layers with the deficit at depth. **Play scene** removes
   the 900 mm reading halfway through. Choose **Restore reading** to pause
   with the complete profile. **Back to four sites** resets the comparison.
   The layer values come from soil measurements. This example cannot set
   an irrigation amount.
3. In **Harvest**, ask which plots to revisit. Choose **Reveal independent samples**
   or play six seconds. Plot 01 looked ready but both checks are above the trial
   range. Plot 02 was on hold but both checks are inside. Only these two plots
   can be scored. Plot 03 had conflicting original samples and 04 still has none.
   Choose **Back to first review** to compare. This fictional exercise demonstrates
   why the grower needs independent checks before making a decision.
4. Select **Pests** and press **Play scene**. The first follow-up compares soybean
   cover with a common baseline. At six seconds the map switches to a second survey
   three days later. Use **First follow-up** and **3 days later** to pause on either
   map. Each yellow cell covers one square metre. Ask which patch to inspect first.
   A grows from 3 to 8 m² and crosses the 6 m² scouting threshold. B grows from 1
   to 2 m². The letters mark sample cells within each patch and can move between
   visits. Ask what else could explain lost cover before considering treatment.
   Choose **Try a two-stop walk** to switch to the registered soybean
   photos. **Play scene** advances every three seconds at normal speed.
   Choose **Stop 2** to pause before showing the predictions. Ask what
   both checks tell you about the rest of the field. Choose **Reveal**.
   The first stop found pests despite a clear prediction. Neither stop
   checked a flag. The draw is complete, but 94 sites remain unchecked.
   Use **Draw** to hide the predictions again or **Back to two patches**
   to return. This replays the [short-walk exercise](open-farming.md#draw-sites-for-a-shorter-blind-walk).
   The example is scripted. Keep it separate from an independent trial.
   Choose **Try spreading loss** for a separate synthetic field. Press
   **Play scene** to move from day 4 to day 5, or select a day to pause.
   Ask whether the missing alert means the crop recovered. The affected
   area grew from 29 to 30 m². The [relative threshold](agriculture.md#find-canopy-changes-for-pest-scouting)
   now leaves all 30 cells grey for inspection. **Replay scene** repeats
   this example. **Back to two patches** restores the original maps.
   After recording the answer, choose **Compare green cover with real maize labels**.
   This pauses the soybean example for a separate [WeedsGalore comparison](agriculture.md#compare-green-cover-with-maize-and-weeds).
   Ask how many of the 73 green blocks were mostly maize, then select **Reveal field labels**.
   Eight were mostly maize and 41 were mostly weeds. The remaining 24 had neither
   majority. The 32 with no maize labels are already included in those counts.
   Choose June 15 and reveal again. Just two images supplied 54 green blocks.
   The page uses offline counts, without photos or farm coordinates. **Back to farm tour**
   restores the paused visit.
5. On **Livestock**, distinguish a heat source from an animal and unseen ground from empty ground.
6. On **Fences**, compare a changed span with a section the camera missed.
   Predict where to walk before selecting **Reveal measured gaps**. Play
   the four simulated observations or choose a gap to pause there. Each
   pair of bars uses a separate scale. Compare the blue measurement with
   the camera result below it. **Back to route** restores the full view.
7. In **Dry run**, find the exclusion. Choose **Compare three simulated shutoffs**.
   Press **Replay**, pause or drag the slider. The stop requests occurred at
   different times. The chart aligns them at zero and holds the last reading
   for each run. The cards below always describe the entire run.
   Ask which run was still flowing at the last reading and how much water
   reached the exclusion. Compare the north-up maps. A blue mark in a
   yellow cell can mean only the unprotected portion got wet. Red crosses
   identify water inside the exclusion in four cells of the failed run.
   Each cell spans 0.5 m. Marks indicate presence over the whole recording,
   without specifying position within the cell or dose. The dry run used no grant and released nothing.
   The metered simulation released 33.088 mL including 0.014 mL after the
   stop request. The failed shutoff released 43.670 mL after the request
   and deposited 3.848 mL inside the exclusion over the full run. Landing
   alone cannot confirm closure. All numbers describe simulations.
   Return to the paused scene with **Back to farm tour**.
8. In **Costs**, choose 10 to 70 hectares in steps of 10. Selecting a workload
   or focusing a price field pauses playback. **Restart tour** restores 10 ha
   and the example prices. Each step adds identical 10 ha jobs from
   `examples/farming-costs.csv`, including travel, labour and one retry per
   single-drone job. Fixed costs and equipment purchases occur once in the ledger.

The chart compares cost per accepted hectare with equipment spread over four
seasons. The text also compares cash spent in the first season. At 20 ha the
single aircraft costs $24.35/ha against $30.80/ha for service, yet needs $696
more cash that first season. At 50 ha that gap falls to $15 and at 60 ha the
aircraft saves $212 in year one. The purchase ceilings compare one aircraft
with service. They assume identical seasons and no financing. These synthetic
figures do not establish real capacity, local prices or grower savings.

To try a quote, enter the price of one fully equipped aircraft, the gear
shared across the fleet and a contractor fee per 10 ha. Include tax and
delivery. The same shared amount applies once to either fleet. The service
adds $8 of staff time per job. Prices are USD with up to two decimal places.
The comparison uses the same ledger calculation as `farming:costs`. Changes
stay in the page. **Reset prices** keeps the selected workload.

Try **60 ha** with **944.86** per aircraft, **192.50** shared and **300**
for service. This uses the upper [S500 parts estimate](hardware.md#farm-trial-equipment-prices)
with the existing Pi. One aircraft saves $174.64 in first-season cash under these assumptions.
Switch to the X500 6X by changing the first field to **1123.89**. The same six
visits now cost $4.39 more than service. Select **70 ha** to see the first
cash saving. The text below the chart identifies the first workload with
strict savings among the seven choices. Equal totals do not count as savings.

For a second discussion, select **Costs**, then **Four farms**. This loads
the [four-farm forecast](open-farming.md#can-four-farms-share-one-mapping-aircraft)
with fixed prices. The bars now show annualized totals for all four farms.
Select **Replay scene** for three four-second steps or choose a step by hand.

1. **Map accepted** includes one repeat. The original bid bars assume
   two-hour visits. Ask why their apparent $34.90 saving disappears once
   the list-price X500 includes extra packs and mapping time.
2. **Map rejected** leaves 10 ha outstanding. Ask why the X500 bar disappears
   even though the crew has already incurred costs.
3. **Extra visit** recovers those 10 ha. At 50 mm detail, compare the $42
   one-hour correction with the $224.80 full return. Switch between
   **One-hour correction** and **Full remap** to reprice every return.

Pause and choose **Save forecast CSV with adjusted X500 costs**. Compare
the repeat attempt durations against the [worked example](open-farming.md#separate-a-short-correction-from-a-complete-remap).
Only the list-price X500 in the CSV reflects the adjusted workload. The bars
keep the original bids so the partner can explain the difference.

Before interpreting the prices, read **Can one visit cover 10 ha?** with
the partner. The [planning check](open-farming.md#check-the-mapping-workload)
uses a separate synthetic camera profile. It blocks all 24 tested directions
for a 10 ha rectangle. Changing a quote cannot change that constraint.
Open **What if we move the launch point?** to see a separate
[16-site example](open-farming.md#can-moving-the-launch-point-cover-10-ha).
The 487 minutes include flying and battery changes, rounded up to a
whole minute. Ask where the crew would launch and whether the detail
would support the intended farm decision.

To price the [shared survey markers](mapping.md#compare-shared-survey-markers),
open **What does marking the photos cost?** and choose **Load seven-site
example**. This replaces the layout inputs. To enter them manually,
try three minutes per move, 545 field minutes, 32 packs and 720 seconds
per pack. Allow seven centres. Set travel, setup and processing to 40,
15 and 45 minutes. Keep marker work out of those three entries.
Set seconds per ground position to zero only to exclude that work.
The marker comparison adds placement to the field time automatically.
Leave the full window in place. Try 60 seconds per position. The field-only
case exceeds the window by 495 minutes. With outside access the extended
case exceeds it by 475 minutes. Paid crew time includes off-site review.
For current hardware prices use the [listing comparison](hardware.md#include-ground-markers-in-the-seven-site-estimate).

Choose **Load twelve-site example** to compare [narrower strips](mapping.md#compare-twelve-narrower-survey-strips).
This resets the timing inputs and turns outside access off. The marker
heading shows the selected layout. With three-minute moves, the base
forecast drops from $2,035.10 to $1,873.10 per season. With five seconds
per image observation and no placement time, the field-only total drops
from $2,999.10 to $2,669.10. Access to twelve centres is a separate
assumption. The join slider always illustrates seven centres.

The marker CSV covers the selected case and the same service bid.
It counts every photo observation and each distinct position once per
visit, rounds their combined seconds up to a minute and charges all five
attempts, including the rejected map. The extended case requires separate
access beyond the field. Removing access removes that case from the next
download. Other layouts lack comparable marking counts. Keep their base
forecasts separate.

Only the list-price X500 changes. The other bids assume complete coverage.
**Try prices** returns to the previous editable comparison. **Restart tour**
restores the original 10 ha scene and default prices.

Run `bun scripts/seed-farm-demo.ts --check` to rebuild the entire presentation
in memory and compare it byte for byte with the saved file. This leaves the
file untouched. The unit tests check the simulated map frames, perimeter
sweeps and remaining workflows separately to locate drift.

For a fixture update, regenerate with `bun scripts/seed-farm-demo.ts`, review the
numbers and captions together, then run `bun test tests/unit/agriculture-demo.test.ts`.
The presentation does not read participant responses, connect to hardware or store answers.

## Prepare a separate participant device

For an observed session, give the participant the dedicated `farm-participant`
executable. Keep the full `drone` application and the partner presentation on
staff devices. Build both applications from the same clean revision on a
trusted machine for each target OS and architecture.

```sh
bun run runtime:cli --farm-ui
bun run runtime:cli --farm-participant
bun scripts/qualify-farm-workspace.ts --participant
git rev-parse HEAD
```

The last test uses Chrome, the separate participant executable, and a staff
observer server. Record the full revision on the observer device. Copy only
`storage/runtime-build/cli/farm-participant` and `LICENSE.md` to the participant
computer. Share the blind ground folder only for the ground session. Hold
back the completed review kit until that session ends.

```sh
./farm-participant farming:workspace
```

Open the printed address on that computer. The program serves the home page,
ten task pages and their assets on loopback. It has no observer or demo
templates, trial reviewer or practice generator. It refuses extra arguments.
It does not establish prior knowledge, participant identity or independence.
Keep the devices separate, obtain consent and follow the
[observer protocol](open-farming.md#run-an-observed-walkthrough).

## Open the farm workspace

From the installed directory on a trusted computer, run the command below.
No source checkout, browser extension or internet service is needed.

```sh
./drone farming:workspace
```

Open the printed URL in a browser on that computer. Keep the terminal open.
Start with **Inspect mapping coverage** or **Compare crop survey results**.
Those examples need no aircraft. The ground, herd and soil pages use files
you select on the browser device. Use [the practice kit](#review-a-grower-walkthrough)
for synthetic files. Save downloads before navigating away. Files stay on
the browser device until you transfer them. The participant server returns 404 for
`/trial`. On a private observer device, run `./drone farming:workspace --observer`
and open its printed address. It serves only the cards and their assets.
All three modes ship in the full executable. Anyone with terminal access can
switch modes. Use the [dedicated build](#prepare-a-separate-participant-device)
when handing a computer to a participant. Keep review files and observer downloads off the participant device. Close the tabs and press Ctrl+C when finished.

The command starts a temporary server on 127.0.0.1 at an automatically
assigned port. It serves only the packaged pages and their static assets.
It provides no upload, telemetry, camera, aircraft or control API. Other
users on the same computer could open the same blank pages. Keep the
computer and browser profile private. External reference links need
internet access. Starting a new session can change the port.

### Use a laptop browser with Pi OS Lite

If you already have [trusted SSH access to your Pi](https://www.raspberrypi.com/documentation/computers/remote-access.html),
start the workspace on the Pi. The Pi's loopback URL cannot be opened
directly on another computer. Use a second terminal on your laptop for
[local SSH forwarding](https://man.openbsd.org/ssh.1#L). Replace the
example port with the one printed on the Pi and substitute your own
account and host. Keep both port numbers identical.

```sh
port=45678
ssh -N -o ExitOnForwardFailure=yes -L "127.0.0.1:$port:127.0.0.1:$port" user@pi-host
```

Open the exact printed URL on the laptop. Keep the SSH session open while
using the pages. If that local port is occupied, restart the workspace on
the Pi and use the new port in both places. Stop both commands after the
session. This mode requires connectivity to the Pi throughout the visit.
For a disconnected walk use a local build on the browser computer.

## Check one Pi AI Camera still on the bench

Installation never opens the camera. For an optional physical test use a Pi 5 on
64-bit Raspberry Pi OS, with propellers removed. Follow the [official AI Camera
setup](https://www.raspberrypi.com/documentation/accessories/ai-camera.html)
including firmware installation and reboot. The worker uses the system Python
with Picamera2 and OpenCV. Check those imports and confirm exactly one IMX500
appears before continuing. The still worker checks the active Picamera2
main stream after startup. If the driver changes 640 by 480 or RGB888,
the worker closes the device before reporting readiness. Save the error
and check the installed camera and driver before trying again.

```sh
/usr/bin/python3 -c 'import picamera2, cv2'
rpicam-hello --list-cameras
```

Stop other camera users. Aim at a static test card. From inside the installed
bundle run this once. Use a new output directory on each attempt.

```sh
sha256sum --strict --quiet -c SHA256SUMS &&
  ./drone payloads:capture --driver imx500 --project "$PWD" --output "../first-still"
```

Require a successful exit, a readable 640 by 480 image in
`../first-still/capture.jpg` and a matching SHA-256 in
`../first-still/capture.json`. Keep both private. The manifest should show
an unavailable pose and no georeferencing. A failed command can still mean the
camera exposed a frame. Check diagnostics before attempting another capture.
See [the capture protocol](payloads.md) for timing and calibration limits.
This test does not establish mapping quality, animal detection or crop health.

After measuring your lens, see [prepare a still for survey registration](payloads.md#prepare-a-still-for-survey-registration)
for the optional corrected PNG. Keep the raw files. The map still needs independent
ground and time measurements. For a completed corrected series,
[prepare the registration worksheet](mapping.md#prepare-a-pi-camera-series-for-registration)
before producing a map.

To test one [full-resolution still](payloads.md#check-a-full-resolution-still-on-the-bench)
from the installed directory, run
`./drone payloads:capture --driver imx500 --project "$PWD" --full-still --output ../full-still`.
The requested size is 4056 by 3040. Use a new destination and a separate
measured full-resolution lens file for correction. This does not change
the 640 by 480 series budget.

For an optional [Field 6 bench review](mapping.md#review-field-6-markers),
run `./drone mapping:markers corrected.png`. Review the reported IDs
and centres against independent observations. Keep the registration
worksheet separate. A clean exit cannot verify all targets were found.
With a field polygon, [generate the full still schedule](mapping.md#generate-full-still-slots-from-a-field-boundary)
using `./drone mapping:prepare-survey examples/field-stills.json examples/field-plot.geojson ../lens.json ../visit`.
Replace both example files for a private field. Keep the planned station
map with the schedule through archive verification.

To [measure full still throughput](mapping.md#measure-full-still-timing-on-the-bench),
run `./drone mapping:bench-survey` with that schedule, its digest, the
flight number, a frame count and a fresh bench folder. Add `--pi-health`
on a Pi 5. The bench opens the camera for each exposure and records
its own visit. Exit 2 requires review of the timing report.
Keep the schedule and timing digests separately. After copying the
bench folder, [replay it offline](mapping.md#recheck-a-transferred-bench-run)
with `./drone mapping:verify-bench` before using the measurements.

For manual counts, [prepare a fresh schedule](mapping.md#prepare-and-capture-one-scheduled-full-still)
with `./drone mapping:prepare-captures`. Collect one scheduled bench
still with `./drone mapping:capture-slot`. The camera session carries
the visit and slot identity. Keep the original digest to verify the
archive against the same schedule after transfer.

For independent captures, [pin a schedule before the first exposure](mapping.md#check-expected-captures-before-leaving-a-site)
and retain each camera command's JSON output. Run
`./drone mapping:check-captures ../visit/schedule.json "$SCHEDULE_SHA256"`
on the original host. Add `--archive ../backup` to copy only a complete
set. Keep the schedule and receipts separately.

For a private transfer, [archive the visit](mapping.md#archive-one-full-still-visit)
with `./drone mapping:archive-visit`. Keep the returned manifest digest
separately and check the destination with `./drone mapping:verify-visit`.
Keep field logs and survey measurements separately.

To [check a complete set of full stills](mapping.md#review-one-set-of-full-stills),
retain each capture's `corrected.manifestSha256` and prepare an independent
expected ID list per photograph. Run `./drone mapping:marker-visit` with
the plan path, original plan digest and new output directory.

To [map corrected full stills](mapping.md#register-corrected-full-stills),
keep the original capture folders and collect independent exposure times,
surveyed controls and held-out checks. Portable registration accepts up to 46
full stills across all visits. For [linked registration](mapping.md#map-complete-visit-archives)
keep up to three complete archives under `visits` beside the map. Marker
review alone cannot produce a map.

## Budget a survey offline

To try a camera mounted forward of the aircraft reference, run the small
synthetic [offset example](mapping.md#plan-with-an-offset-camera).

```sh
./drone mapping:plan --config examples/survey-offset.json
```

Expect six lanes, 42 estimated images and a 676 ms planned interval. The
105.5 mm forward and 60 mm downward offsets are illustrative. Use measured
camera geometry and independent validation points for the actual mount.

From the installation directory run the included synthetic field example.

```sh
./drone mapping:plan --sorties --config examples/survey-farm.json
```

The report estimates 336 images across two flights using the declared
150 Wh pack with 30% held in reserve. It assumes one fresh pack per flight.
Both entries list owned simulator blockers. The coverage grid is a planning
prediction. No aircraft, camera or physical endurance is qualified by it.

## Compare pack inventory

Run the same synthetic 40 by 24 metre crosshatch with an illustrative
74 Wh pack, 30% reserve, 240 W assumed power and 640 by 480 output.
These dimensions match the still worker. The lens, timing and power data
remain synthetic. This configuration exceeds the owned simulator's camera
limit and cannot authorize a flight.

```sh
./drone mapping:plan --sorties --config examples/survey-74wh.json --packs examples/survey-packs.json
```

Changing only the original pack from 150 to 74 Wh raises the plan from
two to three flights. At 640 by 480, the 64 MiB raw RGBA limit fits only
54 images per flight. Keeping each lane intact gives eight flights for
336 images, with 51.8 Wh budgeted per flight after reserve. This is a
software collection limit. The example cannot predict loaded endurance
or how many JPEGs fit on a physical SD card.

The example assumes one aircraft, a three-hour window, three minutes per
swap, $55 per pack and $30 per hour for the entire crew. It models 15 minutes
of preparation and 60 minutes in a single independently supervised charging
bay. These are scheduling assumptions only. Use measured times for the actual
equipment. Set `supervisedRecharge` to `null` when no independent charging
arrangement is available. Then each planned flight requires its own full pack.

| Packs | Elapsed per visit | Initial packs | Packs and crew for one visit | Packs and crew for ten visits |
| ---: | ---: | ---: | ---: | ---: |
| 6 | 2 h 27 m 46 s | $330 | $403.89 | $1,068.84 |
| 7 | 1 h 27 m 46 s | $385 | $428.89 | $823.84 |
| 8 | 1 h 00 m 15 s | $440 | $470.13 | $741.25 |

Five packs miss the window by 27 minutes 46 seconds. The smallest feasible
inventory wins for one visit. At ten visits eight packs cost less under these
assumptions. This excludes charger purchase, battery replacement, travel,
electricity and time between visits. Count any packs already in the airframe
budget only once.

Copy the JSON files before changing them. Match `packWh` to the campaign's
declared available energy before reserve. Enter whole seconds, USD cents
and a whole visit count. Each visit starts fully charged. The model allocates
packs in rotation, waits for a full pack before starting the swap, and charges
only packs that will be reused. Crew time rounds up to a cent across all visits.
The command compares the fixed lane split, choosing fewer packs on a cost tie.
Exit 2 retains the comparison with no selection when every choice exceeds
the window. Exit 1 indicates an input or planning error.

To include travel, setup, packing, processing and supervised recharge time,
run the [whole visit example](mapping.md#price-the-whole-visit) with
`./drone` in place of `./buddy`. The 90 minute example leaves 29 seconds.

## Check how far repeat landmarks support a scouting map

Run this synthetic exercise from the installed directory. The two
`local-*.json` files are generated when the companion is packaged.
Use a new private directory and copy the printed `manifestSha256` into
the second command when prompted.

```sh
trial=$(mktemp -d "$HOME/landmarks.XXXXXXXX")
./drone mapping:register examples/registration/local-route.json examples/registration/local-campaign.json "$trial/maps"
printf 'Map manifest SHA-256\n'
read -r digest
./drone farming:scout "$trial/maps" "$digest" 1796518500000 "$trial/review"
```

Expect the mapping command to succeed with zero missing pixels. The
scouting command exits 2. Inspect `$trial/review/inspection.svg` and
`$trial/review/survey.csv`. Nine of the 96 cells, including cell 95,
remain unknown because no single shared landmark is within 3.5 m of
all their corners in each required comparison. This exercise threshold
is specific to the synthetic example. Follow the
[distance check procedure](agriculture.md#limit-scoring-to-cells-near-shared-landmarks)
before collecting your own data.

## Rehearse an uncertain loss on the installed companion

Use the synthetic mixed field from the installed directory. Expect exit 2
for each command. Stop if registration fails to issue a receipt. Paste
its `manifestSha256` when prompted.

```sh
trial=$(mktemp -d "$HOME/colour.XXXXXXXX")
./drone mapping:register examples/mixed-colour/route.json examples/mixed-colour/campaign.json "$trial/maps"
printf 'Map manifest SHA-256\n'
read -r digest
./drone farming:scout "$trial/maps" "$digest" 3000 "$trial/scout"
```

The same six stripe cells lose support on two visits, so the map reports
12 withheld cell visits. The final `survey.csv` has six unknown cells
including cell-18, six flagged cells including cell-42, and 52 clear cells.
Only the southern solid patch was removed. All 64 rows of
`blind/checks.csv` must remain unchecked. Keep the answers off the blind
device. The [colour check](mapping.md#check-the-colour-behind-an-apparent-loss)
cannot establish crop damage or authorize treatment.

## Compare sequential storage

To price a different direction on a small plot, use the [four-file example](mapping.md#compare-directions-with-a-disk-budget) with `./drone` in place of `./buddy`.

Use the same area and energy inputs with an explicit disk-backed series budget.

```sh
./drone mapping:plan --sorties --config examples/survey-74wh.json --series examples/survey-series.json --packs examples/survey-packs.json
```

The example allows 768 MiB per series, or 191 frames after the index allowance.
The plan groups 114, 145 and 77 exposures into three flights. Keep 1,347 MiB
plus filesystem overhead available to retain all three at their logical
limits. This compares with eight flights under the original raw-frame limit.
The pack comparison selects three packs for ten visits at a modeled $343
including crew time. Two packs still meet the example three-hour window.
The middle flight consumes 50.16 Wh of the assumed 51.8 Wh usable budget.
That small margin is especially sensitive to actual power and transit time.

The planner rejects a declared cycle slower than the modeled trigger spacing
or a different image size. Its 3,000 ms example must be checked with a
[bench series](payloads.md#measure-a-series-on-the-bench). Neither the card
nor real capture cadence is qualified. This comparison preserves the simulator
limits. The bench command has no waypoint trigger, field coverage or aircraft
control. Ground registration and survey timing still require separate evidence.

## Compare a camera run with the survey

Keep the original `manifestSha256` printed by the
[series capture](payloads.md#check-pi-health-with-the-camera-running)
separately from the files. For a private run in `../test-series-health`,
paste that digest at the prompt. Use the same plan and timing inputs
you intend to evaluate.

```sh
printf 'Original series index SHA-256\n'
read -r digest
./drone mapping:plan --sorties --config examples/survey-74wh.json --series examples/survey-series.json --sitl-timing docs/arducopter-sitl-crosshatch.json --bench ../test-series-health --bench-sha256 "$digest"
```

The example needs 134 consecutive frames to match its longest flight
by photo count. A three-frame checkout should report `short-series`.
Review `bench.concerns` before considering the timing budget. Exit 2
means a short run, missing Pi readings, firmware warnings, exposure
above the plan, a cycle over budget or an infeasible pack selection
when `--packs` is supplied. Exit 1 means the comparison failed.
Keep the original evidence when investigating a mismatch.

The reader checks the index digest, frame file hashes, byte counts,
calibration consistency, camera session and capture timestamps. It
compares the worst of request spacing, synced frame time and exposure
gap including clock uncertainty with the shorter of nominal and replay
trigger intervals. A positive interval margin alone does not meet a
stricter declared cycle budget. First-row travel estimates motion at
planned speed during the longest observed shutter delay including clock
uncertainty. The report leaves the original modeled coverage unchanged.

A clean result describes only the supplied run. A fast bench burst
does not measure time in the air or sustained thermal behavior over an
entire flight. Unsigned files cannot prove device identity. Calibration
agreement with the survey camera, sensor timing, spatial accuracy,
battery performance and flight authorization remain separate checks.

## Check the plan against recorded passes

From the installation folder run the synthetic 74 Wh case with the
[recorded ArduCopter passes](arducopter-sitl-crosshatch.json).

```sh
./drone mapping:plan --sorties --config examples/survey-74wh.json --series examples/survey-series.json --packs examples/survey-packs.json --sitl-timing docs/arducopter-sitl-crosshatch.json
```

The command checks the retained file digest, all 12 simulator runs and
the planned lane positions, speed and photo spacing. It uses actual
position samples for modeled camera coverage. It checks the declared
series cycle against the shortest within-lane exposure interval.
Independent runs do not share a clock. There is no check of the elapsed
time between lanes on different runs.

The calculation adds 61.884 seconds across the survey. For each lane
it keeps the longer of the modeled and recorded traversal times.
Connectors, climb, descent, settling and power still use the planning
assumptions. The previous lanes 7 through 17 would consume 52.12 Wh
against 51.8 Wh available after reserve. Repartitioning moves lane 17
to the last group.

| Lanes | Photos | Modeled Wh | Margin after reserve |
| --- | ---: | ---: | ---: |
| 1 to 6 | 114 | 39.12 | 12.68 Wh |
| 7 to 16 | 134 | 48.80 | 3.00 Wh |
| 17 to 24 | 88 | 34.48 | 17.32 Wh |

The comparison selects three packs and estimates $348.09 for packs
and crew over ten visits. This is a sensitivity check based on simulator
timings and constant power. The aircraft has never completed these
three grouped flights. No real imagery, energy use or farm accuracy
was measured.

## Inspect the trial

Compare `trial/receipt.json` with the terminal output and the executable digest in
`build.json`. Look for Linux ARM64, standalone mode, five survey lanes, a completed
synthetic collection with 32 captures, successful replay, ten paired canopy cells,
one canopy-loss alert, two heat candidates, a two-metre fence flag, two comparable
harvest checks and zero simulated water discharge. The trial intentionally includes
incomplete and conflicting observations. Check that `verifiedMapFiles` is
21 and that `trial/scouting/registration.json` references the receipt's
`mapSha256`. Review a copy of `trial/maps/visit-2.tif` in GIS,
`trial/scouting/inspection.svg` and the underlying private reports. Archive the
receipt and recorded build identity separately from the trial. Record the actual
board model, OS, power and thermal observations separately. No hardware is verified
by a software receipt.

For review on another computer, follow
[Transfer a synthetic trial between Linux and macOS](#transfer-a-synthetic-trial-between-linux-and-macos).
Keep the archive with the observer. It includes answers.

The private `trial/scouting/blind` folder contains 96 synthetic point
locations in `locations.geojson` and a matching blank `checks.csv`.
For a practice round copy just that folder. Label points by `sample`
in an offline GIS. Leave uncertain cells unchecked and record only
`present` or `absent` for completed checks in the copied CSV. Use
`./drone farming:compare "$install_dir/trial/scouting/survey.csv" path/to/copied/checks.csv`
to review the result. Exit 2 means the checks lack either flagged or
clear samples. These synthetic points are not real farm destinations.

For a planned subset, follow the [shorter blind walk procedure](open-farming.md#draw-sites-for-a-shorter-blind-walk).
Before sharing any files, create a new private directory and save the
original one-line receipt there. For example, in the installed folder
with a new `walk` subdirectory, use the following commands before and
after the walk respectively.

```sh
./drone farming:worksheet "$install_dir/trial/scouting/survey.csv" walk/checks.csv --draw 42,2 > walk/plan.json
./drone farming:compare "$install_dir/trial/scouting/survey.csv" walk/ground-checks.csv --draw-plan walk/plan.json
```

Use the original blind map with the blank CSV. Keep the plan private.
Save the returned worksheet as `walk/ground-checks.csv`. Exit 2 also
covers an unfinished draw or a draw without both clear and flagged
answers even when the full sheet contains both.

### Check what an unfinished walk can tell you

On the private review screen, open **Compare ground checks**. Keep
predictions away from anyone doing a blind walk. Use **Next unchecked
site** in each group to find unfinished locations on the map. Selecting
a point leaves its finding unchanged. Unknown imagery stays outside both
error ranges even when a ground check finds damage there.

For example, the pest return from `./drone farming:practice examples review --review`
has one confirmed miss among 86 clear predictions. The other 85 are
unchecked. The final number of misses on that sheet could be anywhere
from 1 to 86. The analogous range for false alarms is 1 to 10. With
only flagged locations checked, misses are unassessed. In the fence
exercise the two comparable spans agree, while two spans have unknown
imagery. Zero observed errors cannot establish that the whole fence is intact.

The `farming:compare` JSON reports `errorBounds.misses` for clear samples
and `errorBounds.falseAlarms` for flagged samples. Each group gives its
total `samples`, the observed errors as `min`, and that count plus the
group's unchecked samples as `max`. A group with no predictions returns
`null`. An inspected site with a finding but no pest count still supplies
evidence about presence. These are possible totals on the recorded
roster. They do not estimate field prevalence, assign probabilities or
authorize treatment.

To verify the original files again, set `digest` to the saved
`mapSha256` from the bench receipt. Keep the original directory free
of added files, including GIS sidecars. The last command repeats
verification before it produces a new inspection list.

```sh
./drone mapping:verify "$install_dir/trial/maps" "$digest"
./drone mapping:trace "$install_dir/trial/maps" "$digest" visit-2 19 10 "$install_dir/trace"
./drone farming:scout "$install_dir/trial/maps" "$digest" 1796518500000 "$install_dir/recheck"
```

For an offline [photo join check](mapping.md#check-the-joins-in-a-registered-map),
run `./drone mapping:joins "$install_dir/trial/maps" "$digest" visit-2 3000`.
The bench example has 34 edges with no common check and exits 2.
The separate `examples/registration/joins.json` exercise includes both
agreement and a measured discrepancy in fictional markings.

Open `trace/trace.svg` under the installation directory to see the map
pixel and its original photograph. Keep this file with the operator
until the blind check is complete.

From the installed directory you can try more private examples. Choose a new
parent each time. Exit 2 indicates a partial report for the fence, fence cost and canopy examples.

```sh
out=$(mktemp -d "$HOME/drone-examples.XXXXXXXX")
./drone farming:costs examples/farming-costs.csv > "$out/costs.json"
./drone farming:costs examples/farming-shared-costs.csv > "$out/shared-costs.json"
./drone farming:harvest examples/harvest/plan.csv examples/harvest/samples.csv 2026-09-02T11:00:00Z --review examples/harvest/review.csv --independent examples/harvest/independent.csv --outcomes examples/harvest/outcomes.csv --field "$out/harvest" > "$out/harvest.json" || test "$?" = 2
./drone farming:costs examples/farming-fence-costs.csv > "$out/fence-costs.json" || test "$?" = 2
./drone farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$out/herd"
./drone farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$out/tracks" --history examples/herd/history.json
./drone farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$out/herd-audit" --reference examples/herd/reference.json
./drone farming:fence examples/fence/route.json examples/fence/prior.json examples/fence/today.json 1796631300000 "$out/fence" || test "$?" = 2
./drone farming:fence-photos examples/fence/route.json examples/fence/photos/campaign.json 1796631300000 "$out/rails" || test "$?" = 2
./drone farming:canopy examples/canopy/visit-2.json --previous examples/canopy/visit-1.json --map "$out/canopy.svg" > "$out/canopy.json" || test "$?" = 2
./drone farming:canopy examples/canopy/before.json --walk "$out/first" > "$out/first.json"
./drone farming:canopy examples/canopy/after.json --previous examples/canopy/before.json --maintenance examples/canopy/maintenance.json --walk "$out/repeat" > "$out/follow-up.json" || test "$?" = 2
```

The synthetic harvest trial in `trial/harvest` contains four zones and
twelve original and independent sample locations. Open `zones.geojson`
and `sites.geojson` together. Two zones remain unknown. Copy only
`blind` for an independent check. The [trial procedure](open-farming.md#map-harvest-evidence-and-assess-a-trial)
defines the rates and explains how to record later grower dispositions.

In `herd-audit/report.json`, check that five thermal candidates and five
independent synthetic reference points yield only four matches. The
miss and false positive cancel in the count. Open copies of
`reference.geojson` and `locations.geojson` together to inspect them.
The [comparison protocol](agriculture.md#compare-a-simultaneous-independent-count)
explains timing and uncertainty.

The bench retains a three-snapshot pasture example in `trial/herd`.
Open copies of `coverage.tif` and `locations.geojson` together in an
offline GIS. Five thermal signatures continue and two merit isolation
checks. These are past observations without authenticated animal IDs.
Use the [sequence procedure](agriculture.md#compare-short-thermal-sequences)
for input limits and ambiguous matches.

The bench extracts rail strips from seven synthetic PNGs in
`trial/fence/photos`. Check `fenceSha256` against the fence manifest.
The separate `rails` example reruns this extraction. It requires
[surveyed rail-plane controls](open-farming.md#extract-top-rail-strips-from-photographs).
For a fence walk, open a copy of `fence/intervals.geojson` in an offline
GIS. Filter by `coverage` for flagged or unknown intervals. The 32 m
example has 2 m of contrast loss and 9 m of unknown coverage. For an
independent assessment copy only `fence/blind`. Its locations and blank
worksheet cover all four sections without revealing the predictions.
For [measured rail gaps](open-farming.md#check-the-location-of-measured-rail-gaps),
run `./drone farming:compare "$out/fence/survey.csv" examples/fence/ground-checks.csv --fence-manifest-sha256 "$digest"`
with the original printed fence manifest digest. The bundled synthetic
worksheet belongs to the strip example. A photo walk needs its own file.

Open copies of `first/sites.geojson` and `repeat/sites.geojson` in an
offline GIS. Filter by `phase` to see earlier checks at the same position
as a new peak. Compare `first/checks.template.json` with the fictional
completed `examples/canopy/maintenance.json`. Keep measured probe positions
and readings separate from planned locations. Follow the
[field procedure](agriculture.md#follow-up-a-reported-irrigation-fault)
for a new survey.

Keep physical telemetry disconnected for this rehearsal. The independent Pi and camera
commissioning steps are in the [Pi guide](raspberry-pi.md).

## Take the grower workspace offline

For a laptop with Chrome, export the ten participant tools from the Stacks
checkout before leaving for a visit. Choose a new directory each time.

```sh
test ! -e Grower.zip && bun scripts/export-farm-demo.ts Participant --participant &&
zip -r Grower.zip Participant
```

Transfer only the new participant folder or its freshly created archive.
Extract the whole archive before opening **Participant/index.html** in Chrome.
Keep the filenames together. No local server, Bun installation or internet
connection is needed on the grower's laptop. The manifest lists SHA-256
digests for the eleven pages. A manifest in the same folder cannot authenticate
its source. Open only a trusted build.

Use a separate observer device. Keep the partner tour, trial answers and
review examples off the blind participant device. Provide the ground kit
separately when needed. Save downloads before switching tools and return
them privately. There is no automatic upload. The water page is a simulation.
Do not assume a phone's file viewer can run local HTML or save downloads.

To rehearse the extracted copy from the checkout, run
`bun scripts/qualify-farm-browser.ts "file://$PWD/Participant/index.html"`.
The browser runs offline with a mobile viewport. The script creates its
own temporary observer file outside the participant folder and uses Buddy
to compare synthetic downloads. This checks the software only.

### Prepare both devices from one checkout

Use Chrome on two trusted laptops. In a Drone source checkout with the
build inputs committed, prepare both folders together. Save the printed
receipt privately on the build computer.

**CLI boundary:** Commands that build new HTML bundles from repository
source (`./buddy farming:visit-kit`, `./buddy dev`) or administer the
local database require `./buddy` in a source checkout. The portable
standalone `./drone` binary shipped inside the companion bundle exposes
offline farm planning, scouting, review, comparison, trial scoring,
serial telemetry receive and embedded workspace serving
(`farming:practice`, `farming:trial`, `farming:compare`, `farming:workspace`,
`mapping:plan`, `mapping:register`, `payloads:capture`, `telemetry:receive`)
without requiring a checkout.

```sh
visit=$(mktemp -d)
./buddy farming:visit-kit "$visit/screens" > "$visit/receipt.json"
cat "$visit/receipt.json"
(cd "$visit/screens" && zip -qr ../Participant.zip participant && zip -qr ../Observer.zip observer)
```

Give the participant **only Participant.zip**. Keep **Observer.zip** on
the facilitator device. Never transfer the parent directory. Extract each
archive separately and open its `index.html` offline. Compare the 12
characters after **Visit** on the two home screens before opening a task.
Stop if the labels differ. The label identifies the pair of builds. It
does not identify a person or session. The observer page fills the tested
source revision automatically. Choose a session type and obtain permission
for each session, including after clearing a prior one.

To check extracted copies on the build computer before distribution, set
`copies` to a new private folder and use the original receipt.
The verification reads the folder without running its pages.

```sh
copies=$(mktemp -d)
unzip -q "$visit/Participant.zip" -d "$copies"
unzip -q "$visit/Observer.zip" -d "$copies"
for role in participant observer
do
  digest=$(bun -e 'console.log((await Bun.file(process.argv[1]).json())[process.argv[2]])' "$visit/receipt.json" "$role")
  ./buddy farming:visit-kit "$copies/$role" --verify "$digest" || exit 1
done
```

Check the returned role, label and revision against the receipt. A changed,
missing, linked or extra file fails verification. Keep browser downloads
outside these folders. A matching receipt cannot authenticate who built
the files. The revision describes the committed source and does not attest
to the installed tools or operator.

Start with **Survey and water simulation** and the
[observer procedure](open-farming.md#run-an-observed-walkthrough).
Use the separate ground and completed review inputs below only at the
appropriate stage. Use **Practice run** for staff and software rehearsals.
Keep the partner tour away from the participant.

To test the two exported folders together on the build computer, use
`bun scripts/qualify-farm-browser.ts --visit "$visit/screens" "$visit/rehearsal"`.
This uses the private pair and local synthetic inputs with browser networking
disabled. It retains synthetic downloads for review. It cannot establish
usability with growers.

## Review a grower walkthrough

For [group review](open-farming.md#compare-private-walkthroughs), use the
private observer page or `./drone farming:trial /private/path/sessions --group`.
Keep rehearsal and observed sessions separate. To include saved answers,
use the [paired ground comparison](open-farming.md#check-saved-answers-across-ground-sessions)
with `./drone farming:trial "$visit/sessions" --group --kit "$visit/ground" --returns "$visit/returns"`.
Use the individual check below to investigate discrepancies.
The observer's **Across the whole walkthrough** section counts sessions
that finished every task without hints, finished with help or left work
unfinished. The paired command also reports those counts for sessions
with all five saved answers matched. Check both before drawing a conclusion
from a complete report.

For a separate [independent harvest walk](open-farming.md#record-independent-harvest-moisture-on-a-phone),
give the sampler `moisture.html` and the agreed blank plan. Keep original
samples and operator reviews separate. For several phones, [combine
independent walks](open-farming.md#combine-independent-walks-from-multiple-phones)
offline and check each team count before the operator compares results.

For the [harvest and ground checks](open-farming.md#rehearse-harvest-and-ground-checks),
run `./drone farming:practice examples "$HOME/ground-practice"` with a new
destination. Transfer the generated folder privately to the participant.
Run `./drone farming:workspace --observer` from the same build on a separate device.
Review the downloaded observer report with the command below. The ground
task set uses `grower-ground-v1` and the survey uses `grower-walkthrough-v1`.

After the blind walk, prepare the separate interpretation exercise with
`./drone farming:practice examples "$HOME/review-practice" --review`.
Follow [Interpret completed field reviews](open-farming.md#interpret-completed-field-reviews)
for the five tasks. Review this `grower-review-v2` report without
`--kit` or `--returns`.

Use the [observer instructions](open-farming.md#run-an-observed-walkthrough)
on that private device. Bring the saved
report to the installed CLI privately. Run
`./drone farming:trial /private/path/grower-walkthrough.json`.
Exit 2 preserves an incomplete session. A complete report can contain
failed tasks. Rehearsals and grower observations remain separate.

For the ground tasks, keep the original kit intact and follow the
[download layout](open-farming.md#rehearse-harvest-and-ground-checks).
Run `./drone farming:trial report.json --kit ground-practice --returns returns`
with the paths for this session. The paired review checks all 14 original
files and the five participant downloads. A correct total with a missed
animal still fails the practice image check.

For [Aerial water review](open-farming.md#observe-the-aerial-water-exercise)
choose the five water tasks on the observer device. Review the resulting
`grower-water-v1` report with the same command and no ground kit. The
participant uses the simulator in the farm workspace. Check the revision
against `build.json` before comparing results across devices.

### Verify browser downloads on an ARM64 build

This developer check uses synthetic answers only. To run Chrome against
the compiled interface from the source checkout, use the following.

```sh
bun run runtime:cli --farm-ui
bun scripts/qualify-farm-workspace.ts
```

The checker runs the executable from a private empty directory, tests
the page and asset URLs, then exercises the browser and stops the server.
Pass a new export directory and full build revision as the two optional
arguments to retain the same rehearsal files described below.

The partner check follows the same tab from desktop to mobile. Each
viewport has its own 90 second budget. Every click and poll keeps its
shorter deadline, capped by the time left for that viewport. The
desktop budget includes launching Chrome. Mobile starts at the viewport
switch. The packaged process has a 190 second outer limit including
startup and cleanup. The separate grower workspace has 210 seconds.

Each partner progress line names the next stage and gives the elapsed
time since launch, the preceding stage duration and the time spent on
trusted clicks. Real playback contributes to the duration. For example,
eight 12 second chapters at 4× take about 24 seconds. The full tour,
scene transitions and pause checks all run with the normal playback clock.

On failure, look for `browser farm:partner-demo`
or `browser farm:workspace`. The diagnostic includes wall time, exit status,
signal and OS error code. A null status alone cannot identify a timeout.
`stdio=inherited` means scenario output appears directly in the parent log.
Keep that log private.

To test the development server instead, start the local frontend
from a clean checkout, then use its URL and the same commit on both hosts.
Choose a private parent for the new rehearsal directory.

```sh
revision=$(git rev-parse HEAD)
trial=$(mktemp -d)
bun scripts/qualify-farm-browser.ts http://localhost:3000 "$trial/rehearsal" "$revision"
```

Transfer that rehearsal directory privately to the Linux ARM64 builder.
Keep the printed manifest digest separately. After building the CLI and
running `bun scripts/qualify-farm-install.ts` into a JSON receipt, pass
the directory and digest as the final two arguments to the package test.

```sh
bun scripts/package-farm-companion.ts "$revision" "$receipt" "$output" "$rehearsal" "$digest"
```

The version 4 browser rehearsal includes the separate soil and irrigation
review. Regenerate earlier rehearsal folders for this builder. The test
compares five downloaded observer reports through the installed
CLI against the source command's exact output. It regenerates the blind
kit and checks all five field downloads together. A separate count
worksheet must reproduce 12 pests on five plants at a clear site
and zero on eight at a flagged site against the installed review kit.
The test then swaps the two downloads in a private copy, requires
exit 2 and checks the reported worksheet depth for each invalid file.
The build receipt includes `browserDigest` only for this check. The
rehearsal directory stays outside the transfer. This exercise cannot
verify who used the frontend, physical Pi behavior or farm outcomes.

Even without a browser export, the builder checks the five synthetic
answers using the practice sheets and the first reading at each depth.
The source command, compiled executable and extracted installer must
agree on the results recorded under `practiceDepths`. Both files must
match when correctly placed. Repeating either depth must invalidate only
the misplaced copy. Swapping the files must invalidate both. None of
these checks moves or corrects a participant's files.

## Qualify the installer with 16 KiB pages

The [Pi 5 kernel guide](https://www.raspberrypi.com/documentation/computers/linux_kernel.html)
describes the BCM2712 kernel's 16 KiB pages. An ARM64 container inherits
its host kernel. Check the actual page size with `getconf PAGESIZE`.

Run this additional check on the builder with Bun, Docker, bsdtar and
QEMU system emulation for AArch64. The tested host uses Apple silicon
and QEMU 10.2.2 with HVF. Use a trusted local Docker daemon. Set
`output` to the transfer directory, `revision` to the full Drone commit
used for the package, and `installer_sha` to the independently supplied
installer SHA-256. Set `package_receipt` to the JSON stdout saved from
`package-farm-companion.ts` on the builder. The earlier qualification
receipt used as input to that script is a different file. This runs the
unsigned package, so use only trusted inputs.

```sh
trial=$(mktemp -d)
firmware=65b6a5a78b5b8e9e9f1832ade0bb8749bca72c98
image=debian@sha256:8aa5a7bf5a1955bddbe7d74fcdd0b91ab30e74362a8b73af672b0481b35b44a0
curl -fsSL "https://raw.githubusercontent.com/raspberrypi/firmware/$firmware/boot/kernel_2712.img" -o "$trial/kernel_2712.img" &&
  docker pull --platform linux/arm64 "$image" &&
  bun scripts/qualify-pi-pages.ts "$trial/kernel_2712.img" "$output" "$revision" "$installer_sha" "$package_receipt"
```

The check pins the kernel digest and exports the Debian ARM64 filesystem
without starting the container. Once the script reports the export is
complete on stderr, it needs no further Docker access. On a memory-limited
builder you can stop a dedicated, otherwise idle Docker VM at that point.
The script releases image buffers between full-resolution fixtures.
It boots that kernel and a disposable
RAM filesystem on QEMU virt with 1 GiB of RAM and no network interface.
Run from the source checkout for the synthetic route. The root filesystem
holds Debian, the installer and the input photos. A separate tmpfs for
`/home` lets the operator unpack the executable and retain the outputs
without filling the root filesystem. Its 256 MiB limit shares the same
guest RAM budget. The guest must
report 16,384 bytes per page and install as UID 1000. The private JSON
result binds the archive, installer, executable and build revision. It
requires an exact match with the original synthetic bench receipt,
including 32 captures and the dataset and map hashes. On a disposable
copy it verifies 134 files, changes one byte of a raw band without changing
its length, then requires exit 1, empty stdout and the fixed refusal message.
Restoring the band must reproduce the first summary byte for byte. Both
the attempt and dataset digests must match the original bench receipt.
The check leaves the installed trial intact. It recomputes the
repeat-visit map below and checks all seven file hashes against the installed
package test, including the GeoTIFF, SVG and manifest. It also checks
zero water discharge and the four irrigation decisions. The missing
450 mm reading must remain unresolved. The board health probe must refuse
the virtual machine even though it runs the Pi kernel.

For packages with saved draw support, the guest replays the
[two-stop rehearsal](open-farming.md#draw-sites-for-a-shorter-blind-walk).
The blank CSV must match the bench worksheet. The test recreates the
two recorded answers and checks the CSV and plan digests against the
browser rehearsal and its operator receipt. The draw is complete with
one miss, but no flagged sites were checked. The command must exit 2
with 94 sites still unchecked overall. Changing only the draw size in
the saved receipt must produce exit 1 and no report. The guest leaves
the original worksheet untouched.

The installed CLI then registers and scouts the same three synthetic
4056 by 3040 images as the [memory benchmark](#measure-companion-memory).
It must reproduce the Linux ARM64 map manifest, survey, report and blind
worksheet byte for byte. Three repeat landmarks must agree. The growing
four-cell then eight-cell patch must leave one field check pending with
no confirmed pest and no treatment authorization. The guest must report
zero swap capacity and zero out-of-memory kills.

On December 21, 2026 the `af08a3d6124c` build reproduced the two-stop
return and rejected the altered plan under kernel `6.18.68-v8-16k+`.
A separate offline Debian ARM64 container with a 512 MiB limit and no
swap reproduced the Mac CLI comparison byte for byte using the actual
synthetic browser download. The container peaked at 455,696,384 bytes
including charged cache for installation and the walk checks. This
measurement excludes the three full-resolution images in the QEMU test.

With package `16e0b20668e2`, kernel `6.18.68-v8-16k+` reported
1,017,088 KiB total memory. The three inputs occupied 51,071,366 bytes.
This test budgets the entire guest, while the container benchmark below
measures a process group and its charged cache.

This exercises the Pi kernel with Debian userspace on virtual hardware.
It cannot establish Raspberry Pi OS configuration, Pi firmware boot,
USB identity, camera operation, power delivery or flight readiness.

## Check a paired index map

From the installed directory, run
`./drone agriculture:index examples/index-map/input.json "$install_dir/index-check"`.
The eight synthetic pixels cover 2 m² with mean NDVI 0.28125. Use the
[band input guide](agriculture.md#map-a-registered-red-and-near-infrared-pair)
for externally prepared rasters. The CLI reads registered Float32 bands
and writes a numeric GeoTIFF. Field calibration remains unverified.

To inspect [scouting blocks](agriculture.md#inspect-the-map-in-scouting-blocks),
use a fresh destination and add `--blocks 2`. Open `blocks.svg` in a browser.
The two complete synthetic blocks have means of 0.125 and 0.4375. Open
`blocks.geojson` in a GIS for the corresponding ground bounds. Neither
number is a watering or harvest recommendation.

### Compare two visits on the installed Pi

Use the two small synthetic surveys from the installed directory.
This example deliberately has incomplete coverage. Exit 2 means
the map was saved with gaps. Only open the new output after that result.

```sh
trial=$(mktemp -d) || exit 1
status=0
./drone agriculture:index examples/index-map/later/input.json "$trial/change" \
  --baseline examples/index-map/earlier/input.json --blocks 2 || status=$?
if [ "$status" = 2 ]; then
  printf 'Open %s/change/blocks.svg in a browser\n' "$trial"
else
  printf 'Unexpected exit %s. Check the inputs and installation.\n' "$status" >&2
fi
```

Separately observed means rise from 0 to 0.4. The four pixels seen
on both dates cover 1.5 m² and fall from 0.5 to 0.25. The left block
therefore shows a change of -0.25. The right block has two earlier-only
pixels, one later-only pixel and one unseen pixel. It has no comparison.
Use the [repeat survey guide](agriculture.md#compare-the-same-pixels-across-two-visits)
before working with actual measurements.

## Issue a blind herd count

The companion creates the worksheet and compares returned marks.
Open the participant workspace with `./drone farming:workspace` and choose
the herd page on the same computer. For a phone, open the Stacks app's
`/herd` page over HTTPS or on the phone's localhost before going offline.
The Pi workspace listens only on the Pi's loopback interface.

```sh
trial=$(mktemp -d)
./drone farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$trial/issued" --view examples/herd/view.json
```

Give the observer only the two files in `issued/blind`. Select both
files on the phone, mark the animal centres and download the result.
Use the downloaded file in place of the synthetic marks in this command.

```sh
./drone farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$trial/checked" --view examples/herd/view.json --reference examples/herd/marks.json
```

Follow the [registered reference protocol](agriculture.md#mark-a-registered-reference-photograph-on-a-phone)
for actual field observations. Partial visibility withholds scores.

## Compare repeat harvest visits

Run this synthetic comparison from the installed directory. Keep the
earlier cutoff tied to the earlier visit.

```sh
trial=$(mktemp -d)
p=examples/harvest/repeat
./drone farming:harvest "$p/plan.csv" "$p/samples.csv" 2026-09-03T11:00:00Z \
  --review "$p/review.csv" --previous examples/harvest --since 2026-09-02T11:00:00Z \
  --field "$trial/field" > "$trial/result.json" || test "$?" = 2
```

Exit 2 means the current example is partial. Inspect `repeat.zones` in
`result.json` and the change property in `field/zones.geojson`. Plot 01
needs another sample. Plot 02 moved from hold to ready. Plot 03 has a
`verify-harvest` flag because the earlier visit recorded a harvest. Plot 04
has no readings. Check actual crop and cutting records with the grower.
Only `field/blind/` is for independent scouts. The private `field/previous/`
folder contains the earlier plan, measurements and grower decisions, including
independent samples and outcomes when supplied. Any `verify-harvest` flag
also causes exit 2, even if the current visit is fully reviewed.

The package test checks the same export manifest against both Buddy and
the standalone executable, then hashes each installed output file. This
checks transfer and decision consistency on synthetic evidence.

## Compare harvest review labour

Run this second synthetic example from the installation directory.

```sh
p=examples/harvest/trial
./drone farming:harvest "$p/plan.csv" "$p/samples.csv" 2026-09-02T11:00:00Z \
  --review "$p/review.csv" --independent "$p/independent.csv" --outcomes "$p/outcomes.csv"
```

Look for `validation.trial.status` equal to `met`. The example declares 3600
person-seconds for manual work and 3000 for assisted work on the same two
zones. The difference exactly meets the invented 600-second target. Omit
`--outcomes` and its path to see `incomplete` and exit 2. Neither result
demonstrates real savings or authorizes harvest.

## Check concurrent capture and telemetry

During packaging the Linux ARM64 test starts two processes from the
installed executable. One listens on a Linux pseudo-terminal while
the other runs the bundled still worker with a simulated camera API
and corrects and saves 134 frames. This matches the longest planned
series in the 74 Wh example by count. The camera fixture supplies
the same JPEG each time. Neither fixture ships in the transfer.

Read `concurrent` in the builder's JSON output. The sender schedules
one position every 100 ms and one heartbeat and battery report per
five positions. Counts must match exactly. Accepted local intervals
and final ages must stay within the default 1,000 ms telemetry window.
The test checks for bytes sent back on the link and verifies terminal
restoration. It reopens the saved series through `mapping:plan`,
checks the file hashes and requires `missing-pi-health` to remain
visible. The receipt cannot establish physical timing or a pose for
any photograph.

On the physical bench use separate processes, retain the serial
[summary](raspberry-pi.md#measure-the-receive-only-serial-link)
and collect the [camera health readings](payloads.md#check-pi-health-with-the-camera-running)
over the same interval. Check delivered power and camera timing under
load. Confirm real rates with independent equipment. The synthetic
test does not open the Pi camera, USB device or a flight interface.

## Measure companion memory

Run from the Drone source checkout with a matching Linux ARM64 standalone
binary. The following runs in a fresh Linux ARM64 Docker container on a
cgroup v2 host with memory and swap accounting. Set `binary` to the path
of the installed executable. Docker must be able to read the source files
and the container user must be able to execute the copy.

```sh
binary="$PWD/storage/runtime-build/cli/drone"
(
  set -eu
  name=$(docker create --memory=1g --memory-swap=1g --network none --user bun --workdir /tmp \
    oven/bun:1.4.4 bun benchmark-farm-memory.ts /tmp/drone /tmp/examples)
  trap 'docker rm -f "$name" >/dev/null' EXIT
  docker cp "$binary" "$name":/tmp/drone
  docker cp examples "$name":/tmp/examples
  docker cp scripts/benchmark-farm-memory.ts "$name":/tmp
  docker cp scripts/farm-memory-survey.ts "$name":/tmp
  docker start -a "$name"
)
```

The test runs the synthetic farm bench, creates three textured 4056 by
3040 RGB PNGs, registers three visits and replays the photos for scouting.
It checks the exact four-cell and eight-cell loss patterns, a single alert
and repeat landmark agreement. It requires a memory limit of at most
1 GiB, zero swap allowance and zero out-of-memory events.

On December 14, 2026, three fresh ARM64 containers recorded cumulative
peaks of 755.6, 793.0 and 730.4 MiB. The map and survey hashes matched
across runs. Peaks include the fixture generator, CLI children and
charged file cache. The 51,071,366 bytes of input PNGs are synthetic.
The dimensions match the [AI Camera full resolution](https://www.raspberrypi.com/products/ai-camera/).
The current physical acquisition worker uses 640 by 480. No sensor,
camera service, live telemetry or Pi OS workload ran in these containers.
Measure those together on a Pi before choosing a fleet memory size.

On December 21, 2026 (UTC), three paired ARM64 runs compared the farm
build at `d842761a` with the single-inflation registered photo reader.
Each run used a fresh 1 GiB container with swap disabled. The previous
build reached the 1,024 MiB limit in all three runs. The revised reader
peaked at 643.4, 650.7 and 647.5 MiB. All six runs completed without an
out-of-memory event and produced identical map and survey hashes. A peak
at the limit cannot tell us how much memory the workload would use
without the cap. These figures include charged file cache and the
synthetic generator, and exclude the Pi operating system and camera.

### How much memory did the whole mapping exercise use?

On December 21, 2026 UTC, an ARM64 build of `16929e4f` and two builds
with the same inputs ran three times each at four limits. Use the command
above with both Docker limits set to the same value (`1024m`, `768m`,
`640m` or `512m`). Each run needs a new container. The intermediate build
sized the PNG output chunk from the validated scanline dimensions. The
final build also verified the retained map files in 128 KiB chunks.
Both keep the exact decoded length, file sizes and hashes mandatory.

| App limit | Original peak MiB | PNG change alone | Both changes | Final runs with memory limit events |
| ---: | ---: | ---: | ---: | ---: |
| 1,024 MiB | 715.8 to 718.5 | 631.2 to 698.6 | 631.3 to 657.4 | 0 of 3 |
| 768 MiB | 715.4 to 720.6 | 690.6 to 701.8 | 626.3 to 651.0 | 0 of 3 |
| 640 MiB | 640 in all three | 628.5 to 640 | 626.1 to 640 | 1 of 3 |
| 512 MiB | All killed | All killed | All killed | 3 of 3 |

The 27 completed runs had identical map and survey hashes. All nine
512 MiB containers recorded an out-of-memory kill. The final three
lost `mapping:register`. A failed child emits a diagnostic on stderr
with its stage, signal, preceding stages and memory counters when the
parent survives. A missing success receipt is incomplete evidence.

`maxEvents` reports the Linux [memory.events max counter](https://docs.kernel.org/admin-guide/cgroup-v2.html#memory).
A positive count means an allocation was about to exceed the limit.
A completed run can still have these events. Compare successive
`cumulativeMaxEvents` to locate pressure in the bench, photo generator,
registration or scouting. The final 640 MiB run recorded 52 events
during registration. The cumulative peaks include charged file cache
and the fixture process. The app limit is a sensitivity test. It cannot
predict available memory on a 1 GB Pi with the OS and camera running.

### How much memory does repeat scouting need?

On December 21, 2026 UTC we repeated the same three-photo workload
with the packaged `f30a170b` executable and a revised ARM64 farm build.
Each measurement used a fresh Bun 1.4.4 container with no network or
swap. Peaks include the fixture process and charged cache. The three
values in each column are independent runs.

| Limit | Previous peak MiB | Revised peak MiB | Revised runs reaching the limit |
| --- | --- | --- | ---: |
| 768 MiB | 718.7, 636.5, 687.0 | 555.2, 572.5, 558.1 | 0 of 3 |
| 640 MiB | 640 in all three | 556.5, 554.5, 571.3 | 0 of 3 |
| 512 MiB | Registration killed in all three | 512 in all three | 3 of 3 |

Registration now resets and reuses four working arrays between visits.
After processing at least 16 MiB of decoded images, it requests garbage
collection before decoding another photo or encoding a map. Verification
hashes regenerated files as it goes. It retains the evidence needed for
the requested trace and still reads every saved file to check its size
and digest. The benchmark checks the original map manifest and survey
SHA-256 values. All 15 completed runs reproduced both.

The revised build finished all three 512 MiB runs but recorded 167, 158
and 167 memory limit events. Use 640 MiB as the lowest tested limit
without pressure in this exercise. This does not establish capacity on
a 1 GB board. Repeat with camera capture, serial telemetry and the actual
OS before choosing the [fleet computer](hardware.md#price-the-companion-for-each-additional-aircraft).

## Record Raspberry Pi 5 health during the farm bench

Run this optional check on a Raspberry Pi 5 Model B under 64-bit Raspberry
Pi OS with a regular account. It needs access to the firmware utility at
`/usr/bin/vcgencmd`. Use a fresh directory outside the installation.

```sh
umask 077
run_dir=$(mktemp -d "$HOME/pi-health.XXXXXXXX")
./drone farming:bench examples "$run_dir/trial" --pi-health
```

The private receipt adds `piHealth` (`pi5-bench-snapshots-v4`) with board
model, kernel release, boot power declarations and
three sequential snapshots. They bracket the workload and include one
after image registration. Each records elapsed milliseconds, SoC temperature
in Celsius, the external 5 V rail reading in volts and the firmware warning
mask. Use [Raspberry Pi's diagnostics](https://www.raspberrypi.com/documentation/computers/os.html#vcgencmd)
to interpret the mask. The synthetic farm inputs remain synthetic.

Each snapshot also reads [Linux /proc/meminfo](https://docs.kernel.org/filesystems/proc.html#meminfo).
Check `piHealth.memorySummary` alongside the raw `samples[].memory` values
in KiB. `lowestAvailableIndex` identifies the first sample with
`lowestAvailableKiB` (0 before, 1 mapped, 2 after). Available memory is a
system-wide estimate. Record the installed board size separately because
`totalKiB` measures usable RAM. `highestSwapUsedKiB` includes existing swap
usage and cannot tell you how much data moved during the run.
`lowestCmaFreeKiB` tracks free pages in the contiguous memory allocator
when the kernel reserves a pool. It is null without one, including when
`CmaTotal` is 0, whatever `CmaFree` then says. Do not add these pages to available
memory or assume a camera buffer of that size can be allocated.

For a board comparison, keep the OS, swap settings, camera, serial receiver
and workload identical. Retain the matching camera series and compare
frame gaps and missed deadlines. These snapshots can miss peaks between
checkpoints. A clear firmware result alone cannot qualify a cheaper board.
Missing required counters, partial CMA data or changing memory pool totals
invalidate the measurement.

Read `piHealth.bootPower` separately from the three measurements. The
[Pi firmware](https://www.raspberrypi.com/documentation/computers/configuration.html)
publishes these properties under `/proc/device-tree/chosen/power`. The
first four are individual [big-endian 32-bit cells](https://devicetree-specification.readthedocs.io/en/stable/devicetree-basics.html).

| Receipt field | Boot property | Interpretation |
| --- | --- | --- |
| `reportedMaxMa` | `max_current` | Reported capacity in milliamps. Configuration can override it. |
| `highUsbLimit` | `usb_max_current_enable` | High USB peripheral limit selected at boot. This can be forced independently. |
| `usbBootOverCurrent` | `usb_over_current_detected` | Overcurrent reported during USB boot. Later events are outside this check. |
| `resetMask` | `power_reset` | Power management reset reasons. Keep `resetReasons` and `unknownResetBits` with the mask. |
| `usbPd` | `usbpd_power_data_objects` | Fixed USB Power Delivery source offers received at boot. Compare `advertised5VMa` with `reportedMaxMa`. |

The [published Pi 5 capture](https://forums.raspberrypi.com/viewtopic.php?p=2286558)
for a 27 W supply starts with `0a 01 91 f4`. This encodes 5000 mV and
5000 mA. The reader retains the unsigned `words` and decodes the
[fixed voltage and current fields](https://github.com/torvalds/linux/blob/master/include/linux/usb/pd.h)
in 50 mV and 10 mA units. The bench comparison accepts increasing fixed
voltages starting at 5 V through 20 V with positive current up to 5 A and
optional trailing zero slots. Only the 5 V entry counts toward the reference.
An unsupported list gives `fixed: null`. An all-zero list gives `fixed: []`.
Both leave `advertised5VMa` unknown and require review.

- Exit 0 means the software checks completed, all three masks were zero,
  and boot evidence matched the planned 5 A bench reference. That means
  5000 mA offered at 5 V, 5000 mA reported, high USB limit, no USB boot overcurrent and either a
  zero reset mask or only the enable signal (bit 3).
- Exit 2 retains the receipt for review. A missing boot property is
  `null` and requires review, as does any difference from that reference.
  A lower current declaration can be appropriate for a different load.
  Inspect active warnings, historical
  warnings and unknown bits at every checkpoint. History can predate the
  test. A warning clearing later does not erase the earlier sample.
- Exit 1 means the check failed. Verify the board model, account permissions,
  boot property lengths (one to seven four-byte words for the PD list
  and four bytes each for other properties when present),
  output directory and responses from `vcgencmd measure_temp`,
  `vcgencmd pmic_read_adc EXT5V_V` and `vcgencmd get_throttled`.
  Discard partial evidence and use a new directory for a new test.

Earlier v1 receipts have no boot evidence. Version 2 omits the source offers.
An advertised profile, USB limit or current declaration cannot prove
the selected PD contract or measured current. A GPIO supply lacks USB PD
evidence and requires independent review even with a 5000 mA override.
These snapshots can miss short events. The recorded extrema cover only
three readings. Measure supply current and voltage under the actual camera
and compute load separately. Record cooling, mounting and ambient conditions.
The check never certifies power delivery, camera readiness or flight.

## Collect a root-zone profile

For an operator rehearsal with wet topsoil and dry lower layers, use the
[Colorado example](agriculture.md#replay-wet-and-dry-layers-from-colorado).
Use `./drone` in place of `./buddy` in the installed directory. Keep the
example and computed layer results away from a blind sampler.

Run this synthetic [root-zone review](agriculture.md#review-root-zone-water-depletion-on-foot)
in the installed directory. Expect exit 2 with one point to review and two unresolved.

```sh
trial=$(mktemp -d)
./drone farming:roots examples/roots/plan.json "$trial/issued"
./drone farming:roots examples/roots/plan.json "$trial/review" --checks examples/roots/checks --as-of 1796641500000
```

For an independent rehearsal, use the same issued files and a fresh destination for review.

1. Load `/soil` on the phone before disconnecting. Keep the tab open. Use
   `issued/blind/locations.geojson` privately to find planned points.
2. Open `issued/blind/200/soil-walk.json`. Record actual positions, UTC times, instrument
   and calibration IDs, bounded errors and a different reading ID for every observation across
   depths. Use **Check probe position** to check the selected cell before
   recording. A fit only establishes that the reported position and its
   uncertainty stay inside the cell. Save `soil-checks.json` as `200.json` in a clean private checks directory.
3. Verify the download before clearing the walk. Repeat with the 450 mm worksheet and
   save as `450.json`. To resume, reopen a depth sheet with its saved readings.
4. Use that checks directory alone with `--checks` and supply the actual UTC review time in
   milliseconds with `--as-of`. Leave unsampled depths absent. Unexpected files and mismatched
   worksheets invalidate the review. Keep locations, returns and results off public issue trackers.

After collection, the operator can also review the original plan and depth files in
[the irrigation map](agriculture.md#inspect-a-soil-walk-on-the-irrigation-map).
Choose **Review irrigation evidence** in the farm workspace. The CLI includes the same calculation.

## Rehearse a blind soil comparison

From the installed directory, use these synthetic files for the
[soil comparison](agriculture.md#check-thermal-screening-against-soil-moisture).

```sh
soil_dir=$(mktemp -d)
p=examples/canopy
./drone farming:canopy "$p/before.json" --soil-plan "$p/soil-plan.json" --walk "$soil_dir/first" > "$soil_dir/plan.json"
./drone farming:canopy "$p/before.json" --soil-plan "$p/soil-plan.json" --soil-checks "$p/soil-checks.json" --walk "$soil_dir/returned" > "$soil_dir/result.json"
```

The second command returns 2 for incomplete coverage. Compare the blind
points in `first/blind` with `returned/soil.geojson`. Four of seven sites
are comparable. The example includes one false alarm and one missed low
reading. No irrigation is prescribed or performed.

## Transfer a synthetic trial between Linux and macOS

Use this for the collection and registered maps from one completed
`farming:bench` run. Keep the original receipt on the sender. Save the
`attemptSha256` and `mapSha256` from that receipt independently. The
collection verifier takes the **attempt** digest. A separate simulation can
produce different camera pose and footprint bytes, even at the same revision
and with identical crop decisions. Never substitute a second run's digest.

On the sender, change into the original trial directory containing
`receipt.json`, `collection` and `maps`. For the installed Linux bench
this is `"$install_dir/trial"`. Keep the originals private and unchanged.
Use the system tar on each platform. Apple's tar can create extra
`._` files for metadata, which the exact file checks reject. Export only
the two original trees to a new private directory.

```sh
(
  set -eu
  umask 077
  out=$(mktemp -d)
  case "$(uname -s)" in
    Darwin)
      /usr/bin/tar --format=ustar --no-mac-metadata --no-xattrs -cf "$out/trial.tar" collection maps
      shasum -a 256 "$out/trial.tar"
      ;;
    Linux)
      tar --format=ustar -cf "$out/trial.tar" collection maps
      sha256sum "$out/trial.tar"
      ;;
    *) exit 1 ;;
  esac
)
```

Transfer only `trial.tar` privately to a fresh directory on the receiver.
Use a trusted separate channel for its printed SHA-256 and both receipt
digests. Only extract archives you created or trust. From the directory
containing the receiver's matching `./drone` executable, set `archive`
to the absolute path of the received file and supply the three saved
values as `archive_sha256`, `attempt_sha256` and `map_sha256`.

```sh
(
  set -eu
  umask 077
  case "$(uname -s)" in
    Darwin) actual=$(shasum -a 256 "$archive") ;;
    Linux) actual=$(sha256sum "$archive") ;;
    *) exit 1 ;;
  esac
  test "${actual%% *}" = "$archive_sha256"
  received=$(mktemp -d)
  tar -xf "$archive" -C "$received"
  ./drone farming:verify "$received/collection" "$attempt_sha256" --summary
  ./drone mapping:verify "$received/maps" "$map_sha256"
  printf 'Verified practice files in %s\n' "$received"
)
```

Require both verification commands to exit 0 for this completed example.
The expected results are 134 verified dataset files and 21 verified map
files. Omit `--summary` to view individual cells. A failed check requires
investigation at the source. Preserve the failed copy and its receipt.
Never remove unexpected files to make a check pass. Use a separate copy
for GIS annotations. These checks establish file consistency only.

Keep the original collection and its attempt digest together when moving
between macOS and Linux ARM64. A fresh synthetic flight on another platform
can produce slightly different pose values even when every sensor band is
byte-identical. Those differences change the recording and manifest hashes.
Verify the transferred files against their original receipt. Never substitute
a digest from a new run or round stored values to force a match.
