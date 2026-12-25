# Owned agriculture sensing

Issue [#21](https://github.com/stacksjs/drone/issues/21) adds raw red/NIR crop scouting, a calibrated
field sampling layer, parcel summaries and explicit operator-selected livestock observations.
The owned survey sensor, estimator, mission, authority, controller and modeled board run the route.
ArduPilot and PX4 are optional drivers and are not required here. Physical outputs remain inhibited.

```sh
./buddy agriculture:plan examples/agriculture.json
./buddy agriculture:simulate --output /tmp/new-field-visit
./buddy agriculture:process /tmp/new-field-visit/recording.json
```

The standalone compiled CLI exposes the same commands outside the checkout. Open `/agriculture`
for raw pixel provenance, visible/index capture views, sample inspection, parcel reports and explicit
livestock declarations. Default collection completes with 32 acknowledged multi-band frames. An
incomplete run cannot count as a successful demonstration of a later injected hazard.

## Contents

- [Calibration and raw measurements](#calibration-and-raw-measurements)
- [Index verification and uncertainty](#index-verification-and-uncertainty)
- [Map a registered red and near-infrared pair](#map-a-registered-red-and-near-infrared-pair)
- [Route, timing and field support](#route-timing-and-field-support)
- [Explicit livestock observations](#explicit-livestock-observations)
- [Find canopy changes for pest scouting](#find-canopy-changes-for-pest-scouting)
- [Review overlapping thermal pasture images](#review-overlapping-thermal-pasture-images)
- [Evidence, export and remaining acceptance](#evidence-export-and-remaining-acceptance)
- [Review canopy temperatures before a field walk](#review-canopy-temperatures-before-a-field-walk)
- [Grower coverage exercise](#grower-coverage-exercise)

## Calibration and raw measurements

Visible RGBA is a separate image. Red and NIR are unsigned 16-bit numeric bands on an explicitly
registered optical grid, with wavelength, bandwidth, calibration, capture/exposure/gain and
irradiance records. They are never inferred from visible colours. The default lens, common optical
grid, panels, irradiance, scene and sensor response are synthetic, not a physical Pi calibration.

The `micasense-v1` numerical model follows the published
[MicaSense radiometric model](https://support.micasense.com/hc/en-us/articles/115000351194-Radiometric-Calibration-Model-for-MicaSense-Sensors).
It normalizes DN and black level by 65536, applies radial vignette and row response, then exposure,
gain and radiometric coefficients to obtain spectral radiance in W/m²/sr/nm. A raw coordinate
belongs to its calibration grid; silently moving or rescaling a crop invalidates that relationship.
`agricultureRadiance` also permits scalar verification on the original larger sensor grid. The
bounded frame processor supports at most 65,536 pixels and does not implement TIFF/XMP ingestion
or a measured crop/registration adapter.

Each band retains unsaturated raw panel pixel samples, exposure/gain, certificate label, reference
reflectance/uncertainty, irradiance and epoch. The most recent earlier panel must be within its age
budget. As described by the
[MicaSense panel workflow](https://support.micasense.com/hc/en-us/articles/115000765514-Use-of-Calibrated-Reflectance-Panels-For-MicaSense-Data),
mean corrected panel radiance provides a per-band reflectance factor. Here scene radiance is
multiplied by panel reflectance/panel radiance and by panel irradiance/scene irradiance. Stale or
future irradiance, missing panels, wrong band identities, incompatible grids, bad denominators and
excessive registration or synchronization error reject the frame. A certificate ID is a declaration,
not verification that a panel has been measured.

Individual saturated, below-black or impossible-reflectance pixels remain masked. A near-zero
index denominator produces nodata. The processor never turns those cases into an apparently good
zero index. Admission requires at least half the pixels to remain valid. Mask counts and invalid
reasons are retained.

## Index verification and uncertainty

The index is `(NIR - red) / (NIR + red)` using calibrated reflectance, consistent with the
[USGS NDVI definition](https://www.usgs.gov/landsat-missions/landsat-normalized-difference-vegetation-index).
A fixed -1..1 display scale is used; grey is nodata. Colours are not crop-health classifications.
Conditional interval bounds include declared radiance, irradiance and panel-reflectance uncertainty
and DN quantization. They do not establish sensor accuracy, registration accuracy or agronomic
confidence. More uncertain pose and mixed vegetation/soil/materials remain separate limitations.

An independently evaluated extract from pinned official MicaSense red/NIR panel images verifies
per-pixel radiance, per-band reference-panel correction and the ratio of the resulting ROI means.
The fixture retains raw DN, original coordinates/metadata, upstream image/source SHA-256 hashes,
MIT notice, expected results and method. See
[the reference fixture](https://github.com/stacksjs/drone/blob/main/tests/fixtures/agriculture/README.md). Those different ROIs observe
reference-panel material; they are not registered crop pixels and cannot prove a vegetation map.
Separately worked synthetic landmarks and actual owned-runtime images test map projection and
illumination correction. These distinct checks do not prove physical field accuracy.

NDVI alone does not identify disease, water stress, yield, species, feed requirements or an
application prescription. No autonomous spraying or animal identity inference is performed.
Agronomic interpretation needs appropriate ground measurements, crop/season context and qualified
field validation.

## Map a registered red and near-infrared pair

Use this offline path when a survey provider has already registered both
bands on one grid and supplied comparable linear values. Ask for the
calibration record, common scale, no-data definition and registration
checks. Ordinary RGB imagery cannot supply the near-infrared band.

```sh
umask 077
trial=$(mktemp -d)
./buddy agriculture:index examples/index-map/input.json "$trial/map"
```

Open `index.tif` in a GIS. It contains a single Float32 NDVI band.
`preview.png` uses the same fixed colour scale as the agriculture view.
Grey pixels are unknown. The manifest reports support, extrema and
the mean of observed pixels across the rectangle, including background.
Keep the input files with the receipt. Input declarations and hashes
cannot verify calibration, registration, ownership or the field boundary.

- Follow [input.json](../examples/index-map/input.json). Use a private
  folder containing the metadata and two headerless files `red.f32`
  and `nir.f32`. Each has width times height little-endian Float32
  values in row order starting at the north-west. Hash each file
  separately with SHA-256. Use a single negative no-data value.
- Supply WGS84 UTM, the north-west outer corner in metres and a square
  pixel size from 0.001 to 100 metres. Each side is limited to 16,384
  pixels and the rectangle to eight million pixels. Label evidence
  `synthetic`, `benchmark` or `field`. Retain the same visit ID for
  the source and derived map.
- Exit 0 means complete support. Exit 2 preserves gaps as NaN where
  either band lacks data or the sum is at most 1e-10. Exit 1 covers
  invalid input, no usable pixels or publication failure. Unexpected
  negatives, infinities, NaNs and digest mismatches reject the pair.

### Inspect the map in scouting blocks

Choose how many pixels to group along each side. For a 2 m block on
a 0.02 m grid use `--blocks 100`. On the small synthetic 0.5 m grid,
try 2 pixels for a 1 m block.

```sh
trial=$(mktemp -d)
./buddy agriculture:index examples/index-map/input.json "$trial/scouting" --blocks 2
```

Open `blocks.svg` directly in a browser. Hover over a block or use Tab
to read its ID, UTM bounds and coverage. Green indicates a higher mean
within this image. Brown indicates a lower mean. Each map uses its own
range. Compare numbers across visits only with aligned grids and comparable
measurements. Hatched blocks have partial coverage and dark blocks have
none. Both withhold the mean. Inspect the original image for soil, paths,
field edges and missing data before choosing sites for a walk.

Open `blocks.geojson` with `index.tif` in a GIS. Each polygon includes the
visit and metadata digest, zero-based row and column from the north-west,
declared UTM bounds, observed and unknown pixel counts and areas in m².
The mean uses the exported Float32 values and requires every pixel in
the block. The last row and column stop at the raster boundary. These
blocks partition the image rectangle. They cannot identify a crop, a
cause of stress or a treatment. Keep precise locations private.

The option takes an integer from 1 to 16,384. The export permits at most
10,000 blocks and 262,144 polygon vertices. Choose larger blocks for
larger images. Without this option the original map files are unchanged.

### Reproduce the FIELDimageR benchmark

The [FIELDimageR multispectral example](https://github.com/OpenDroneMap/FIELDimageR/blob/38e5fc15067fe5bcf30634151784aa725cd5da86/README.md#L1049-L1076)
uses red band 1 and NIR band 5. Download its
[EX1_5Band.tif](https://drive.google.com/open?id=1vYb3l41yHgzBiscXm_va8HInQsJR1d5Y)
to a fresh private directory. With libtiff's `tiffcp` available, run
`bun scripts/benchmark-fieldimager.ts /path/to/directory` from the checkout.
The benchmark pins the original and decoded plane hashes. It uses the
full uncropped raster without the tutorial's soil masking and rotation.
It assumes comparable band scales solely to exercise the arithmetic.

The 1,492 by 4,231 grid at 2 cm in EPSG:32616 yielded 6,233,774 values.
Of 78,878 gaps, 18,067 lacked red alone, 6,552 lacked NIR alone and
54,259 lacked both. The benchmark reads back the exported GeoTIFF,
checks every missing location and compares every supported pixel
with `2 / (1 + red / nir) - 1`. Maximum absolute difference was below
3e-8. At 100 pixels per side, 632 of 645 blocks were complete, 10 were
partial and three had no valid pairs. A separate pass over the two source
bands checks every block count and mean. The south-east block contains
92 by 31 pixels. This checks the software calculation on field imagery. It cannot
establish the sensor's reflectance accuracy, crop health, irrigation
need, harvest timing or agreement with an independent farm survey.

### Compare the same pixels across two visits

Use **current minus baseline** to check how the vegetation index changed
where both surveys have readings. Keep each visit's metadata and two
bands in its own directory. Check the dates, registration, crop stage,
weather, shadows, band definitions and calibration records first.
The operator supplies the order. The app cannot verify those conditions.

```sh
./buddy agriculture:index later/input.json "$trial/change" --baseline earlier/input.json --blocks 10
```

Use distinct visit IDs and matching evidence types. The command checks
both sets of hashes and requires identical dimensions, CRS, origin and
pixel spacing. It refuses duplicate pairs of band files, even if renamed.
It never shifts or resamples an image. For rectangular pixels declare
`paired-index-f32le-v2`, with `pitchM` for column spacing and an additional
`rowPitchM` for row spacing, both in metres from 0.001 to 100. The v1
format continues to use one value for both axes.

* `change.tif` stores signed Float32 differences from -2 to 2. A missing
  or unusable reading on either date yields NaN. In `preview.png`, brown
  indicates a fall, green a rise and dark grey a gap. Colours saturate at
  a magnitude of 0.5. Use the TIFF for numeric values.
* The `external-ndvi-change-v1` manifest binds both metadata files.
  `baselineMean`, `currentMean` and `mean` use only paired pixels. The last
  is the mean of exported changes. Check `baselineOnly`, `currentOnly`
  and `neither` before interpreting how much of the rectangle was seen.
  Exit 2 preserves a partial comparison. Zero common pixels gives exit 1
  with no map. A partial comparison cannot establish a field-wide trend.
* With `--blocks`, the GeoJSON mean is the change over a complete block.
  Hover or focus a block in `blocks.svg` to read it. The block scale
  centres on zero and spans the largest absolute complete-block mean.
  Revisit gaps and inspect both changed and stable areas on foot.
  This comparison cannot identify a pest, quantify water demand or
  determine harvest readiness.

### Reproduce the satellite comparison

The [eo-learn TestEOPatch](https://github.com/sentinel-hub/eo-learn/tree/16dfd957402e0d11de5689fd351322054f955d5a/example_data/TestEOPatch)
contains Sentinel-2 L1C imagery and reference NDVI. Use a fresh private
directory. The [benchmark](../scripts/benchmark-index-change.ts) checks
the five file hashes before reading any array. It uses bands B04 and B08,
the supplied validity mask and the original UTM rectangle.

```sh
trial=$(mktemp -d)
url=https://raw.githubusercontent.com/sentinel-hub/eo-learn/16dfd957402e0d11de5689fd351322054f955d5a/example_data/TestEOPatch
for file in bbox.geojson timestamps.json mask/IS_VALID.npy data/NDVI.npy data/BANDS-S2-L1C.npy; do
  curl -fsSL "$url/$file" -o "$trial/${file##*/}" || exit 1
done
bun scripts/benchmark-index-change.ts "$trial" "$trial/buddy"
```

Across 68 acquisitions, 35 adjacent pairs shared valid pixels and 32
had none. The maximum absolute error against differences of the published
index was below 0.00000024 across 259,060 paired pixels. These values come
from the same imagery and test arithmetic and coverage handling only.

Open `pair-58/blocks.svg` for 23 to 28 September 2017. Subtracting the
two separately observed averages gives +0.05643. On the 1,766 common
pixels out of 10,100, the mean fell from 0.48894 to 0.46763, a change of
-0.02132. Only nine of 110 blocks had complete support. This was the one
sign reversal among the 35 comparable pairs. The source is satellite
imagery and supplies no independent farmer observations.

## Route, timing and field support

`createAgriculturePlan` reuses the polygon/hole-aware survey planner, explicit LOCAL_NED origin,
calibrated nadir lens, flat/sloped terrain plane, endurance and owned quad mission limits.
Parcels have nonoverlapping interiors and are clipped to the surveyed field and holes. Give each one
either `boundsM`, a rectangle as `[northMin, eastMin, northMax, eastMax]`, or `polygonM`, a list of 3
to 64 `[north, east]` corners for any other shape:

```json
{ "id": "corner", "name": "Corner by the lane", "polygonM": [[-0.8, -0.8], [0.8, -0.8], [-0.8, 0.8]] }
```

Corners may run in either direction and the shape may be concave. Do not repeat the first corner at
the end. Crossing edges, a repeated corner, an overlap with another parcel and a polygon entirely
outside the field are refused. A parcel is one piece without holes of its own; field holes are removed
from it. Each cell's share of a parcel is clipped exactly, so a diagonal edge splits a cell by area.
An animal pixel on a shared edge is reported in both parcels.

A shared generic modeled shutter delivers the complete raw-band and visible frame in one scoped
ACK. Existing visible/thermal camera interfaces retain their original shape. Agriculture admission
checks session, sequence, reference, issue/capture/ACK epochs and raw-band synchronization before a
visible survey capture becomes available. An uncertain outcome is never retried. Camera truth is
used only to form sensor pixels; metadata and processing use the estimator's qualified capture pose.
Opaque modeled animals select the same material in all optical bands and the separate visible view.
They do not create operator observations automatically.

`processAgriculture` caches calibrated source images, projects grid centres through estimated
capture pose and calibrated optics, and chooses a qualified nearest-view source pixel. It retains
uncovered, masked and zero-area cells instead of filling them with invented observations. Field,
hole, cell and parcel support areas use exact polygon clipping. Grid edges are truncated to the
field bounding box. The reported areas weight grid-centre samples; they do not assert that every
point within a cell was measured. The result is a sampling layer, not image reconstruction or a
seam-corrected orthomosaic. RTK, PPK and surveyed ground control remain unavailable.

Transient irradiance loss, band skew, saturation, lost/wrong shutter ACK, position loss, RC override
and operator abort are exercised. Good data returning cannot re-engage a latched failure. Every
terminal fixture revokes modeled outputs. Abort at height releases modeled thrust and is not a
controlled emergency landing.

## Explicit livestock observations

In the offline agriculture workspace, run the nominal route and select
`photo-0016`. Tap the source image or enter zero-based coordinates. The white
ring shows the proposed pixel. For practice, use x 60 and y 33. Enter a
fictional label, observer and note, then choose **Record selected animal**.
A gold ring marks the recorded location on that capture. Change photos and
return to compare the gold ring with the new proposal at the centre.
Tapping alone never saves an observation. These session marks clear on a
new run or reload. Use the command below for a retained declaration.

`createLivestockObservation` requires an animal label, source capture, integer pixel, observer,
canonical UTC timestamp and note. It projects that pixel centre using estimated pose, requires a
field/parcel association, and binds original visible/raw bytes, calibration and capture metadata
with SHA-256. Identity and physical animal presence remain unverified. The label is an explicit
operator declaration, not an automatic detection, identification or continuity claim. Changing the
workspace capture clears an unsubmitted selection; retained records remain tied to their original
capture. No target switching or automatic reacquisition is introduced.

```sh
./buddy agriculture:observe /tmp/new-field-visit/recording.json \
  --id observation-one --animal selected-animal --capture photo-0016 \
  --x 48 --y 36 --observer operator-one --observed-at 2026-10-18T12:00:00.000Z \
  --note 'Explicit selected-animal declaration; identity unverified' \
  --output /tmp/new-field-observation
```

The pixel must actually project inside the field and parcel. Use the source imagery and retained
geometry to make that explicit selection. `--observations` validates and retains an existing array
when adding another declaration. `agriculture:process --observations <path>` also validates and retains
those declarations when reprocessing a recording; output is always a new private dataset. Workspace observations
remain in the analysis session; the CLI retains them on disk.

## Find canopy changes for pest scouting

[The pest monitoring plan](https://github.com/theopenfarm/openfarm.ing/issues/9)
starts with anomalies on a repeated route. The offline `farming:pests`
command locates unusually large losses of green cover in registered
visible images. Use the map to plan ground checks. A loss can also follow
harvest, weather damage, changes in illumination or a shift in registration.
This method cannot identify a pest, establish an economic threshold or
authorize treatment.

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:pests examples/pests/route.json examples/pests/history.json 1796518500000 "$trial/survey"
./buddy farming:worksheet "$trial/survey/survey.csv" "$trial/checks.csv"
./buddy farming:pests examples/pests/route.json examples/pests/history.json 1796518500000 "$trial/reviewed" --review examples/pests/review.json
```

A history holds one green vote per cell and no photos. A narrow loss can
fall between samples without leaving a trace in it. The report, map and
command output therefore say `not-checked-without-images`. Use
[registered images](mapping.md) to have that checked.

The synthetic history uses one baseline and two revisits. Open
`inspection.svg` to see the total flagged area grow from 4 to 10 m².
The larger patch grows from 3 to 8 m² and crosses the example's six-cell
alert threshold. The smaller one grows from 1 to 2 m². Only the first
has a gold ring. A white ring marks an actual flagged cell near each
patch centre. In the reviewed bundle, the scout chose to inspect the
larger patch. The alert remains in the history, with zero pending reviews.

The compiled CLI accepts the same arguments with `drone` replacing
`./buddy`. Use a new directory under a trusted private parent at each step.
Retain its manifest digest separately. Each bundle preserves the original
inputs, a machine-readable timeline, an SVG of the last two revisits and
a survey of the latest grid. Exit 0 means the latest screen has full
support without ambiguous links. Exit 2 preserves partial results. Exit 1
means invalid inputs or failed publication.

### Check how weeds affect the green signal

In 199 of 201 cotton-field images, at least one pixel labelled as weed
counted as green at the [example threshold](../examples/pests/route.json)
of 35. Weed labels accounted for 1,062,854 of 78,989,357 green pixels
(1.35%) across the images. Inspect weeds as well as crops in flagged
and unflagged places. Increasing weed cover could mask crop loss.

| AgML mask | Counted as green | Below threshold | Clipped and excluded |
| --- | ---: | ---: | ---: |
| Weed (1, 2 or 3) | 1,062,854 | 8,210,968 | 10,164 |
| Other (0) | 77,926,503 | 97,265,577 | 765,534 |

These are raw pixel counts from one field. The other class includes
unlabelled background and cotton. Images may overlap, so these counts
cannot measure unique area. The benchmark exercises the pixel rule
before cell masking, registration and repeat-visit comparisons. It
provides no insect labels, pest accuracy estimate or grower assessment.
Keep the example threshold separate from a locally validated threshold.

The images come from Krestenitis et al. (2022),
[CoFly-WeedDB v1.0](https://doi.org/10.5281/zenodo.6697343),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
We grouped the three weed classes in the
[AgML distribution](https://huggingface.co/datasets/Project-AgML/CoFly-Weed-DB_weed_segmentation)
and calculated the table above. To reproduce with DuckDB CLI 2.0.1 on
the host, run from the repository root. The benchmark verifies the
Parquet SHA-256 and all 201 image and mask pairs before reporting.

```sh
umask 077
sample=$(mktemp -d)
curl -fL 'https://huggingface.co/datasets/Project-AgML/CoFly-Weed-DB_weed_segmentation/resolve/28d3726be4a66489f04dc95163c67485b6e1cd89/data/train-00000-of-00001.parquet' -o "$sample/cofly.parquet"
bun scripts/benchmark-cofly.ts "$sample"
```

### Compare green cover with maize and weeds

We used all 26 images in the published WeedsGalore test split. Each
600 by 600 image has separate red, green and blue planes and a semantic
mask. We rounded each 16-bit channel to the nearest 8-bit value across
the full range, without adjusting contrast. The example route's existing
rule requires `2G - R - B >= 35`. A channel at 0 or 255 makes the pixel
unknown. We grouped the [reference labels](https://github.com/GFZ/weedsgalore/blob/main/src/datasets/weedsgalore/weedsgalore.py)
as background (0), maize (1) and weeds (2 through 5).

| Reference | Green | Below threshold | Unknown |
| --- | ---: | ---: | ---: |
| Background | 617,427 | 8,058,752 | 0 |
| Maize | 162,881 | 23,704 | 0 |
| Weeds | 338,350 | 158,886 | 0 |

For a second comparison we divided each image into 100 nonoverlapping
60 by 60 blocks. We sampled nine points per block at zero-based offsets
10, 30 and 50 on each axis. A clipped sample makes the whole block
unknown. Otherwise five or more green samples count as a green majority
for this comparison only. We then checked all 3,600 labels in each
such block. A majority requires more than 1,800 labels of one group.

| Date | Images | Green majority | Mostly maize | Mostly weeds | Neither |
| --- | ---: | ---: | ---: | ---: | ---: |
| 2023-05-25 | 8 | 3 | 0 | 0 | 3 |
| 2023-05-30 | 8 | 1 | 0 | 0 | 1 |
| 2023-06-06 | 8 | 15 | 0 | 4 | 11 |
| 2023-06-15 | 2 | 54 | 8 | 37 | 9 |
| Total | 26 | 73 | 8 | 41 | 24 |

Of 2,600 blocks, 2,527 fell below the majority threshold and none
were unknown. Of the 73 with a green majority, 32 contained no maize
labels at all. Those 32 overlap the last two columns. Two June 15
images account for 54 of the 73 blocks, so the pooled result depends
heavily on that flight. Use green cover to prompt a field inspection.
It cannot establish crop identity or justify watering or spraying.

The counts describe image pixels and blocks. We did not register
locations across dates, infer a change in cover or measure unique
ground area. This comparison does not validate reflectance calibration,
insect detection, treatment decisions or the workflow with growers.

The [dataset](https://doidata.gfz.de/weedsgalore_e_celikkan_2024/)
and [WeedsGalore paper](https://arxiv.org/abs/2502.13103) are by Ekin
Celikkan, Timo Kunzmann, Yertay Yeskaliyev, Sibylle Itzerott, Nadja
Klein and Martin Herold (2025). We derived the tables from the images
and masks under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
To reproduce from the repository root with the locked dependencies
and `unzip`, run the following commands. The script checks the archive
SHA-256 before reading the split and reports counts by date and overall.

```sh
trial=$(mktemp -d)
curl -fL https://doidata.gfz.de/weedsgalore_e_celikkan_2024/weedsgalore-dataset.zip -o "$trial/source.zip"
bun scripts/benchmark-weedsgalore.ts "$trial/source.zip" > "$trial/results.json"
cmp "$trial/results.json" resources/functions/drone/agriculture/demo-maize.json
```

### Require shared landmarks before scoring canopy loss

For [registered photographs](mapping.md#register-photographs-of-a-flat-field),
agree on the number of distinct shared survey locations and acceptable
horizontal shift before collecting images. Add a top-level field to the
route JSON before hashing it for the campaign. These values exercise the
synthetic example and have no field qualification.

```json
"repeatChecks": { "minLocations": 6, "maxShiftMm": 20 }
```

Use integer counts from 1 to 8192 and a nonnegative integer shift in
millimetres strictly below half a cell. The nested limit concerns fixed
landmarks. The separate top-level `maxShiftMm` concerns patch movement.
Omitting `repeatChecks` retains the original per-photo screening rules.

Run `mapping:register` and then `farming:scout` with its manifest digest.
For each revisit the scout compares the same surveyed locations against
both the baseline and the preceding visit. Each pair must meet the count
and every observed shift must fit the limit. Overlapping photos can add
measurements at one location but cannot increase its count. See
[`mapping:verify --checkpoints`](mapping.md#compare-the-same-landmarks-across-visits)
for the measurements. The indices refer to campaign array order.

An affected visit has unknown predictions across the grid. Its map remains
available for inspection. No patch or alert can bridge the missing evidence.
Read `alignment.checks` in the CLI output for the latest visit and each
timeline entry in `report.json` for earlier visits. Reasons include
`insufficient-landmarks` and `landmark-shift`. A history alone through
`farming:pests` gives `replay-required` for these routes. A withheld latest
visit exits 2. Retain the original receipt and investigate the underlying
marks before interpreting crop changes. Even close agreement cannot
exclude a common survey error or verify pest presence.

#### Limit scoring to cells near shared landmarks

When the shared marks cluster in one part of the field, the count and
shift alone say little about the rest. Set an optional maximum distance
from the surveyed landmark before hashing the route. Choose this limit
with the surveyor for the field and imaging method.

```json
"repeatChecks": { "minLocations": 6, "maxShiftMm": 20, "maxDistanceMm": 3500 }
```

The integer limit is in millimetres, from 1 to 10000000. Each comparison
requires a shared landmark within that distance of **all four corners**
of the cell. Four different marks near four corners cannot satisfy this
rule together. At the exact distance the corner qualifies. The baseline
and previous visit comparisons may use different shared marks. Both
comparisons must cover the cell.

With the example six marks and 3.5 m radius, the photos cover the
entire 12 by 8 grid. Only 87 cells meet the distance rule. The other
nine remain unknown, including cell 95. The CLI exits 2 for partial
coverage. This radius is a synthetic exercise value. Proximity alone
cannot establish local accuracy or correct a common survey offset.

Read each pair's `withinReach` in `mapping:verify --checkpoints`. Each
character corresponds to a cell, starting at the north-west and reading
west to east by row. A 1 indicates support and a 0 indicates a gap.
In the scouting report, `alignment.passed` covers the count and shift
checks. When these pass, `alignment.withinReach` gives the intersection
and `alignment.outsideReach` counts excluded cells. Image gaps can reduce
support further. Cells outside the limit contribute neither to the loss
statistics nor to alerts. If fewer than `minComparable` cells remain,
the whole prediction layer is unknown. Original images and mapped
pixels stay available for review. Without the distance setting, only
the existing count and shift rules apply to repeat landmarks.

### Image and timing contract

1. Freeze the [route](../examples/pests/route.json), crop stage, season
   baseline, sampling geometry and thresholds before evaluating outcomes.
   Use source `synthetic`, `benchmark` or `field`. Opaque IDs start with a
   lowercase letter and contain up to 64 lowercase letters, digits or
   hyphens. Use integer Unix milliseconds and WGS84 UTM millimetres.
   The outer north-west corner anchors a square-cell grid. Columns go east
   and rows go south. Cell numbers start at zero in row-major order.
2. Register every visit on that same grid upstream. Keep the original
   photographs, calibration and alignment records privately. For each
   cell use `samplesPerSide` by `samplesPerSide` pixels. Encode the entire
   image in row-major order, interleaving four unsigned bytes per pixel
   (red, green, blue, validity). Validity is 1 for usable and 0 for
   masked. Use standard padded Base64. Any masked pixel or channel at
   0 or 255 makes the whole cell unknown. Combined baseline and revisit
   registration error must be below half a cell, and the calibration ID
   must match. The program cannot verify these operator declarations.
3. Follow the [history format](../examples/pests/history.json). Hash the
   exact route file and decoded pixels with SHA-256, using lowercase hex.
   Each visit digest hashes the UTF-8 bytes of the compact array below.

   ```ts
   JSON.stringify([routeSha256, sequence, visitId, captureId, capturedAtMs,
     calibrationId, registrationId, errorMm, pixelSha256])
   ```

4. Start with sequence zero. Include one or more later visits in increasing
   order. Exact duplicates are ignored. Conflicting IDs, out-of-order records
   and future dates fail. Sequence gaps and excessive time gaps reset
   continuity. An expired baseline prevents comparison. A stale latest
   visit leaves the historical map for review, suppresses active alerts
   and marks every worksheet prediction unknown. Limits are 16 MiB per
   input, 64 records, 10,000 cells, 500,000 pixels per image and 65,536
   cells across the history.

### From pixels to a field walk

The [green-cover literature](https://mdpi-res.com/d_attachment/remotesensing/remotesensing-08-00474/article_deploy/remotesensing-08-00474.pdf?version=1466676690) discusses
colour-index segmentation. This profile uses `2 * green - red - blue`
on byte values with a declared minimum. It counts green pixels per cell
and subtracts the current count from the baseline. Both the minimum loss
as a fraction of all samples (`minLossBp` in basis points) and the minimum
population z score over comparable cells (`minZ100` in hundredths) must
be met. Too few comparable cells or zero variance makes the visit unknown.
Uniform field-wide declines therefore need a separate assessment.

An expanding loss can also stop standing out before it covers the
whole field. With the example threshold of 1.5 and 96 usable cells,
29 cells losing all green cover stand out against 67 unchanged cells.
If one more cell loses cover, all 30 fall below the relative threshold.
The map shows them in grey and the visit becomes partial. The report
lists their zero-based cell numbers in `belowRelativeThreshold` on that
visit. These cells meet the absolute loss threshold and remain unknown
in the blind comparison. Keep them in the field walk even if the area
alert disappears. A missing alert cannot establish recovery.

Each patch is a four-connected group of flagged cells. Its closed UTM
rectangle rings exactly tile the patch, including around holes. One-to-one
overlap must meet the declared intersection-over-union minimum in basis
points and the centroid shift limit. Splits, merges, changed coverage,
occlusion and weak matches break continuity. The tracker never selects
an arbitrary successor. A new patch already above threshold has no
observed crossing. An established patch crossing from below opens one
local alert. It persists until recovery or lost continuity. A later
recrossing has a different ID. Replaying the same history preserves alert
IDs. No notification is sent.

For each decision in the optional [review file](../examples/pests/review.json),
copy the alert ID from the report, assign a unique review ID and record
the reviewer, time and `inspect`, `dismiss` or `defer`. Review records
are declarations. Keep the [independent scout](open-farming.md#compare-scouting-samples-with-ground-checks)
blind to predictions. Provide the grid key, sample flagged and unflagged
places and retain pest, damage, count and crop stage separately. A clear
cell means only that the anomaly rule did not fire.

## Review overlapping thermal pasture images

Use `farming:herd` to locate warm patches on a registered block grid and
prioritize ground checks. Supply an optional short history to compare
successive heat signatures. [Research on aerial cattle counts](https://pubmed.ncbi.nlm.nih.gov/32290316/)
identifies clustering, background contrast and overlap as practical problems.
Our threshold and area filter is an unvalidated screening method. Warm soil
may resemble an animal, a cluster may have the area of one animal, and a
cool or hidden animal can go undetected. Never infer health, identity or a
missing animal from this report.

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$trial/complete"
./buddy farming:herd examples/herd/block.json examples/herd/occluded.json 1796631300000 "$trial/occluded"
```

Open each private `inspection.svg` and `report.json`. Both examples have
two 20 by 20 views sharing 160 cells. The first shows five candidate heat
signatures and exits 0. The second exits 2 with two candidates, a 13-cell
cluster and a partial patch beside 18 masked cells. The missing support
prevents a count comparison. Exit 1 means invalid input or failed delivery.
The standalone command uses `drone` in place of `./buddy`. Keep the printed
manifest digest separately from the new bundle, which includes both original
inputs. Use an operator-controlled private parent for the output directory.

Open copies of `coverage.tif` and `locations.geojson` together in an
offline GIS. The raster shows the same classes as the SVG. Label points
by `label`. Each location uses the warm cell nearest the patch centroid,
with ties resolved in row order. Check `status` and `reason` before
interpreting a point. The time interval spans the contributing captures
including clock errors. The markers describe past observations. They
cannot tell you where an animal is now.

### Compare a simultaneous independent count

Use a second observer with a synchronized, georeferenced view of the
whole block. Agree on a location tolerance before looking at the heat
patches. Keep the observer blind to the thermal results. Record every
animal centre once, even if it lies on a cool patch. A walk later in
the day cannot establish simultaneous positions. If visibility is
incomplete, mark `fullBlock` false.

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$trial/audit" --reference examples/herd/reference.json
```

The [synthetic reference](../examples/herd/reference.json) and thermal
screen both count five. Only four positions agree. Patch 5 has no animal
near it, and point E (`point-e`) has no corresponding patch. The example
therefore reports one false positive, one miss, precision 4/5 and recall
4/5. The example demonstrates a counting error. It does not estimate
performance on a real herd.

1. Keep exact block and patrol bytes. Use `shasum -a 256` on each file
   to fill `blockSha256` and `visitSha256`. The comparison uses the
   latest patrol only. A history cannot add animals to this count.
2. Use an opaque observer ID and distinct point IDs local to this
   snapshot. Set `independent` true only for an independent count.
   Enter `headCount` and the same number of unique point locations in
   the block's UTM coordinates, in integer millimetres. This is the
   count seen by the observer, independent of the expected roster.
3. Give `observedAtMs` in Unix milliseconds, the clock error bound
   in milliseconds, the position error bound in millimetres, and the
   agreed `toleranceMm`. The tolerance and observer position bound are
   limited to 10 m. Record actual follow-up time in `followUpSeconds`.
   Each input is limited to 8 MiB and matching to 4,194,304 pairs.
4. Compare `reference.geojson` with `locations.geojson` offline. Match
   labels to `comparison.checks` in `report.json`. Distances use patch
   centroids, which can differ from the inspection markers. Preserve
   the complete private bundle and a separate manifest digest.

Each reference point includes the reference digest, comparison status,
combined position and motion bound, and agreed tolerance. A scored match
includes its heat label and centroid separation in `distanceMm`.
`minDistanceMm` and `maxDistanceMm` expand that distance by `boundMm`,
clamp the lower end at zero and round outwards to whole millimetres.
The original unrounded distances decide matches. The interval describes
separation under the declared bounds, not the animal’s location accuracy.
When scores are withheld, every reference point is `unscored` with null
label and distances. Look at `comparisonStatus` and the private report
to investigate. A missed mark also has null distances.

The report adds the observer and maximum thermal registration bounds
to the motion allowance for the combined observation interval. A match
requires exactly one possible counterpart on **both** sides and the
entire distance interval within tolerance. A location with no possible
counterpart is unmatched. Neither ties nor uncertain distances are
resolved by choosing the nearest animal. The bounds exclude animal
shape, centroid bias and undeclared calibration error.

Exit 2 means partial evidence, excessive skew, excessive position
uncertainty or ambiguous matching. A blocked comparison has null scores.
When only history is incomplete, the latest complete snapshot can still
be compared, while the overall command reports partial status. Malformed
or misbound input exits 1. Exit 0 means the comparison ran, including
when it found errors. Empty denominators produce null metrics.
Observer independence and physical animal identity remain unverified.

### Count animals in one JPEG

Open `/herd` on localhost or HTTPS. Once loaded, the page can work offline.
Choose **Count in a single JPEG instead**. Use **Enlarge** and scroll to
inspect small animals. Tap each visible centre once. Undo corrects the
last mark. For an earlier correction, choose **Edit mark** and tap the
mark. The white ring identifies the selected point. **Next nearby**
cycles through other marks within 22 screen pixels of the tap, closest
first. Enlarge to separate them. Choose **Move mark** and tap the new
centre, **Remove mark**, or **Cancel edit**. A move keeps the mark in
its original place in the list. It cannot replace a second mark. The same
controls work for registered reference photographs. Starting an edit
retires the prepared download. Prepare the count again before saving.

Enter an observer code, follow-up time and visibility, then
choose **Prepare count** and **Download marks** before leaving the page.
Keep the original private. It may contain location metadata.

To resume, select the original JPEG and `herd-photo-marks.json` together.
Reconfirm the review details. The marks use the SHA-256 of the entire
file, including camera padding. Re-encoding or editing metadata changes
that hash. Use a browser-decodable 8-bit baseline or progressive JPEG
up to 16 MiB, 32 million pixels and 16,384 pixels per side.
Both screens report the exact byte count above 16,777,216 bytes.
Keep the original and record the photo as unassessed. A rejected image
cannot support a count of zero. Check file sizes from the intended camera
before scheduling a review.

`herd-photo-pixels-v1` records up to 2,000 distinct pixel positions in
the displayed orientation after EXIF rotation. The top left pixel is
(0, 0), x increases right and y increases down. Visibility describes
only the photo. Counts are manual. They establish neither animal identity
nor pasture coverage. These points have no ground coordinates and cannot
serve as registered thermal references.

### Compare two counts privately

After the walkthrough, agree on a maximum centre distance in displayed
pixels before either person starts the photo exercise. Zero requires
identical pixels. Use separate sessions, distinct observer codes and
the exact same JPEG. Save each return in a separate folder. Both
downloads have the same name.

On the observer device open **Compare two pasture counts** at the bottom
of `/trial`. Select the JPEG and both JSON files, enter the agreed
distance and choose **Compare counts**. Green rings show A and larger
gold rings show B. A pair must be the only possible match on both sides
within the chosen distance, including the boundary. A mark alone has no
candidate. Every mark in a competing group stays ambiguous. **Next mark**
zooms to each unresolved position, first A then B. The white ring shows
the current mark. **Next pair** steps through isolated pairs in A’s
original order, even when every mark has a match. White rings show both
marks. Compare the one-based mark numbers, pixel distance and agreed
limit. The display rounds distance to two decimals after matching.
Switching lists starts at the first item. **Overview** restores the
full image. Keep the originals for follow-up.

A unique neighbour may still be a different animal. In the crowded
example below, shift every published centre horizontally by 64 pixels
toward the middle of the frame. At a 32 pixel limit the resulting 11
isolated pairs all connect different source rows. This scripted error
demonstrates why even paired marks need visual review.

**Download comparison** saves `herd-photo-comparison.json` with the three
file hashes, tolerance, visibility, pixel positions and zero-based pair
indices into the other count. It excludes image bytes. Keep the report
private. Distinct codes cannot prove independence. Both reviewers can
miss the same animal. Even complete agreement cannot verify herd size,
animal absence or detector performance.

The offline browser test uses two known points on a small fixture by
default. To repeat the cattle test, take three files from the Derval
set in [Drone images and their annotations of grazing cows by Adrien
Lebreton and Louise Helary](https://zenodo.org/records/11048412)
([CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)).
Copy `DJI_20230809151207_0038_V` with each of the following extensions
from `Cattle_drone_images/Derval/` into one private directory.

| Extension | Directory |
| --- | --- |
| .JPG | JPGImages/DJI_202308091507_014 |
| .xml | Pascal_VOC1.1/DJI_202308091507_014 |
| .txt | YOLO_1.1/DJI_202308091507_014/obj_train_data |

With the development server running, supply its local address and this directory.
For separate compiled workspaces set `DRONE_TEST_OBSERVER_URL` to the observer
address ending in `/trial` and pass the participant address below.

```sh
bun scripts/benchmark-herd-photo.ts http://localhost:3000 /private/path
```

The test verifies the file hashes, matches the two sets of annotations,
then clicks the 14 known centres on a phone-sized browser viewport.
It checks saved positions, rejection of a changed file and reopening
with the original. It also shifts one position in a scripted second count
and checks that both unmatched marks appear in the private review.
This measures coordinate handling only. Detection
accuracy and grower performance require separate trials.

For a crowded example from the same archive, copy
`DJI_20240322152911_0041_V.JPG` and the matching `.txt` file into a
private folder. Under `Cattle_drone_images/Other_farms` use the
`DJI_202403221522_071` subdirectory of `JPGImages` and `YOLO1.1`
respectively. Keep location metadata private.

```sh
bun scripts/benchmark-herd-photo.ts http://localhost:3000 /private/path --crowded
```

In the 375-pixel offline browser test, two deliberate mistakes preceded
89 correct locations. The test cycled between the neighbours, removed
one, rejected a move onto an occupied pixel and moved the first mark to
the remaining labelled centre. All 90 saved points on the 5280 × 3956
image were within one source pixel of their published centres. This
checks manual editing and export against known positions. The script
does not detect animals or measure independent observer agreement.

### Reserve entire farms before evaluating a cattle detector

Agree on the evaluation with the grower before selecting a model. Record
the camera, conditions, review time, acceptable misses, extra suggestions
on empty images and maximum delay in a private protocol. Keep labels
separate. Reserve whole farms for testing, including all flights and
empty pasture images. Use stable aliases and original JPEG hashes. Keep
re-encodings, adjacent frames and derived crops with the original farm.

Try the [synthetic inventory](../examples/herd/split.csv) and
[protocol](../examples/herd/split-protocol.txt) first. Run from the repo
root or substitute `./drone` in a new standalone build.

```sh
./buddy farming:herd-split examples/herd/split.csv
```

The CSV starts with `cattle-split-v1,source,photoCount,protocolSha256`.
Use synthetic, benchmark or field as source. The protocol digest covers
the exact protocol file bytes. Check it independently against the agreed
document. Each subsequent row is
`group,farm,flight,photoSha256,width,height`. Include train, tune and
test groups, at most 8192 photos overall and at most 256 test photos.
Use globally unique flight aliases, shared by all photos from one flight.
Use `unknown` for unresolved farms or flights. Do not assign a different
farm alias to each flight to make the groups look independent.

Exit 2 identifies unresolved origins, repeated photo hashes, shared farms
or flight conflicts. Exit 1 means the input or retained evidence could
not be used. Stop in either case. Exit 0 only checks the declared list.
It cannot detect undisclosed training data, renamed farms, recoded images
or prior access to labels. Save the inventory digest outside the working
directory before training. Freeze the test predictions before opening labels.

```sh
./buddy farming:herd-split examples/herd/split.csv \
  --inventory-sha256 "$inventoryDigest" --predictions examples/herd/predictions.csv
```

Keep the returned `predictionsSha256` separately. After both returns are
locked, use these retained digests, never values regenerated from changed
files. Every test photo must be present with its original farm, flight
and dimensions. No training or tuning frames may enter the score.

```sh
./buddy farming:herd-split examples/herd/split.csv \
  --inventory-sha256 "$inventoryDigest" --predictions examples/herd/predictions.csv \
  --predictions-sha256 "$predictionsDigest" --labels examples/herd/labels.csv
```

An archived 52-photo review of the [French grazing cow dataset](https://zenodo.org/records/11048412)
found 11 distinct flight IDs. All three named farms occurred in both
tuning and test groups. Ten training photos came from a group of farms
without separate farm identities. This inventory fails the check even
though no flight ID crossed groups. Keep its results exploratory.

### Check original cattle photos before freezing the split

Use `cattle-split-v2` as the first header field for an audit of the actual
photos. The other columns and group rules stay the same as v1. Keep
`inventory.csv`, predictions and labels **outside** a private evidence
directory. Put only these files inside it.

- `protocol.txt` with the exact agreed bytes (1 byte to 8 MiB). Its SHA-256
  must equal the last field of the inventory header.
- One original JPEG per listed digest, named with its lowercase SHA-256
  followed by `.jpg`. Use byte-for-byte copies. The declared dimensions
  are those of the primary JPEG frame. The existing photo limits of
  16 MiB and 32 million pixels apply. Keep labels off the review device
  until predictions have been recorded.

Run the first check **before training** on the review computer. Retain
`inventorySha256` and `pixelsSha256` privately as `inventoryDigest` and
`pixelsDigest`. Stop if any command exits nonzero.

```sh
./buddy farming:herd-split inventory.csv --evidence originals
```

After inference, check every original again and freeze the prediction
file. Save the returned `predictionsSha256` as `predictionsDigest`.

```sh
./buddy farming:herd-split inventory.csv --evidence originals \
  --inventory-sha256 "$inventoryDigest" --pixels-sha256 "$pixelsDigest" \
  --predictions predictions.csv
```

After independent observations have been locked, add the labels.

```sh
./buddy farming:herd-split inventory.csv --evidence originals \
  --inventory-sha256 "$inventoryDigest" --pixels-sha256 "$pixelsDigest" \
  --predictions predictions.csv --predictions-sha256 "$predictionsDigest" \
  --labels labels.csv
```

Every run checks the original bytes and decodes the primary image with
ts-images. The pixel digest covers `cattle-rgba8-v1` followed by one row
per inventory entry in order, each line including the final one ending
in LF. Rows contain the original digest, width, height and SHA-256 of
the decoded RGBA8 bytes, comma separated. Keep the decoder version fixed.
This audit is separate from verifying the detector's own preprocessing.

`repeatedPixelFrames` counts copies beyond the first at the same
dimensions, even within a single group. Identical decoded frames with
different metadata produce `repeated-pixels` and exit 2 before scoring.
Malformed evidence, extra files, missing originals, changed digests
or failed decoding produce exit 1. Preserve the originals. A clean audit
cannot rule out recropped, rotated or recompressed copies, exposure to
other training data or an incorrectly declared farm. The v1 declaration
check cannot substitute for a v2 receipt.

### Agree on cattle review limits before opening labels

Use `cattle-split-v3` in the inventory for a per-farm comparison. V3 requires
the same original JPEGs, exact protocol digest and retained receipts as V2.
Agree with the grower on the detector, the sampling plan and limits before
scoring. Keep the protocol, receipts and returns private. The earlier V1
and V2 formats do not evaluate these limits.

Begin `originals/protocol.txt` with one comma-separated line in this order.
Use LF or CRLF and no spaces or quotes. Any following notes are covered by
the digest but omitted from the report.

1. `cattle-trial-v1`
2. Model SHA-256, preprocessing SHA-256 and merge policy SHA-256 as three
   separate lowercase hex fields, matching the prediction header.
3. Detector score threshold in millionths, from 0 through 1000000.
4. Minimum number of independent label boxes per farm, then minimum number
   of zero-label frames per farm. Both must be positive. Boxes are counted
   per image. The same animal can appear more than once.
5. Maximum centre miss rate and maximum IoU50 miss rate as two fields in
   millionths, each from 0 through 1000000.
6. Maximum average suggestions per zero-label frame in millionths, from
   0 through 128000000. For example, 250000 allows one suggestion across
   four such frames. This says nothing about unobserved pasture.

All numeric fields are unsigned decimal integers with no leading zeroes.
Method mismatches stop before labels are read. Record the returned method
and criteria with the inventory receipt. Follow the V2 sequence above.
After scoring, look at `trial.farms`. Each denominator comes from that farm
alone. Missing evidence gives a null rate and a sample shortfall. Equality
at a limit is allowed. The final command returns 2 with a scored report if
any farm misses a minimum or exceeds a maximum. Exit 0 with
`trial.withinLimits` true only covers these declared numerical checks.
Review extra suggestions on occupied frames, latency, reviewer time, rights
and the independence of the observations separately. The command cannot
verify which model actually ran, grower approval or physical animal counts.

#### Rehearse the comparison

From a source checkout, use a new output directory. The example generates
six synthetic JPEGs with rectangles and two simulated returns. The hashes
identify mock settings. No detector is run.

```sh
bun examples/herd/generate-trial.ts cattle-example
./buddy farming:herd-split cattle-example/inventory.csv --evidence cattle-example/originals
```

Retain `inventorySha256` and `pixelsSha256` as `inventoryDigest` and
`pixelsDigest` before continuing.

```sh
./buddy farming:herd-split cattle-example/inventory.csv --evidence cattle-example/originals \
  --inventory-sha256 "$inventoryDigest" --pixels-sha256 "$pixelsDigest" \
  --predictions cattle-example/predictions.csv
```

Retain `predictionsSha256` as `predictionsDigest` and then score.

```sh
./buddy farming:herd-split cattle-example/inventory.csv --evidence cattle-example/originals \
  --inventory-sha256 "$inventoryDigest" --pixels-sha256 "$pixelsDigest" \
  --predictions cattle-example/predictions.csv --predictions-sha256 "$predictionsDigest" \
  --labels cattle-example/labels.csv
```

Expect exit 2. North meets the example limits. In the occupied south
frame one suggestion and one label give zero count error but no location
match. In the other south frame one suggestion has no corresponding label.
Ask the reviewer to explain both failures before showing the scoring key.

### Score cattle boxes after independent review

Keep the grower count blind. Freeze the photo list and labels separately from
the suggestions. Use this offline command on the observer device after both
returns are locked. The shipped example is synthetic.

```sh
./buddy farming:herd-boxes examples/herd/labels.csv examples/herd/predictions.csv
```

In the north photo the first suggestion can match either label. Assigning it
to the second label leaves the first available for the other suggestion.
Both boxes meet exactly 50% overlap. In the south photo one suggestion has
no corresponding label. Inspect the original before drawing conclusions.

Use the two example CSVs as templates. Each is at most 8 MiB, with no quoted
fields. Use lower-case SHA-256 hex and short farm and flight codes beginning
with a lower-case letter, followed by lower-case letters, digits or hyphens
(up to 64 characters total).

- The header declares the role, source (synthetic, benchmark or field)
  and number of frames (1 to 256). Predictions also declare the hashes of
  model bytes, preprocessing specification and merge policy, then the score
  threshold in millionths. Keep the originals for audit. The command hashes
  both returns but cannot authenticate declarations or rerun the detector.
- Each frame starts with complete, farm, flight, original photo hash,
  width and height in pixels (2 to 16384), then box count (0 to 128).
  Only declare complete after checking decoding and coverage of every tile.
  Stop on interrupted or partial work. Never truncate or replace a missing
  result with a zero. The two lists must contain the same unique photos
  with identical metadata, in any order.
- Follow each frame immediately with its declared boxes, one per row.
  Use left, top, right and bottom edges in integer thousandths of a pixel,
  measured from the upper left of the original frame. Round once at export.
  Keep duplicates in the final predictions for scoring.
- Centre matching includes the label boundary. The separate iou50 score
  requires intersection area divided by union area of at least one half.
  Each score maximizes the number of one-to-one matches within a photo.
  Each predictionByLabel entry gives a zero-based suggestion index or null.
  Tied assignments can depend on row order. They do not establish identity.
- Count error is suggestions minus labels. A zero count error can hide
  location mistakes. Check both match scores, missed and extra boxes,
  suggestions on zero-label frames and mean absolute count error per farm.
  Undefined precision or recall stays null. Never sum overlapping frames
  to estimate unique animals or treat a blank return as proof of absence.

#### Find misses and competing suggestions in a photo

After both returns are locked, open `images` in the box comparison or
`comparison.images` in the split report. Match the photo digest first.
Inspect `centre.review` and `iou50.review` separately. Within each,
`labels` lists possible misses and `predictions` lists possible extras.
The zero-based `index` refers to the corresponding input frame.
Divide each `boxMilliPx` value by 1,000 for left, top, right and bottom
pixel edges from the upper left of the original image.

- **no-partner** means no box on the other side satisfies that metric.
  Every maximum matching leaves this box unmatched.
- **contested** means some maximum matchings leave the box unmatched
  and others use it. Review all the competing locations. Do not select
  one animal solely because of its place in the CSV.
- Boxes absent from the list have a match in every maximum matching.
  Their partner can still change. The lists describe possible locations,
  so use `missed` and `extra` for counts, never the lengths of the lists.

The check starts at unmatched boxes on each side of the assignment and
follows alternating candidate and assigned links. Swapping those links
can move the unmatched box without changing the score. A unit test
enumerates every assignment for 4,096 small scenes and compares both
sets of possible locations against the reported ones.

For example, a development replay on six previously examined Derval
photos from [Helary and Lebreton](https://zenodo.org/records/11048412),
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), had 16 labels
and seven suggestions. Six centres matched. In the 12-label frame, seven
labels had no possible partner and one further miss could fall on either
label 7 or 8. In the three-label frame, three suggestions still left
label 0 without a centre and suggestions 0 and 1 competed for one label.
This replay uses the original annotations converted to pixel edges and a
frozen detector return. It does not establish performance on a new farm.

### Reproduce a tiled cattle detection failure

Keep this research check separate from the blind count. These three
previously reviewed photographs cannot serve as an unseen acceptance set.
The general detector missed nine of thirteen annotations, including the
only animal in one image. **Do not use it to clear a pasture.**

Use the Derval flight DJI_202308091442_012 from Louise Helary and Adrien
Lebreton, Institut de l'Elevage, [Drone images and their annotations of
grazing cows](https://zenodo.org/records/11048412), [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/).
Keep the originals private. They may contain location metadata.
Place the following original JPEGs in one directory. Keep their Pascal
VOC XML labels away from inference.

| Filename | Published boxes | Final suggestions | Centre matches | IoU ≥ 0.50 matches |
| --- | ---: | ---: | ---: | ---: |
| DJI_20230809145607_0007_V.JPG | 1 | 0 | 0 | 0 |
| DJI_20230809145619_0021_V.JPG | 12 | 4 | 4 | 0 |
| DJI_20230809145641_0047_V.JPG | 0 | 0 | 0 | 0 |

The [benchmark](../scripts/benchmark-herd-tiles.ts) accepts only the
pinned inputs. Its separate assets directory needs `yolox_s.onnx` from
[YOLOX 0.1.1rc0](https://github.com/Megvii-BaseDetection/YOLOX/releases/tag/0.1.1rc0)
and three files from [onnxruntime-web 1.31.1](https://www.npmjs.com/package/onnxruntime-web/v/1.31.1)
under `dist`. Copy `ort.wasm.min.mjs`, `ort-wasm-simd-threaded.mjs` and
`ort-wasm-simd-threaded.wasm` without renaming. No assets are shipped.
The [YOLOX code licence](https://github.com/Megvii-BaseDetection/YOLOX/blob/main/LICENSE)
alone cannot establish rights for commercial weights or pretraining data.

```sh
bun scripts/benchmark-herd-tiles.ts "$assets" "$photos" > replay.json &&
  jq -ej '.predictionsCsv | strings' replay.json > predictions.csv
```

The local Stacks browser test checks original JPEG bytes and decoded RGBA
bytes. Browser decoding differences can reject a replay. Each 4000 × 3000
photo uses 48 overlapping 640 × 640 crops in row order. Preprocessing
uses unscaled planar BGR. The top class must be cow (COCO index 19) at
objectness times class probability ≥ 0.10. Suppression uses descending
score, then tile and detector order for ties, on original-image boxes
rounded to thousandths of a pixel. Discard a later proposal when its IoU
with a retained one exceeds 0.45. The second image produced 58 proposals
before suppression. No animal identity is inferred between photos.

The replay hashes the preprocessing bundle and runtime pins together.
The merge digest covers the compiled scanner including its suppression
policy. Each completed tile records its origin, proposal count and new
pixel area. Remaining tiles may overlap completed ones. `unknownPixels`
counts the area outside the union of completed crops. An interrupted
inference withholds the CSV and returns exit 2. Invalid data or a browser
failure can abort the whole run with exit 1. Only score a complete exit 0
return. Use the comparison command above with all cow labels, including
occluded animals, in XML order. Use `derval` and `dji-202308091442-012`
as identifiers and preserve the zero-label frame.

### Mark a registered reference photograph on a phone

Use this workflow when a second observer can count from an independent
visible image synchronized with the thermal patrol. Prepare the view and
freeze the tolerance before exposing any predictions. The [example
image](../examples/herd/view.png) is a synthetic illustration.

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$trial/issued" --view examples/herd/view.json
```

1. The coordinator keeps the command output and manifest private. Supply
   **only** `issued/blind/herd-sheet.json` and `issued/blind/view.png` to
   the observer. Check the picture itself for labels or other clues.
2. Open `/herd` on HTTPS or localhost before going offline. Select both
   files together. The browser checks the image digest locally. Tap
   each animal centre once. Use **Enlarge** and pan to inspect close
   animals. **Undo last** removes the latest mark.
3. Enter an opaque lowercase observer ID and actual follow-up seconds.
   Choose partial visibility when uncertain. Declare independence only
   if the review was blind. Choose **Prepare count**, then **Download
   marks** before refreshing or closing. Zero is a valid count.
   For a correction select both original files and the saved marks
   together. Reconfirm the review details. No automatic upload or
   persistent browser storage is involved.
4. Return `herd-marks.json` to the coordinator. Run the comparison with
   the original view. Substitute the downloaded path for the example
   marks below. Keep all original inputs private.

```sh
./buddy farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$trial/checked" --view examples/herd/view.json --reference examples/herd/marks.json
```

Open `checked/comparison.svg` privately in a browser after returning the
marks. It embeds the complete reference photograph. Keep this operator
file out of the blind packet. The timestamp is the assessment time.
Rings show thermal group centroids and crosses show the original selected
pixel centres. The comparison uses the rounded UTM coordinates in
`reference.json`. For an inspection on foot, use the warm inspection
cell in `locations.geojson`. A centroid can fall outside the warm region.

In the synthetic exercise, both counts are five but only four locations
match. The pink ring in the southeast has no corresponding mark and the
yellow cross in the southwest has no corresponding thermal group. These
are discrepancies to investigate. No animal is declared missing.
The footer gives the combined bound and tolerance. Hover over a matched
ring or cross to read its separation interval, or open the corresponding
point in `reference.geojson`. For the supplied marks, the first pair
spans 0 to 208 mm against a 750 mm tolerance. If
the comparison cannot be scored, all rings are dashed and no match
colours appear. Grey shows absent thermal support, amber shows uncertain
or conflicting readings. Consult `report.json` for individual reasons,
including ambiguity or incomplete observation. A comparison of this
snapshot does not establish continuity across earlier patrols.

Use [view.json](../examples/herd/view.json) for the input format.
Place `view.png` beside it. Hash the exact block, patrol and photo bytes.
The photo must be an externally registered, north-up full-block image
whose outer edges coincide with the thermal grid. Ordinary perspective
photos cannot be used directly for thermal comparison. Use an opaque 8-bit RGB or RGBA PNG
with only IHDR, IDAT and IEND chunks, no interlacing, up to 16 MiB,
16 million pixels and 16,384 pixels per side. The pixel pitch must be
at least 1 mm and the block aspect ratio must match exactly.

The command converts each selected pixel centre to the block's UTM
millimetres. It binds the marks to the original metadata and image.
Include positioning, registration and observer selection errors in
`positionBoundMm`. The minimum accepted bound covers half a pixel
diagonal plus rounding. Use the actual exposure time and clock bound,
independent of when the observer annotates the photo. Up to 2000 marks
are supported. Hashes cannot establish registration accuracy, timing,
observer independence or physical animal presence.

### Compare short thermal sequences

```sh
umask 077
trial=$(mktemp -d)
./buddy farming:herd examples/herd/block.json examples/herd/complete.json 1796631300000 "$trial/tracks" --history examples/herd/history.json
```

The [synthetic history](../examples/herd/history.json) has two earlier
snapshots. Five signatures continue across both transitions, including
one that shifts a cell. Two isolated signatures merit repeat review.
Count the latest candidates once. Do not sum detections across visits.

Use `thermal-sequence-v1` with the exact current patrol file's SHA-256
in `currentSha256`, a predeclared `maxGapMs` up to the block's maximum
age, and 1 to 31 earlier patrol objects in `previous`, oldest first.
Use the same frozen block and herd revision throughout. The full history
is limited to 8 MiB and 16,777,216 pair comparisons. Preserve the
history file digest. Earlier visit digests use the compact JSON of each
embedded object. Each visit and capture requires a new ID. Repeated
pixel bytes on the same tile reject the history, even under another ID.

All snapshots must still be fresh at the assessment time. The exposure
windows must be strictly ordered. The longest possible elapsed time
including clock bounds must fit the declared gap. For each pair the
search distance is that duration times the declared maximum speed
plus both registration bounds. Two patches are possible matches when
their outer grid boxes are within this distance. A link continues only
if both have exactly one possible counterpart. Competing matches,
merges, splits and unmatched observations end affected tracks.
Incomplete views or timing gaps break all links across that transition.
New track IDs refer to thermal observations only.

Review `history.transitions` for lost links and competing observations.
`continued` and `persistentIsolationReviews` describe the latest pair.
The latter requires isolation at both ends of a unique link. Any
incomplete transition gives exit 2 and withholds the expected-count
comparison. Even a unique spatial match can be wrong if signatures
change or animals exchange places. Ground checks remain necessary.

### Preparing the inputs

- Freeze [the block](../examples/herd/block.json) before processing. Set
  source to `synthetic`, `benchmark` or `field`. Record the block and herd
  revisions, expected head count and validity window. Times are Unix
  milliseconds. Each JSON input is limited to 8 MiB. Use opaque lowercase
  IDs of up to 64 letters, digits or hyphens starting with a letter.
- Use WGS84 UTM millimetres. West and north mark the outer top-left corner.
  Columns increase east, rows south, with square cells. Each tile is a
  rectangle starting at zero-based column x and row y. Up to 64 planned
  tiles can cover a block of up to 262,144 cells with at most 1,048,576
  input pixels total. Retain the original sensor frames, alignment reports
  and calibrations privately by ID. Registration onto this grid and conversion
  to apparent temperature are upstream responsibilities.
- In [the patrol](../examples/herd/complete.json), use the SHA-256 of the
  exact block file bytes. Supply one capture per available tile. Omit absent
  views. Encode row-major unsigned 16-bit little-endian centikelvin values
  followed by one byte per pixel (1 usable, 0 masked) in standard padded
  Base64. Valid samples range from 15,000 through 50,000 cK. Each capture
  digest hashes the UTF-8 bytes of this compact JSON array. The last item
  is the lowercase hexadecimal SHA-256 of the decoded bytes.

  ```ts
  JSON.stringify([blockSha256, visitId, tileId, captureId, calibrationId, alignmentId,
    capturedAtMs, clockBoundMs, errorCk, positionBoundMm, pixelSha256])
  ```

- Set temperature, area, time, registration, motion and isolation limits with
  the grower and calibration records. The sample values are illustrative.
  Mask occlusions. The command rejects future or stale views using the full
  declared clock interval and ignores fully masked and constant images.
  The remaining views must fit the maximum skew. The largest registration
  bound plus maximum possible motion across the time window must stay below
  half a cell. An ordinary sequential flyover can exceed this budget.
  Digests check consistency. They cannot authenticate the source or bounds.

### Reading the evidence

A pixel is warm when its lower temperature bound reaches the threshold
and cool when its upper bound is strictly below it. All usable observations
of the same cell must agree. Grid values are 0 for unseen, 1 cool, 2 warm,
3 conflicting, and 4 through 7 uncertain. The map uses grey for unseen and
amber for uncertainty or conflict. A mask in one frame does not erase a
valid observation in another.

Eight-connected warm cells form one patch even across tile boundaries.
The report lists each patch's contributing capture IDs, cell count,
projected centroid and bounds with exclusive right and bottom edges.
Dashed boxes mark groups touching unknown coverage or the block edge,
or falling outside the declared size range. Solid boxes suggest checking
isolation only if the entire bounding box expanded by `isolationCells`
in all directions is inside the grid and every other cell there is cool.

The candidate count minus expected head count is available only with
complete current support, no unresolved groups and a valid herd record.
A zero difference can hide compensating errors. Compare every candidate
and an independent manual count on the same block at the same time.
Record missed animals, false positives, unknown area and follow-up time.
Keep the [livestock trial](https://github.com/theopenfarm/openfarm.ing/issues/12)
open for field measurements and authenticated review.

## Evidence, export and remaining acceptance

Recordings are bounded unsigned simulation artifacts: 64 captures, 65,536 pixels each, 64 MiB raw,
16 MiB recording JSON and 64 observation declarations. Validation recomputes planning, mission
decisions, visible/raw ACK and pose joins, calibrated numeric admission and explicit source bindings.
It does not replay omitted raw sensors or authenticate a camera, observer, animal or physical event.

Private exports include original visible PNGs, per-band little-endian uint16 DN and metadata,
recording, numeric layer, GeoJSON cell-centre points, parcel report and declarations. The shared
artifact writer snapshots and syncs exclusive private files/directories before publishing the
content-hash completion manifest. Partial directories without that marker are incomplete.
Hashes are unsigned and storage hardware power-loss durability has not been measured.

Keep #21 open for measured multispectral hardware/panels/irradiance, synchronization and registration,
real field/dataset interchange, physical range/heading/pose accuracy, external known crop-map
comparisons, ground agronomic measurements, real explicitly reviewed livestock records,
bench/HIL/vehicle campaigns and any physical operator/privacy requirements. The owned
software evidence does not complete those acceptance gates. See [ADR 21](adr/0021-agriculture-sensing.md).

## Review canopy temperatures before a field walk

Use `farming:canopy` with a registered radiometric tile and independent wet
and dry reference probes. The command identifies warm and cool areas to
inspect. A temperature difference alone cannot establish a leak, irrigation
need, repair success or a treatment rate. This offline path has only been
tested with fictional data.

```sh
review_dir=$(mktemp -d)
./buddy farming:canopy examples/canopy/visit-2.json --previous examples/canopy/visit-1.json --map "$review_dir/canopy.svg" > "$review_dir/review.json"
```

The [second example](../examples/canopy/visit-2.json) deliberately returns
**exit 2**. Ten of twelve cells have canopy readings in both visits. Three
readings lie outside the reference range, so check the probes before
interpreting the two patches. The warm patch covers 12 m² and the cool
patch covers 8 m². White rings on the SVG mark the strongest reading inside
each patch where cell size permits. The optional `--map` destination must
be unused. The compiled `drone` executable takes the same arguments.

### Check thermal screening against soil moisture

A walk to the warmest spots alone cannot reveal dry sites that the screen
missed. Agree with the grower on a set of cells covering the field before
reviewing images. Keep a dated copy of the [plan](../examples/canopy/soil-plan.json)
and its SHA-256. The recorded approval time cannot prove prior agreement.

```sh
umask 077
trial=$(mktemp -d)
p=examples/canopy
./buddy farming:canopy "$p/before.json" --soil-plan "$p/soil-plan.json" --walk "$trial/first" > "$trial/plan.json"
./buddy farming:canopy "$p/before.json" --soil-plan "$p/soil-plan.json" --soil-checks "$p/soil-checks.json" --walk "$trial/returned" > "$trial/result.json"
```

1. Use one WGS84 UTM grid and the exact visit ID, evidence class, grid
   geometry and thermal thresholds. Choose 1 to 10,000 distinct indices
   in row order, starting at zero in the northwest. Agree on the crop,
   probe depth in millimetres, volumetric water threshold and maximum
   measurement skew in milliseconds, up to one day. The fictional values
   illustrate the file format only.
2. Share only a copy of `first/blind` with the sampler. Open
   `locations.geojson` in an offline GIS. Label points by index.
   Record the [readings](../examples/canopy/soil-checks.json) in a copy
   of `soil.template.json`. Retain both digests. Remove unvisited rows.
   Record independent measured UTM coordinates, depth, probe and calibration
   IDs, a unique reading ID, Unix milliseconds and absolute uncertainty
   bounds. Keep original meter and calibration records privately.
3. Use integer millionths of volumetric water content for `waterPpm`,
   `errorPpm` and `thresholdPpm`. For example 0.15 m³/m³ is 150000.
   A reading counts as below only when its entire interval lies below
   the threshold. Equality at the lower endpoint counts as at or above.
   Intervals crossing the threshold remain unchecked. The position bound
   must fit strictly within the planned cell. Adding registration error
   must still keep it inside for comparison. Both clock errors count
   toward the permitted skew.
4. Open `returned/soil.geojson` and inspect `reason`. Measured points
   use probe coordinates. Unvisited points retain their planned centres.
   In `soil.json`, `present` means below threshold at that depth and time.
   `absent` means at or above. A warm cell is flagged. A cool or intermediate
   cell is clear. Uncertain, missing or outside-reference thermal readings
   are unknown. Thermal status and soil comparison status are separate.

The example returns exit 2 on the second command. Four of seven sites
are comparable, including one false alarm and one missed low reading.
One site has no thermal support, one has a threshold overlap and one was
not sampled. A comparison needs every planned site and both thermal groups
to return `compared`. This describes coverage, even if predictions disagree.
A partial comparison also returns exit 2. Invalid evidence returns 1.
These measurements cannot establish irrigation need, timing or dose.
No water is applied.

### Collect soil readings on a phone

On the Stacks frontend, open **Field observations** then **Soil walk**
before leaving coverage. A refresh requires access to the frontend
again. For a standalone page that can reopen offline, export it from
the repository root and give the sampler the HTML file and blind walk.

```sh
bun scripts/export-farm-demo.ts Soil.html --soil
```

1. Give the sampler only the copied `blind` directory. Use the GeoJSON in
   an offline GIS. On the phone select `soil-walk.json`. Check the evidence
   class, visit ID, UTM zone and sampling depth against the agreed plan.
   The roster omits thermal labels, cutoffs and the grower ID.
2. Choose an unrecorded cell. Read the actual probe position and bounds
   independently. Enter UTM easting, northing and the full position
   error in metres. Choose **Check probe position** before sampling.
   The entire error bound must fit strictly inside the selected cell.
   Recheck the cell and receiver if it touches an edge. Never reduce the
   reported uncertainty to make a reading fit. This check saves nothing
   and clears when the form changes. The operator checks map registration,
   timing and any tighter profile limit after the walk.
   Use the same projected grid and enter depth in millimetres.
   Use UTC such as `2026-12-07T10:00:00Z`, optionally with three fractional
   digits before Z. Enter clock uncertainty in milliseconds.
3. Enter the meter value as a percentage with a decimal point and at most
   four decimal places. For a water fraction of 0.145 and absolute error
   0.01 enter `14.5` and `1`. The export stores 145000 and 10000 in
   millionths. Check the recorded ID and value. Remove and re-enter an
   incorrect reading. A rejected entry does not replace a recorded one.
4. Download the recorded readings after each stop. Only committed rows
   are saved. Clearing, refreshing or closing the tab loses any unsaved
   work. To resume, select the roster and the most recent download
   together. The page checks both digests and revalidates each row.
   Keep files private and delete superseded copies when appropriate.
5. Return the last download as `--soil-checks` to the operator with the
   original plan and visit. The CLI checks registration, timing, thermal
   support and thresholds. The phone cannot verify the identity of the
   sampler or the authenticity of supplied files.

#### Combine soil walks from several phones

Assign each team distinct cells and unique reading IDs. Use one
blind roster per visit and depth. Keep the roster, original downloads
and team assignments private.

1. Make one copy of the latest download from each team at this depth.
   Name the copies `readings-a.json`, `readings-b.json` and so on.
   Start each team label with a lowercase letter and use up to 32
   lowercase letters, digits or hyphens.
2. Select `soil-walk.json` and 2 to 32 named copies together. The
   readings files may total up to 4 MiB. The page rejects the selection
   if a file has no readings, the plan, visit or depth differs, a row
   fails validation, or a cell or reading ID occurs twice.
3. Check the depth, team counts and missing cells. A team left out of
   the selection cannot be identified automatically. The combined
   view is read-only. Correct any error against the original field
   records and repeat the selection.
4. Download `soil-checks.json`. Rows follow filename order and retain
   the order within each file. Team labels stay out of the download.
   Reopening it with the roster resumes an ordinary editable walk.
5. For root-zone review, name the download for its depth, such as
   `200.json`. Clear the walk and repeat with the next depth's roster.
   Give the operator a separate file for each depth. A shallow reading
   cannot fill a missing deeper measurement. The operator checks the
   paired locations, timing and threshold against the original plan.

### Review root-zone water depletion on foot

A grower with calibrated volumetric soil probes can start without a drone or thermal camera.
Use one plan per soil profile, crop and growth stage. Before collection, agree on the effective
root depth, representative layer measurements, local field capacity, permanent wilting point and
allowable fraction of available water depleted. Record approval privately. A grower ID and timestamp
are operator declarations. The software cannot verify consent or calibration.

```sh
trial=$(mktemp -d)
./buddy farming:roots examples/roots/plan.json "$trial/issued"
./buddy farming:roots examples/roots/plan.json "$trial/review" --checks examples/roots/checks --as-of 1796641500000
```

The example is synthetic. For a new visit, use `operator-imported`, private identifiers, UTC
milliseconds and a WGS84 UTM grid in metres. Number cells from zero across the top row first.
Select at most 2,000 sites and 12 layers, up to 10,000 readings total. Layers run downwards
from the surface. Give thickness in mm to one decimal and one integer probe depth in mm inside
each layer. Fractions in JSON use integer parts per million (25% is 250000). The phone accepts
volumetric percent and absolute error in percentage points. Set the age, within-site time span
and centre offset limits before issue. Changing even whitespace in the plan invalidates old returns.

Give the scout only the private `issued/blind` folder. Follow the
[phone collection steps](farm-companion.md#collect-a-root-zone-profile).
Keep the original plan, complete review directory and manifest together. Inspect
`review.geojson` as WGS84 points and `review.json` for the common trigger and reasons.
Each point represents one planned location. There is no interpolation between probes.

For each layer, multiply its thickness by field capacity minus wilting point to get available
capacity. Sum across layers and multiply by the grower's depletion fraction for the trigger.
Compute depletion twice using the wet and dry ends of the probe error range. Bound each
layer's contribution between zero and its own available capacity so excess water in one
layer cannot cancel depletion elsewhere. Compare before rounding. The interval covers the
declared probe error only. It assumes each reading represents its whole layer.

| Synthetic cell | Depletion in mm | Interpretation at the example 54 mm trigger |
| --- | --- | --- |
| 0 | 68.9997 to 80.9997 | Review irrigation with the grower. Even the lower bound meets the trigger. |
| 1 | 15 to 27 | Below trigger at the review time. |
| 2 | 48 to 60 | Recheck because the interval spans the trigger. |
| 3 | Unknown | Collect the missing 450 mm reading. |

For a root profile, distance from the planned centre plus the receiver
error may equal the declared `maxOffsetM`. The cell boundary remains
strict. A point 0.2 m from the centre with 0.2 m receiver error meets
a 0.4 m radial limit if the full bound is also inside the cell. The
comparison uses squared distances in common decimal units derived from
the stored JSON numbers. The phone refuses decimal entries that would
change value on a JSON round trip. These rules preserve the recorded
precision and cannot improve receiver accuracy.

Missing layers, excessive offset including location error, stale or future observations and
excessive time span including clock error give no estimate. Exit 2 means the review contains
unresolved sites. Exit 1 indicates an invalid request or failed export. Exit 0 indicates a
successful issue or a review without unresolved sites. No result authorizes watering.
Check soil variation, rainfall, recent irrigation, probe placement, crop condition and
equipment with the grower before acting. Revisit if conditions changed.

The regression test uses the volumetric example table from
[University of Minnesota Extension](https://extension.umn.edu/natural-resources/conservation/agricultural-soil-and-water/irrigation/soil-moisture-sensors-for-irrigation-scheduling).
The table uses 0.10 for first-layer available capacity and 0.11 for last-layer field capacity,
where the introductory bullets give 0.70 and 0.10. The table reproduces the published profile
totals of 3.12 inches available, 1.56 inches at the example trigger and 1.08 inches depleted.
The example threshold is specific to the exercise.

#### Replay wet and dry layers from Colorado

The [Colorado example](../examples/roots/colorado/plan.json) uses four water readings
and field capacities from the [USDA-ARS Colorado maize dataset](https://doi.org/10.15482/USDA.ADC/1439968)
by Comas and colleagues. See the [workbook](https://ndownloader.figshare.com/files/44526245),
Water Balance ET row 974 and Soil Field Capacity for treatment 6 on 24 July 2012.
This synthetic replay uses a fixed 105 cm profile. The 75 mm label represents
the top 150 mm layer. The coordinates, clock, approval, probe IDs, zero error,
zero wilting point and trigger are fictional. Ignore the threshold decision in
this arithmetic example. The source has no paired drone temperatures.

```sh
trial=$(mktemp -d)
p=examples/roots/colorado
./buddy farming:roots "$p/plan.json" "$trial/review" --checks "$p/checks" --as-of 1343131200000
cat "$trial/review/review.json"
```

For a self-contained operator page, run
`bun scripts/export-farm-demo.ts Irrigation.html --irrigation` from the checkout.
Open the file directly in Chrome. Copy the plan and four depth files into
one private folder for the file picker. Keep them out of the blind walk.

On the operator's irrigation page enter `2012-07-24T12:00:00Z`. Choose the
plan and all four checks together. Tap **Layer details** for thickness,
wilting point and instrument records.

| Depth label | Water content | Field capacity | Depletion | Water above capacity |
| --- | ---: | ---: | ---: | ---: |
| 75 mm | 28.7% | 27% | 0 mm | 2.55 mm |
| 300 mm | 26.2% | 25% | 0 mm | 3.60 mm |
| 600 mm | 20.4% | 23% | 7.8 mm | 0 mm |
| 900 mm | 15.8% | 21.5% | 17.1 mm | 0 mm |

The two deeper layers contribute 24.9 mm. Subtracting the upper layers' surplus
would give 18.75 mm from the displayed inputs. The workbook's SWD_105 value
is 18.6 mm. Keep the 0.15 mm residual visible when comparing calculations.

In `review.json`, each site's `contributions` follows plan order. Each layer has
`depletion` and `excess` bounds in mm of water. A positive lower excess bound
puts the full reading interval above field capacity. A positive upper bound
alone indicates possible excess. If a reading straddles capacity, depletion
and excess can both have positive upper bounds at opposite ends of the error
interval. Never add the two. Neither estimates drainage or a watering dose.
An unavailable profile has null contributions. Recheck the flagged depths
before interpreting any layer. Blind worksheets contain no layer estimates.

#### Replay a year of soil moisture

The [NOAA hourly files](https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/2024/)
provide real volumetric measurements. The [format guide](https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/README.txt)
defines columns 31 and 32 as hourly averages at 20 and 50 cm. Use the UTC hour ending
time. The replay checks the two file digests, station IDs and every hour including leap day.
If NOAA revises either file, investigate the change before updating the pinned hashes.

```sh
samples=$(mktemp -d)
for station in IL_Champaign_9_SW KS_Oakley_19_SSW
do
  file="CRNH0203-2024-$station.txt"
  curl -fsS "https://www.ncei.noaa.gov/pub/data/uscrn/products/hourly02/2024/$file" -o "$samples/$file" || exit 1
done
bun scripts/benchmark-uscrn.ts "$samples"
```

Only the times and water fractions come from the stations. Each hour is an independent
software replay at one fictional cell with the example's two 300 mm layers, the second
probe moved to 500 mm, a simulated ±1 percentage point error and a 54 mm trigger.
The script checks both depletion bounds in tenths of a millimetre and each decision
against a separate calculation. It omits missing readings (`-99.000`) without filling gaps.

| Station | Review | Recheck | Below trigger | Unavailable |
| --- | ---: | ---: | ---: | ---: |
| Champaign | 0 | 0 | 4,790 | 3,994 |
| Oakley | 6,896 | 1,807 | 0 | 81 |

One Oakley hour had a shallow reading alone. The review withheld the estimate.
These are repeated observations of two locations across all seasons. The stations supply
no grower approval, site-specific trigger or irrigation outcome for this test. Never
interpret the counts as watering days or accuracy on farms.

### Inspect a soil walk on the irrigation map

After the scout returns, open **Irrigation review** from Field observations
at `/irrigation` on the source frontend. Use HTTPS or localhost. Load the
page before disconnecting and keep the tab open. Keep the plan and this
page separate from the blind collection exercise.

1. Enter the assessment time in UTC. For the synthetic example use
   `2026-12-07T11:05:00Z`, equivalent to `1796641500000` milliseconds.
2. Select the original `plan.json` and all available depth files together.
   For the example, select `examples/roots/plan.json` and both files in
   `examples/roots/checks`. If the file picker needs one directory, copy
   those three files unchanged to a new private folder. The CLI checks
   directory must still contain only the depth files.
3. Tap a site or use **Inspect a sampling site** to see the coordinates,
   depth readings, clock and position bounds and instrument IDs. The map
   is north up. Blank areas have no planned sampling sites.
4. In the synthetic example, cell 0 needs review and cell 1 is below the
   threshold. Cell 2 spans 48 to 60 mm around the 54 mm threshold. Cell 3
   lacks a 450 mm reading. Keep both unresolved. A review flag does not
   authorize watering or specify a dose.
5. Choose **Next unresolved site** to cycle through unresolved cells in plan
   order. Check the instruction under each depth. For cell 2 repeat the
   profile. For cell 3 collect the missing 450 mm reading. Reassess all
   depths together at the new review time. Earlier readings can expire
   or fall outside the agreed time window. The private `review.json` lists
   each site's `rechecks` by depth and reason. The point map includes the
   same depths in `recheckDepthsMm`. Keep these results with the operator
   so they do not influence the blind walk.
   The timing window includes both endpoints. It starts when the latest
   possible measurement has occurred and ends when the oldest possible
   measurement reaches the age limit. Clock uncertainty counts at both
   ends. Missing depths or excessive time spread prevent a window. Position
   checks and the moisture threshold still apply inside the window.

   **If measuring again after this cutoff** shows the depths needed
   for a new collection strictly after the assessment. In the private
   JSON, `returnVisit.collectDepthsMm` includes the original rechecks
   and any additional readings that cannot fit the new time span.
   `additionalDepthsMm` lists only those extra depths. A resolved site
   needs no return plan. If a reading is in the future, check the clock
   and cutoff before planning a return. Both cases have a null
   `returnVisit`. The point map carries the same three fields directly.

   For each depth without a current concern, subtract its clock bound
   from its recorded time and add the approved maximum profile span.
   If that deadline has passed or equals the cutoff, repeat that depth.
   The earliest remaining deadline is `latestUpperBoundMs`. Every new
   reading plus its own clock bound must fall at or before it to retain
   those readings. This limit is null when no readings remain to keep.
   In cell 3, 11:03:10 UTC minus 200 ms plus ten minutes gives
   11:13:09.800 UTC. With a new 200 ms clock bound, the latest recorded
   time that fits is 11:13:09.600 UTC. Reload at the deadline to see why
   collecting later requires both depths. Preserve the original files.
   Reassess the complete new profile, including age and registration.

   To rehearse expiry, reload the synthetic files at
   `2026-12-07T12:00:09.800Z` and then at `2026-12-07T12:00:09.801Z`.
   Cell 0 loses its estimate because the 200 mm reading expires first.
   The 450 mm reading is still within its age limit. A new reading
   after that cutoff would exceed the ten-minute profile span with it,
   so return for both depths.
   For actual assessments enter the true cutoff, never an earlier time to
   recover an expired estimate.
6. Change the time or choose **Clear irrigation review** to discard the
   display. The browser calculates in memory. Use the CLI above to retain
   the private evidence and export the point map.

### Follow up a reported irrigation fault

Run the first survey and take its inspection points on a field walk.
Use the declared projected grid and record each ground check privately.
After a second survey, match checks to the **earlier** points. A patch can
disappear or move between surveys. The current map alone cannot tell you
what happened where the earlier patch was.

```sh
review_dir=$(mktemp -d)
./buddy farming:canopy examples/canopy/before.json --walk "$review_dir/first" > "$review_dir/points.json"
./buddy farming:canopy examples/canopy/after.json --previous examples/canopy/before.json --maintenance examples/canopy/maintenance.json --walk "$review_dir/repeat" > "$review_dir/follow-up.json"
```

The second command exits 2. Inspect `repeat.maintenance.sites`. At peak 1,
the operator reported clearing a blockage. The index fell from 0.963 to
0.500. At peak 3, the reported leak is still pending and the change interval
includes zero. Neither result confirms a cause or a successful repair.

Open a copy of `first/sites.geojson` in an offline GIS and label points
by `id`. Verify the declared zone and position against surveyed landmarks.
The example is synthetic. Each location is a measured thermal cell's
centre, with the original UTM coordinates, registration bound, exposure
time and patch area in the properties. Check probe references first
where `review` is `check-references`. Keep the files private.

For a real visit, copy `first/checks.template.json` outside the export
directory. Keep its visit digest, evidence class and peak indices unchanged.
Replace every null with actual observations. Measure the probe position
independently. Remove unchecked rows and keep the remaining list, even
if empty. Use this copy for `--maintenance` on the next visit. An
unfinished row fails validation. Save the original survey, completed
form and returned manifest digest together.

When maintenance records are supplied, `repeat/sites.geojson` includes
the earlier sites alongside current peaks. Filter by `phase` to see
overlapping points. Earlier records retain their review status even
when there is no current reading. Only current peaks get a fresh form.
With no points to export, `walk` is null and no directory is written.
The export accepts up to 10,000 combined points on a WGS84 UTM grid
and requires a new directory. A planned cell centre alone cannot
establish where to water.

Use the [fictional checks](../examples/canopy/maintenance.json) as a format
example. Supply one UTF-8 JSON document up to 4 MiB with version 1, matching
evidence class and the SHA-256 of the exact earlier visit file. The report
records the checks file digest. Each check needs the following details.

- Supply a unique local ID and an earlier inspection point's zero-based
  `peakIndex`. Record at most one check per point. Omitted points stay open.
- Measure the probe location in the same grid. Its offset along either axis
  plus the location and registration bounds must stay strictly inside the
  cell. A mismatch on the earlier visit rejects the file. A mismatch on the
  later visit suppresses the comparison.
- Record the check and action status together at `checkedAtMs` in Unix
  milliseconds. Include the clock error bound. The entire check interval
  must fall strictly between the exposure intervals.
- Record a probe ID, volumetric soil water fraction and absolute error bound
  in fraction units. The interval must fit inside [0, 1]. Retain the probe
  calibration, sampling depth and meter records separately.
- For `leak` or `blocked`, use `repair-pending` or `repair-reported`.
  For `no-fault-seen` or `inconclusive`, use `none`. An inconclusive check
  requires another inspection.

Higher or lower means the entire CWSI difference interval is above or below
zero. An interval touching zero stays unresolved. Missing or unaligned
measurements, readings outside the references and unchecked sites have no
maintenance trend. The original thermal comparison remains available
separately. Review new patches in the current survey too. Exit 0 can only
establish calculation completeness. All ground records are declarations.

### Prepare the evidence

Use the [first visit](../examples/canopy/visit-1.json) as a format example.
Keep input and output private. The JSON includes coordinates and local IDs.
Do not copy the example calibration, thresholds or uncertainties into a
field campaign.

- Supply one UTF-8 JSON file per visit, at most 4 MiB. Set `evidence` to
  `synthetic` or `operator-imported`. Give each visit and exposure a distinct
  opaque ID. Retain the original capture, calibration, weather observations,
  reference measurements and RGB registration report with the tile.
- Supply a north-first square grid in east/north metres. Use the
  [surface reference contract](volumes.md#reference-and-provenance-contract).
  Each dimension is at most 4,096 and the tile has at most 327,680 cells.
  The flat arrays start at the northwest corner and advance east across
  each row. Positions in the report are cell centres.
- `rawDn` contains unsigned 16-bit sensor counts. Compute `rawSha256` over
  the raw counts in little-endian order. `canopyMask` has one byte per cell,
  with 0 for non-canopy, 1 for canopy and 2 for unknown. Hash these bytes
  for `maskSha256`. A palette image, RGB greenness and a temperature-only
  overlay cannot supply the raw counts or mask.
- Supply independent cross-calibrated probe readings in kelvin and their
  absolute error bounds. The wet and dry limits must remain ordered over
  their full uncertainty ranges. Supply the air temperature, relative
  humidity, wind, reflected background temperature and an independently
  determined atmospheric transmission for this path. Humidity is recorded
  for review. It does not by itself determine transmission.
- Use Unix milliseconds on a common observation timebase. The total span
  across capture, registered mask, probes and weather, plus twice the
  declared clock bound, must fit the campaign's `maxSkewMs` (up to 60 s).
  The registration error bound must be less than half a cell. Wind at or
  above 4 m/s blocks the analysis under the
  [Open Farming profile](https://github.com/theopenfarm/openfarm.ing/blob/main/docs/features/irrigation-analysis.md).
- Agree on review thresholds before looking at the result. Their allowed
  range is zero to one. Crop, site, weather and reference placement affect
  interpretation. See the [review of CWSI measurement and mapping](https://www.mdpi.com/2311-7524/12/10/1239).

### Calculation and limits

The `planck-f1-no-window-v1` profile assumes a single atmospheric path, an
opaque canopy, one emissivity and a calibrated detector response with
Planck F equal to 1. Only use counts and constants that match this model.
The profile uses the [Thermimage radiometric model](https://github.com/gtatters/Thermimage/blob/master/R/raw2temp.R)
with R equal to R1 divided by R2. Temperature T is in kelvin. With
transmission t and emissivity e, the computation is

```text
S(T) = R / (exp(B / T) - 1)
objectSignal = (DN + offset - (1 - t) S(air) - t (1 - e) S(reflected)) / (t e)
canopy = B / log(1 + R / objectSignal)
CWSI = (canopy - wet) / (dry - wet)
```

The command excludes counts outside the declared valid range, nonpositive
object signals and corrected temperatures outside 200 to 400 K. It reports
canopy minus air separately. In the example the background contributes
2,800 signal units and the transmission times emissivity is 0.72. A count
of 11,080 gives 11,500 object signal units, 309.2662 K and CWSI 0.9633.

The result retains indices below zero and above one. It evaluates the
extreme combinations of corrected temperature and both probe bounds. The
declared `correctedBoundK` must cover the whole temperature correction,
including calibration and environmental uncertainty. A warm interval lies
entirely above `warmAbove`, and a cool interval entirely below `coolBelow`.
Intervals crossing a threshold stay uncertain. Equal labels join along
shared edges only. A patch's inspection point is the measured cell with
the highest warm or lowest cool index.

The optional earlier visit must precede the current exposure even with
clock bounds, and must use the same grid, reference, evidence class and
thresholds. Differences are current minus previous. Their bounds subtract
opposite interval ends. Missing values stay null. Combined registration
error reaching half a cell suppresses all paired differences.

Exit 0 means the requested calculations completed. Exit 2 preserves the
report when coverage, uncertainty or reference conditions require review.
No SVG is created without a usable current reading. Exit 1 indicates invalid
evidence or I/O failure. A digest binds bytes without proving their origin.
The command does not decode vendor containers, register images, remove
sensor drift, infer a mask or confirm physical calibration. Inspect both
flagged and comparison sites and retain independent soil moisture, meter,
equipment and grower observations before making irrigation decisions.

For an independent numerical check, the
[Thermimage blackbody example](https://rdrr.io/cran/Thermimage/man/raw2temp.html)
uses a count of 18,109, unit emissivity and zero distance. Evaluating its
published constants at 45 decimal digits gives 296.77432649979356 K rounded
to double precision. The regression checks that temperature separately
from the fictional field tile. This is a numerical example with no field
or hardware qualification.

## Grower coverage exercise

For the [grower trial](https://github.com/theopenfarm/openfarm.ing/issues/46), ask the
participant to compare two simulated visits to the same field, find a place that still
needs checking and show the photo behind one observed sample. Keep the answer key
below with the facilitator. Record elapsed time, corrections, help requested and
whether the participant would use the report. Keep participant details private.

Run nominal first, then band-skew. The comparison retains only the nominal parcel
summaries in memory. The second run covers 0.96 of 1.28 m² in the south and none
of the north. A gap link selects the first missing grid sample in that parcel.
A photo link selects the first observed sample and circles its source pixel.
Grid inspection leaves the independent animal selection and draft unchanged.
Changing scenarios discards visit observations. Clear field observations or reload
to remove the reference as well. This exercise tests interpretation of coverage.
It cannot establish crop condition, flight performance or grower acceptance by itself.
