# Offline farm companion bench

This personal bench package contains the standalone Drone CLI, its embedded Bun runtime,
the project licence, build metadata and synthetic farm examples. It targets a 64-bit
Linux ARM64 system with glibc. It requires no Git, Bun install, root privileges, browser,
network, flight controller, camera or service startup for the checks below. It does not
include the Stacks web application, camera acquisition tools or board firmware.

## Install under your account

Use a trusted, private account on the disconnected bench. Compare the archive SHA-256
with the digest supplied independently by the builder before extracting or executing
anything. A checksum stored beside an archive cannot authenticate its publisher.
The build commit is a declaration. This is an unsigned transfer for testing, outside
the flight runtime update and trust system.

From the directory containing the archive, substitute its actual filename and the
independently obtained expected digest. Use a new directory for each build.

```sh
set -eu
umask 077
test "$(uname -s)" = Linux
test "$(uname -m)" = aarch64
test "$(id -u)" != 0
archive='REPLACE_WITH_ARCHIVE_NAME.tar.gz'
expected='REPLACE_WITH_TRUSTED_SHA256'
printf '%s  %s\n' "$expected" "$archive" | sha256sum --strict -c -
install_dir=$(mktemp -d "$HOME/drone-bench.XXXXXXXX")
tar -xzf "$archive" -C "$install_dir"
cd "$install_dir/${archive%.tar.gz}"
sha256sum --strict -c SHA256SUMS
./drone farming:bench examples "$install_dir/trial"
printf 'Installed in %s\n' "$PWD"
```

The directory is the installation. Keep it intact. Nothing edits PATH or boot settings.
Run the command again with another unused trial directory. The CLI refuses to replace
existing results. A failed trial may leave a partial directory. Use only a successful
exit and a matching receipt as evidence.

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

The private `trial/scouting/blind` folder contains 96 synthetic point
locations in `locations.geojson` and a matching blank `checks.csv`.
For a practice round copy just that folder. Label points by `sample`
in an offline GIS. Leave uncertain cells unchecked and record only
`present` or `absent` for completed checks in the copied CSV. Use
`./drone farming:compare "$install_dir/trial/scouting/survey.csv" path/to/copied/checks.csv`
to review the result. Exit 2 means the checks lack either flagged or
clear samples. These synthetic points are not real farm destinations.

To verify the original files again, set `digest` to the saved
`mapSha256` from the bench receipt. Keep the original directory free
of added files, including GIS sidecars. The second command repeats
verification before it produces a new inspection list.

```sh
./drone mapping:verify "$install_dir/trial/maps" "$digest"
./drone farming:scout "$install_dir/trial/maps" "$digest" 1796518500000 "$install_dir/recheck"
```

From the installed directory you can try more private examples. Choose a new
parent each time. Exit 2 indicates a partial report for the fence, fence cost and canopy examples.

```sh
out=$(mktemp -d "$HOME/drone-examples.XXXXXXXX")
./drone farming:costs examples/farming-costs.csv > "$out/costs.json"
./drone farming:harvest examples/harvest/plan.csv examples/harvest/samples.csv 2026-09-02T11:00:00Z --review examples/harvest/review.csv --independent examples/harvest/independent.csv --outcomes examples/harvest/outcomes.csv --field "$out/harvest" > "$out/harvest.json" || test "$?" = 2
./drone farming:costs examples/farming-fence-costs.csv > "$out/fence-costs.json" || test "$?" = 2
./drone farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$out/herd"
./drone farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$out/tracks" --history examples/herd/history.json
./drone farming:fence examples/fence/route.json examples/fence/prior.json examples/fence/today.json 1796631300000 "$out/fence" || test "$?" = 2
./drone farming:fence-photos examples/fence/route.json examples/fence/photos/campaign.json 1796631300000 "$out/rails" || test "$?" = 2
./drone farming:canopy examples/canopy/visit-2.json --previous examples/canopy/visit-1.json --map "$out/canopy.svg" > "$out/canopy.json" || test "$?" = 2
./drone farming:canopy examples/canopy/before.json --walk "$out/first" > "$out/first.json"
./drone farming:canopy examples/canopy/after.json --previous examples/canopy/before.json --maintenance examples/canopy/maintenance.json --walk "$out/repeat" > "$out/follow-up.json" || test "$?" = 2
```

