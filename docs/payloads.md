# Owned camera and payload adapters

Issue [#8](https://github.com/stacksjs/drone/issues/8) now has an owned camera acquisition path,
independent of ArduPilot and PX4. The Pi AI Camera adapter commands a new low-resolution frame,
verifies an acknowledged image, and associates its capture timestamp with the owned estimator.
Physical camera execution, wiring and calibration have **not** been validated. Other payloads
remain inventory and bus contracts. This slice does not enable physical flight or actuator writes.

## Try it with native Stacks commands

```sh
./buddy payloads:bench
./buddy payloads:bench --scenario wrong-identity
./buddy payloads:bench --scenario stale-clock
./buddy payloads:bench --scenario lost-ack
./buddy payloads:bench --scenario pose-reset
./buddy payloads:capture --driver replay --output /tmp/my-new-capture
bun run runtime:cli
./storage/runtime-build/cli/drone payloads:bench
```

The nominal bench synthesizes sensor records through our existing sensor pipeline and estimator.
It triggers once at 600 ms, captures at 620 ms, receives the ACK at 640 ms and associates the
620 ms snapshot. The position measurement and attitude epochs remain separately recorded.
The JPEG is an original synthetic 8x8 grey image. Fault scenarios report `rejected`, with exactly
one trigger and no automatic retry. Exit zero means the requested fault experiment completed;
inspect `outcome` for the result. Unknown scenarios exit nonzero.

`payloads:capture` requires an existing parent and a **new** output directory. It writes a private
`capture.jpg`, then `capture.json` as the completion marker, including SHA-256, byte length,
command/session/device identity, capture/ACK/receipt epochs, uncertainty and pose status. It
refuses existing directories, including symlinks, and never overwrites captures. An interrupted
write can leave an incomplete directory; preserve it for diagnosis and use a new directory.
This is local export, not durable flight logging or a cloud storage job.

## First physical adapter: Raspberry Pi 5 and IMX500

Use the Pi AI Camera and Pi 5 camera cable described in [camera setup](camera-tracking.md).
Power the Pi down before connecting the CSI ribbon; verify connector orientation against the
[Raspberry Pi camera documentation](https://www.raspberrypi.com/documentation/accessories/ai-camera.html).
Use the supported 64-bit Raspberry Pi OS packages and camera discovery steps from that guide.
Stop the existing `/camera` tracking session first. Each mode exclusively owns Picamera2;
this still adapter does not load an inference network and does not run concurrently with tracking.

On the Pi, explicitly request one physical acquisition:

```sh
./buddy payloads:capture --driver imx500 --output /home/pi/captures/first
# A compiled CLI outside the checkout needs the worker source location:
/path/to/drone payloads:capture --driver imx500 --project /home/pi/drone --output /home/pi/captures/second
```

The parent directory must already exist. The adapter requires Linux, exactly one discovered
IMX500, a matching model handshake and a unique worker boot identity. `DRONE_CAMERA_PYTHON`
can select the Python executable; the default is `/usr/bin/python3`. Python remains limited to
Picamera2/OpenCV acquisition, metadata and JPEG encoding. TypeScript owns capture policy,
validation, pose association, exports and CLI orchestration. Merely importing the adapter does
not open hardware. There is no HTTP capture endpoint or hardware actuator route.

The standalone physical command has **no live owned sensor connection**, so its manifest
explicitly reports an unavailable pose. It does not attach a replay position to a real image.
Applications can record their live owned-estimator snapshots into `createPayloadPoseTimeline()`
and pass it to `createPayloadCaptureSession({ adapter, poses })`. Pass `{ requirePose: true }`
to reject captures without qualified association. The shutter may already have fired when a
missing pose is discovered; rejection never means the physical capture was undone.

## Check a full-resolution still on the bench

The [Raspberry Pi camera table](https://www.raspberrypi.com/documentation/accessories/camera.html)
lists 4056 × 3040 at 10 fps for the IMX500. For one exposure only, use
the same prerequisites and exclusive camera access as above.

```sh
./buddy payloads:capture --driver imx500 --full-still --output /home/pi/captures/full
```

The [Picamera2 still configuration](https://github.com/raspberrypi/picamera2/blob/main/picamera2/picamera2.py)
requests RGB888, full sensor dimensions, two buffers, no queued frame and
10 fps. The worker checks the negotiated main and raw dimensions before
its handshake. Only the JPEG is saved. Inspect its focus, framing and
exposure. A mode request cannot prove the delivered cadence or lens geometry.
Keep the raw capture directory even if subsequent correction fails.

For correction, add `--rectify /home/pi/private/full-lens.json` with the
measurement format below, but use mode ID `imx500-rgb888-4056x3040-10`,
4056 × 3040 intrinsics and output, and crop `[0,0,4056,3040]`. Measure
in this mode separately. The full still cannot use a preview calibration,
replay, series or series health options. Tracking and scheduled mapping
continue to use the existing acquisition modes.

For software qualification on Linux, run
`bun scripts/qualify-full-still.ts storage/runtime-build/cli/drone`.
This uses a simulated Picamera2 API and synthetic calibration in a
temporary directory. The compiled worker path, capture protocol, JPEG
decode, correction, hashes and Field 6 review run end to end. A smaller
negotiated raw stream must fail. Physical camera timing, delivered image
quality, storage throughput and calibration remain unverified.

## Prepare a still for survey registration

Use this only after measuring the installed lens in its actual mode. The optional
`--rectify` argument takes a private JSON file with exactly two fields, `calibration`
and `heldOut`, following the [vision calibration types](https://github.com/stacksjs/drone/blob/main/resources/functions/drone/vision/types.ts).
The first contains the Brown5 model, crop, body transform, uncertainties and timing.
For the default preview use the exact camera device ID from the original capture manifest, a lowercase
calibration ID beginning with a letter (up to 64 letters, digits or hyphens),
`modeId` of `imx500-rgb888-640x480-15`, evidence `declared-bench` and output
640 by 480. Measure the final image geometry including ISP processing. Verify the
lens, mount, focus, crop and mode externally. The device path alone cannot
authenticate a lens. No factory calibration is assumed.

Supply six to 256 independent validation samples spanning both image axes and
multiple depths. Each has a unique ID, observed pixel, optical Z in metres and
independently measured body point in metres. Coordinates start at the outer
top-left edge, with the first sample centre at (0.5, 0.5). Include this half-pixel
offset when importing centre-indexed coordinates and principal points.

```sh
./drone payloads:capture --driver imx500 --project "$PWD" --rectify "$HOME/lens.json" --output ../visit-one
```

The CLI checks calibration and device identity before triggering. After acquisition
it saves the original JPEG and capture metadata first. A successful correction
adds `corrected/image.png`, the original calibration file and a separate
`corrected/manifest.json` binding their hashes to the JPEG, capture record and
request ID. Require that manifest and a successful exit. A failed correction can
leave the original capture intact. Do not automatically repeat the exposure.

Each ideal pixel centre maps through Brown5 to one decoded source pixel.
Nearest-neighbour sampling avoids blending clipped channels. Transparent pixels
lack support and must remain masked. JPEG compression, colour response, lighting,
rolling shutter and terrain can still affect comparisons. Correction alone provides
no geographic coordinates, exposure UTC or physical accuracy guarantee.

Within a visit, consecutive identical calibration files share a table of
source byte offsets. It uses 49,320,960 bytes for a 4056 by 3040 image,
with a negative offset for each masked pixel. A changed file rebuilds the
table even when the camera ID stays the same. The table holds no colours.
Each distinct JPEG still requires decoding, sampling and lossless encoding.

For a completed series, [generate a registration worksheet](mapping.md#prepare-a-pi-camera-series-for-registration)
with `mapping:series`. This checks each original JPEG and corrected image
and preserves the camera request IDs. For individual stills follow the
manual procedure below.

For a flat plot, measure controls and independent checkpoints on each corrected
PNG. Refer to the [campaign example](https://github.com/stacksjs/drone/blob/main/examples/registration/campaign.json)
for the trigger and image records. Copy each unchanged PNG beside the campaign
as `<captureId>.png`. Use its `imageSha256`, retain the original capture and
calibration records and independently establish the exposure epoch. Never treat
a process monotonic timestamp as UTC. Use `mapping:register` then `farming:scout`
for repeated visits. A canopy loss alert requests field inspection. It does
not establish the cause or authorize treatment.

## Measure a series on the bench

With the same prerequisites as a corrected still, use a new private path and an
explicit frame count. Stop other camera users first. Keep the aircraft disarmed
with propellers removed. Aim the camera at a test card.

```sh
./drone payloads:capture --driver imx500 --project "$PWD" --rectify "$HOME/lens.json" --series examples/survey-series.json --frames 3 --output ../test-series
```

The command acquires as quickly as the single worker, correction and disk permit.
It does not pace a survey, drive an aircraft or assign a pose. It uses one
session, one outstanding exposure, no retry and no queue of image buffers.
The next trigger waits for the previous frame's files and directories to sync.
The profile sets two independent limits.

* `perSeriesMiB` reserves 1 MiB for an index and 4 MiB per corrected frame
  in the logical file budget. The count must be between two and the lesser
  of 256 or the number of complete frames that fit. Free space is checked
  before acquisition and before each exposure. Filesystem overhead, other
  writers and storage power loss can still cause failure.
* `maxCycleMs` limits elapsed time from request through synced frame output
  and the gap between successive sensor timestamps including both uncertainty
  bounds. Record achievable timing on the actual Pi and card under load.

Each `frame-001` style folder contains the JPEG, capture record, calibration,
corrected PNG and a hash manifest. Only a successful exit with
`index/manifest.json` completes a series. It lists the ordered frame digests,
byte counts and timings. A failure can leave individual frames or partial files.
A shutter may have fired even when its frame was not saved. Investigate first,
preserve the directory and never append or retry an ambiguous exposure.

### Compare camera runtime with one flight

In `mapping:plan --sorties --series ... --bench ... --bench-sha256 ...`,
read `bench.duration` even when the command exits successfully. A fast burst
can meet the frame count and cadence checks well before the flight would end.
`exposureSpanLowerBoundMs` measures the first to last sensor timestamp,
subtracting both endpoint uncertainties and flooring at zero. `longestFlightMs`
includes outbound and return travel for the longest modeled flight across
all packs. `shortfallMs` shows how much of that duration remains untested.

This comparison does not change the throughput exit code. Even zero shortfall
leaves `enduranceVerified` false. Check sustained operation on the actual Pi,
camera, storage and power supply under representative load before field use.

### Check Pi health with the camera running

On a Pi 5 Model B with the [firmware utilities](https://www.raspberrypi.com/documentation/computers/os.html#vcgencmd)
available to the regular user, include `--pi-health` in the series command.
Use a fresh destination for each run.

```sh
./drone payloads:capture --driver imx500 --project "$PWD" --rectify "$HOME/lens.json" --series examples/survey-series.json --frames 3 --pi-health --output ../test-series-health
```

Checkpoint 0 samples the open camera before the first trigger. Each later
checkpoint follows the matching synced frame while the camera is still
open. The cycle and exposure gap budgets include the extra work between
triggers. Use this measured configuration when comparing timing with the
survey plan. The indexed `piHealth` section records elapsed times, firmware
flags, observed supply voltage, SoC temperature and
[system memory](farm-companion.md#record-raspberry-pi-5-health-during-the-farm-bench).
Preserve the index and the command output together. For
`pi5-series-snapshots-v2`, `mapping:plan` recomputes `bench.memorySummary`
and checks it against the index. The minimum available memory index is
the camera checkpoint number. Older v1 series and uninstrumented captures
return null for the summary. Memory readings do not determine exit status
unless the measurement itself fails.

* Exit 0 means all requested frames completed with clear snapshots.
* Exit 2 with a complete index means historical warnings require review.
  A flag may predate this run. Check the initial snapshot.
* An active warning or unknown bit stops acquisition and reports the
  checkpoint and mask. A failed reading also stops acquisition. Both
  exit 1 without a completed index. Preserve any frames already written.

These discrete samples can miss transients. They cannot establish total
power draw, battery endurance or safe flight. Measure input power
separately with the full intended load.

## Timing and bounded protocol

The dedicated `--payload` mode of `imx500_worker.py` uses version 1 NDJSON on local stdin/stdout.
Vendor diagnostics go to stderr. Startup has a 15 second deadline. A handshake reports session,
worker boot, actual camera device identity, model, evidence and dimensions. Each capture uses
one increasing uint32 sequence scoped to that session and boot. The parent first sends a `sync`
request; the child echoes that sequence and the reading number with its monotonic timestamp. Parent send/receipt times
bound the offset and half-round-trip uncertainty. On Linux the Pi adapter also
brackets a local CLOCK_MONOTONIC sample between two parent clock reads.
It intersects that offset range with the transit bounds before choosing the
midpoint. This uses the same [Linux monotonic clock as Python](https://docs.python.org/3/library/time.html#time.monotonic)
without assuming equal Bun and Python clock origins. Disjoint intervals fail
before capture. The original half-round-trip uncertainty is retained.
A round trip over 10 ms is never used. Reading a clock triggers nothing, so the parent asks again,
up to four readings in total, all inside the capture's own deadline and before any trigger. Each
reading is judged alone against the same limit and an answer to an earlier reading is refused.
The fourth slow reading closes the session. Any other fault closes it at once. The shutter is never
retried. Worker mapping plus round-trip uncertainty must fit the 5 ms budget.
For a failed sync, record the capture sequence and reported reason. The
parent distinguishes a wrong reply kind, invalid worker timestamp, invalid
host interval, an unexpected reading number and excessive round trip. The last includes elapsed
milliseconds, the limit and the reading count. On Linux the hardware adapter takes a fresh monotonic sample
only after rejecting that exchange to estimate the delay on either side of
the worker timestamp. For example, if a 16 ms exchange places that timestamp
2 to 3 ms after the request began, the remaining 13 to 14 ms include worker
serialization, transit, parent scheduling and decoding. Neither interval
isolates the responsible process. Only durations are printed. A failed read,
wide bracket or inconsistent clocks leave the split unavailable. No estimate
can reinstate the request or cause another trigger.
The clock-rate relationship is assumed stable during the two-second transaction; this is not a
measured sensor timing calibration or a guarantee across suspension.

The parent then sends `capture` with conservative child-monotonic not-before and deadline
bounds. A fresh sync is mandatory. By default the worker requests 640x480 RGB888 at 15 Hz. It uses finite
250 ms SDK request waits, discards queued/pre-trigger exposures and returns one JPEG at
quality 85. It releases every acquired request, including failed metadata/encoding paths, and cancels
pending SDK jobs before stopping and closing the camera after a request timeout.
`SensorTimestamp` names the first sensor row and uses Linux `CLOCK_BOOTTIME`; the worker
samples BOOTTIME inside a bracket of MONOTONIC reads to map it. It rejects missing/future
metadata, frames older than 500 ms and clock sampling uncertainty over 5 ms. The conservative
not-before check subtracts exposure duration and timing uncertainty. Exposure is retained in
microseconds. ACK time is after encoding, not shutter time.

The parent enforces a two-second capture deadline and one pending operation.
The default limits are 512 KiB of JPEG and 750,000 characters per inbound buffer.
The explicit full still allows 8 MiB of JPEG and 12,582,912 characters.
The same clock and deadline checks apply to both modes. It checks strict base64, JPEG envelope and
encoded dimensions, exact sequence/session/boot identity, ordered timestamps and uncertainty.
The JPEG header check is not a full pixel decoder or untrusted media sanitizer. A timeout,
malformed packet, stream exit, cancellation or explicit close retires the adapter and rejects
pending work. The parent sends SIGTERM and escalates to SIGKILL after one second; the Linux
worker also installs parent-death handling. An ambiguous shutter outcome is never retried.
Reopen explicitly to acquire a new camera session. Process evidence is a driver declaration,
not cryptographic attestation of physical hardware.

Primary contracts: [libcamera control definitions](https://github.com/libcamera-org/libcamera/blob/master/src/libcamera/control_ids_core.yaml)
and [Picamera2 request lifecycle](https://github.com/raspberrypi/picamera2/blob/main/picamera2/picamera2.py).
These references explain SDK contracts; they are not evidence that our Pi adapter was run.

## Pose association and calibration limits

The bounded timeline retains at most 128 snapshots and five seconds. It accepts only healthy,
current tilt and local NED position, finite normalized quaternion, valid origin/datum and
monotonic estimator epochs. It preserves IMU and GNSS measurement times and the position
prediction epoch. Replayed epochs, clock reversal, estimator reset, boot/evidence/origin changes
and unhealthy records invalidate in-flight association. Copies prevent later estimator mutation
from rewriting capture evidence. Hardware captures require handshake-backed estimator evidence;
fixtures require fixture evidence. Local clock and snapshot high-water marks survive clears.

Association selects the nearest qualified snapshot within 40 ms including camera clock
uncertainty, with attitude within 80 ms. It does not interpolate or extrapolate camera pose.
A newer ACK receipt must not replace exposure time. GNSS position may be predicted from a
measurement up to 1.5 seconds old; its original epoch remains visible. No snapshot qualifies
when no bounded match exists. Relative yaw is not absolute heading. Every result retains
`georeferenced: false`, `sensorTimingCalibrated: false`, `cameraExtrinsicsCalibrated: false`
and `physicalFlightEnabled: false`. Camera intrinsics, distortion, rolling shutter, lever arm,
boresight and absolute heading must be measured before survey georeferencing is claimed.

## Bus contracts and remaining payload inventory

`validatePayloadBus` validates configuration only. All bus contracts bound timeout to 2 seconds,
transfer to 512 KiB and queue depth to one. No generic bus executor is exposed. The GPIO, PWM
and DShot contracts include inactive/neutral settings; specifying them does not enable writes.
These are application configuration envelopes, not hard real-time guarantees from Linux.

| Contract | Configuration | Implementation |
| --- | --- | --- |
| CSI | IMX500 model and Pi connector | Camera acquisition adapter; physical test pending |
| SPI | Controller, chip select, mode, clock | Contract only |
| I2C | Controller, non-reserved 7-bit address, clock | Contract only |
| UART | Device and baud | Contract only |
| CAN / DroneCAN / Cyphal | Interface, bitrate, node ID | Contract only; no serialization/driver stack |
| GPIO | Chip, line, inactive level | Contract only |
| PWM | Frequency, minimum/maximum/neutral pulse | Contract only |
| DShot | 150/300/600 rate, zero neutral command | Contract only |
| Power monitor | Transport, voltage/current bounds, calibration ID | Contract only |

`payloadInventory` tracks camera, gimbals, LiDAR/rangefinders, thermal/multispectral cameras,
ESC telemetry, grippers/winches, relays/lights, transponders, sampling payloads and power monitors.
Candidate transports do not imply supported vendor devices. Their work remains under #8 and
its dependent domain issues, including [survey #18](https://github.com/stacksjs/drone/issues/18),
[LiDAR #19](https://github.com/stacksjs/drone/issues/19), [sampling #14](https://github.com/stacksjs/drone/issues/14)
and [gimbals #26](https://github.com/stacksjs/drone/issues/26).

## Owned angle-source authority

`createGimbalAuthority(configuration)` in `resources/functions/drone/payloads/gimbal-authority.ts` is a pure owned-library manager with exactly `step(observation, command?)`, `snapshot()` and `retire(nowMs)`. Configuration selects one immutable operator or autonomy writer, session, epoch, reference and symmetric relative-joint travel. Inputs are closed plain enumerable own data; dense three-angle tuples are copied, with proxy/accessor refusal before invoking caller code. Constructor rejection is the fixed `gimbal-authority-input` TypeError. Invalid runtime observations or safely attributed selected commands inhibit with a closed code instead of printing caller detail.

Commands are relative BODY_FRD joint roll/pitch/yaw radians, not rates or world/body lock modes. Selected scope, increasing positive uint32 sequence and issue epoch, age at most 100 ms, an integer 20..100 ms lease and exact travel must qualify. Out-of-range angles are refused, never wrapped or clipped. A safely identified foreign writer, or an unattributed malformed packet, cannot replace the selected angle, advance its watermark or refresh its issuance expiry. An identified malformed selected packet latches even before authority is granted. Valid selected input while ungranted stays waiting without accepting or leasing. Local source tags convey provenance, not authentication or cross-restart replay protection.

A live step first validates observation structure, monotonic integer clock, a maximum 40 ms policy gap and the 4,096-observation cap. Successful preflight then orders manual override, explicit neutral, revoked active vehicle authority, reference change, active source expiry and packet consideration. Exact expiry wins before a renewal. Terminal steps are inert and cannot grow counters or resume. An inhibited decision has no current angle and requests zero torque; its last accepted token remains historical. Snapshots never advance a clock or renew a lease and are detached from caller mutations.

Normal `retire` closes without using a goal or consuming an observation, even after an expired historical lease or large gap. A valid nondecreasing close records `session-retired`; an invalid close while waiting/active latches `gimbal-clock-discontinuity` at a null event time. Invalid close while inhibited is unchanged; a later valid close preserves the first fault; retired calls remain inert. Only live `step` enforces lease/gap before goal use. This deliberate-close distinction provides no independent watchdog.

Snapshot JSON plus LF is capped at 8,192 bytes; decisions at 12,288, with finite counters and at most 16 transitions. These are representation bounds. [Managed Cinema](cinema.md#owned-selected-gimbal-source) connects the admitted angle to the existing delayed-encoder PD and plant, and exercises source expiry at a real exposure/ACK tie. The public pure tests of manual/neutral commands establish only directive/latch behavior. No physical gimbal bus, source handoff, sticks, authenticated writer or host-death neutralization is implemented; the hardware inventory and original issue criteria remain open.

## Acceptance still required on hardware

1. Record Pi/OS/SDK versions, actual IMX500 identity, cable/connector, power and thermal state.
2. Capture real images and paired live owned-estimator data. Measure first-row latency and clock
   offset under CPU load, dropped frames, suspension and worker/host restart using an independent
   reference such as a timestamped LED and logic analyser. Do not infer these from ACK receipt.
3. Measure camera intrinsics/distortion, exposure/rolling-shutter timing, body-to-camera mount,
   heading reference and pose error before metric imagery or survey collection.
4. Exercise missing/loose ribbon, wrong/multiple device, camera already owned, power interruption,
   encoding failure, process death, timeout and cancellation. Confirm resource release and no retry.
5. Gate any later bus/actuator driver on electrical wiring, power limits, neutral/reset behavior,
   bounded command/ACK tests and independent authority interlocks from #2/#3/#6.

The retained [fixture evidence](https://github.com/stacksjs/drone/blob/main/docs/payload-evidence.json) records all five bench scenarios.
Tests cover a scripted real child-process transport, faulted camera fixtures, SDK
boundary stubs and the owned sensor/estimator path. None is physical camera, HIL or flight evidence.
