# Pi AI Camera tracking

Implemented: an IMX500/Picamera2 acquisition bridge, TypeScript image-space tracking, explicit target
selection, short-term continuity confirmation, loss latching, preview, and an authenticated Stacks operator UI.
Physical camera operation still needs the on-device validation issue. No Pi or camera is connected to
the development machine used for this implementation.

## Start on your Pi 5

Install current Raspberry Pi OS 64-bit packages using the [official AI Camera guide](https://www.raspberrypi.com/documentation/accessories/ai-camera.html):

```sh
sudo apt update
sudo apt install imx500-all python3-picamera2 python3-opencv
```

Follow the official reboot/firmware setup instructions. This bridge supports only the installed
`imx500_network_ssd_mobilenetv2_fpnlite_320x320_pp.rpk` model under `/usr/share/imx500-models/`.
It expects that model's postprocessed boxes/scores/COCO classes, with person class 0. Arbitrary RPK
models have different tensor contracts and are deliberately not accepted as user-selected paths.

### Check the installed camera packages

From the source checkout, run the following without a connected camera.
Use the distribution packages above. This optional check targets the
specific package set below and opens no sensor.

```sh
dpkg-query -W python3-picamera2 python3-libcamera python3-opencv imx500-models imx500-firmware
/usr/bin/python3 tests/hardware/check_imx500_sdk.py -v
```

On December 16, 2026 the check passed as a regular user on Debian Trixie
ARM64 with the signed Raspberry Pi repository enabled. Picamera2 0.3.39-1,
python3-libcamera 0.8.0+rpt20261104-1, python3-opencv 4.10.0+dfsg-5,
imx500-models 1:1.0.0-1 and imx500-firmware 0.FF23+3 were installed.
The model SHA-256 was
`c7d92dd1e6dce90ac22aa8d34a8f115ed2505021987aa25dcdfad182409d526c`.
The test uses that digest and the package's private model parser so that
it can read the actual RPK without uploading firmware. Review any package
or model change before updating this test. The parser emitted a jsonschema
metaschema deprecation warning. Check it again after SDK updates.

The check exercises the SDK tensor decoder, coordinate conversion and JPEG
codec with synthetic inputs. The rejected crop test deliberately sends the
SDK request to a non-camera descriptor. Expect an ioctl error and two
passing tests. No camera, driver timing or real detection was validated.

### Connect to the camera page

Generate a unique local operator secret, for example:

```sh
bun -e 'console.log(Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString("hex"))'
```

Save that value as `DRONE_CAMERA_TOKEN` in your ignored `.env`, or export it before starting Buddy.
Do not commit the token. Start `./buddy dev`, open `/camera`, and enter the same secret. Choose
**Start Pi AI Camera**, wait for firmware loading and fresh inference, then select a displayed person.
For development without a camera, choose **Start replay**. Replay is labelled as a schematic and does
not pretend to supply camera footage. Use SSH forwarding for remote access; if using a network service,
put it behind authenticated HTTPS. The raw camera API is not intended as a public service.

The worker uses `/usr/bin/python3` and OS-provided Picamera2/OpenCV. A trusted server administrator may
set `DRONE_CAMERA_PYTHON` to another compatible interpreter. No request can change the executable or
model path. Avoid pip-overriding Raspberry Pi's NumPy/libcamera stack inside the OS interpreter.

## Selection and loss semantics

1. New detections only populate selectable candidates. They do not choose a target.
2. Selection is bound to a session epoch, frame sequence and candidate token. Recent displayed frames
   are associated through intervening frames so normal UI/processing latency does not select a new box.
3. Three consistent observations confirm a lock. Matching uses image overlap, bounded centre displacement,
   area ratio and confidence. It is a conservative geometric association, not biometric identity.
4. No plausible match, multiple plausible matches, poor confidence, malformed data, source failure,
   clock discontinuity or more than 500 ms without fresh inference invalidates the lock.
5. A lost lock stays lost even after people reappear. The operator must explicitly select again.
6. Stop clears the session and selection. A restart gets a new epoch; old clicks and callbacks cannot
   choose a candidate in the new session.

Geometric association can drift to a visually overlapping person without a detectable ambiguity.
This implementation does not guarantee human identity through occlusion or crossings. Appearance-based
tracking and measured re-identification behavior are separate roadmap work. It does not identify names,
store face templates, or record images to disk by default.

## Freshness and hardware contract

The worker captures a Picamera2 request, reads its sensor timestamp and IMX500 inference frame counter,
extracts detections, maps boxes through `convert_inference_coords`, encodes a bounded 640 x 480 JPEG,
and emits one NDJSON packet for each new inference result. Repeated inference counters and absent
output tensors do not refresh detections. Every camera request is released, including error paths.

The tracking worker requires a 320 × 320 object detection model with
`person` as class zero. After startup it checks that Picamera2 recorded the
centered 3040 × 3040 crop at (508, 0). The SDK can log a failed driver
request and return with the previous rectangle. A missing, offset or
full-sensor crop ends the worker before the first preview. Inspect the
driver diagnostics and restart explicitly. This is a software configuration
check only. Verify the actual crop against a test chart on the Pi.
The separate mapping still worker loads no inference network.

The worker checks the [Picamera2 IMX500 metadata layout](https://github.com/raspberrypi/picamera2/blob/ae3f32ff8c80417f51d7e041dfbc1a71f9ee43d6/picamera2/devices/imx500/imx500.py).
This contract requires a 712-byte structure with the single-byte
`frameCount` at offset 708. Verify the packaged SDK and actual firmware
on the Pi. A different layout requires explicit qualification. A duplicate
counter is skipped even if the previous frame lacked output tensors.
The receiver requires a strictly increasing sensor timestamp and contiguous
worker packet sequence starting at 1. Counter advances of 1 through 127
modulo 256 are accepted, including 255 to 0. A repeated, regressed or
ambiguous counter reaching the receiver retires the session. An extended
gap can require an explicit restart. This checks ordering only.
It cannot prove inference identity.

### Camera clock and Linux regression test

Install the TypeScript receiver and Python bridge from the same revision.
Tracking protocol v2 carries `sensorBootNs` as decimal text so long uptimes
preserve nanoseconds. It includes the original 8-bit `inferenceCounter`.
The separate still-payload sync protocol is unchanged.

[libcamera SensorTimestamp](https://github.com/raspberrypi/libcamera/blob/main/src/libcamera/control_ids_core.yaml)
uses the first row's exposure on Linux CLOCK_BOOTTIME. On 64-bit
glibc Linux ARM64 or x86-64, the Bun receiver reads that clock using
[dlopen](https://bun.com/docs/runtime/ffi) and `clock_gettime` after
receiving and parsing the worker line. Missing clock access, negative age
and age over 500 ms fail the receiver. Subtracting sensor time from the
host boot clock includes acquisition, JPEG encoding and pipe delays.
Subtract that age from the immediately preceding local `performance.now()`
sample for the tracker. Any scheduling delay between clock reads makes the
frame appear older. Bun's process-relative `process.hrtime.bigint()`
cannot be compared directly with Python host monotonic timestamps.
No wall time, worker-provided clock offset or network source is used.
The result measures sensor age at receipt. It cannot measure the
inference pipeline delay before a result is attached to that sensor frame,
or latency to the operator's display.

Run these from the source checkout with Bun 1.4.4 and system Python 3.

```sh
python3 -m unittest discover -s tests/hardware
bun test tests/unit/camera-clock.test.ts
```

The Linux-only cases run the production Python worker through a local
process pipe with test substitutes for the sensor, Picamera2 and OpenCV.
The fixture exercises repeated counters, missing tensors, counter wrap,
low confidence, delayed encoding, regression, stalls, abrupt exit and restart. It checks that
a lost selection cannot silently recover. It does not require the camera
or the real model. Keep the [on-device work](https://github.com/stacksjs/drone/issues/29)
open for version checks, sustained measurements and camera disconnects.

Picamera2 is the small hardware-language exception. Selection policy, tracking, sessions, API, UI,
protocol validation and all drone logic remain TypeScript under `resources/functions/drone/`.

## API and motion boundary

`GET /api/camera/state` and `POST /api/camera/command` require an explicit bearer token even in
local development. Tokens are not accepted in cookies or URLs. Responses are private/no-store.
Commands are start, stop, select, clear and replay-only fault injection. The JSON mutation Action
skips cookie CSRF because it accepts only explicit bearer authorization and uses no cookie authority.
It authenticates before reading the body and limits the original UTF-8 stream to 2048 bytes.

The browser stores its token in memory, polls without caching, and discards responses from older
requests after a command or disconnect. Disconnect closes the tab connection; **Stop source** stops
the shared source for all operators. Single-operator arbitration and leases are future work.

A confirmed observation contains normalized horizontal/vertical image errors. It supplies no position
in metres, depth, velocity, heading, camera calibration or GNSS coordinates. It is deliberately not
assignable to the flight `Target` interface. On loss, observation is null. To use a visual lock as an
additional motion interlock, wrap it with `createVisualLockGuard` and pass that guard to the controller
while supplying an independently calibrated/paired metric target. No web command here arms or moves a vehicle.

References: [Raspberry Pi AI Camera documentation](https://www.raspberrypi.com/documentation/accessories/ai-camera.html),
[official Picamera2 IMX500 helper](https://github.com/raspberrypi/picamera2/blob/main/picamera2/devices/imx500/imx500.py),
[official object detection example](https://github.com/raspberrypi/picamera2-examples/blob/main/examples/imx500/imx500_object_detection_demo.py).