The synthetic harvest trial in `trial/harvest` contains four zones and
twelve original and independent sample locations. Open `zones.geojson`
and `sites.geojson` together. Two zones remain unknown. Copy only
`blind` for an independent check. The [trial procedure](https://github.com/stacksjs/drone/blob/main/docs/open-farming.md#map-harvest-evidence-and-assess-a-trial)
defines the rates and explains how to record later grower dispositions.

The bench retains a three-snapshot pasture example in `trial/herd`.
Open copies of `coverage.tif` and `locations.geojson` together in an
offline GIS. Five thermal signatures continue and two merit isolation
checks. These are past observations without authenticated animal IDs.
Use the [sequence procedure](https://github.com/stacksjs/drone/blob/main/docs/agriculture.md#compare-short-thermal-sequences)
for input limits and ambiguous matches.

The bench extracts rail strips from seven synthetic PNGs in
`trial/fence/photos`. Check `fenceSha256` against the fence manifest.
The separate `rails` example reruns this extraction. It requires
[surveyed rail-plane controls](https://github.com/stacksjs/drone/blob/main/docs/open-farming.md#extract-top-rail-strips-from-photographs).
For a fence walk, open a copy of `fence/intervals.geojson` in an offline
GIS. Filter by `coverage` for flagged or unknown intervals. The 32 m
example has 2 m of contrast loss and 9 m of unknown coverage. For an
independent assessment copy only `fence/blind`. Its locations and blank
worksheet cover all four sections without revealing the predictions.

Open copies of `first/sites.geojson` and `repeat/sites.geojson` in an
offline GIS. Filter by `phase` to see earlier checks at the same position
as a new peak. Compare `first/checks.template.json` with the fictional
completed `examples/canopy/maintenance.json`. Keep measured probe positions
and readings separate from planned locations. Follow the
[field procedure](https://github.com/stacksjs/drone/blob/main/docs/agriculture.md#follow-up-a-reported-irrigation-fault)
for a new survey.

Keep physical telemetry disconnected for this rehearsal. The independent Pi and camera
commissioning guide is at [stacksjs/drone](https://github.com/stacksjs/drone/blob/main/docs/raspberry-pi.md).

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

## Record Raspberry Pi 5 health during the farm bench

Run this optional check on a Raspberry Pi 5 Model B under 64-bit Raspberry
Pi OS with a regular account. It needs access to the firmware utility at
`/usr/bin/vcgencmd`. Use a fresh directory outside the installation.

```sh
umask 077
run_dir=$(mktemp -d "$HOME/pi-health.XXXXXXXX")
./drone farming:bench examples "$run_dir/trial" --pi-health
```

The private receipt adds `piHealth` with board model, kernel release and
three sequential snapshots. They bracket the workload and include one
after image registration. Each records elapsed milliseconds, SoC temperature
in Celsius, the external 5 V rail reading in volts and the firmware warning
mask. Use [Raspberry Pi's diagnostics](https://www.raspberrypi.com/documentation/computers/os.html#vcgencmd)
to interpret the mask. The synthetic farm inputs remain synthetic.

- Exit 0 means the software checks completed and all three masks were zero.
- Exit 2 retains the receipt for review. Inspect active warnings, historical
  warnings and unknown bits at every checkpoint. History can predate the
  test. A warning clearing later does not erase the earlier sample.
- Exit 1 means the check failed. Verify the board model, account permissions,
  output directory and responses from `vcgencmd measure_temp`,
  `vcgencmd pmic_read_adc EXT5V_V` and `vcgencmd get_throttled`.
  Discard partial evidence and use a new directory for a new test.

These snapshots can miss short events. The recorded extrema cover only
three readings. Measure supply current and voltage under the actual camera
and compute load separately. Record cooling, mounting and ambient conditions.
The check never certifies power delivery, camera readiness or flight.
