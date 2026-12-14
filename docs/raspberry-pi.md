# Raspberry Pi 5 bring-up

Target: Pi 5, 8 GB, Raspberry Pi OS Lite 64-bit. Use Ethernet for the first bench session.
Keep propellers removed during bench integration. This release receives physical telemetry only.
Track the first aircraft setup and measured bench results in the [commissioning issue](https://github.com/stacksjs/drone/issues/112).

For a self-contained CLI trial, [install a private ARM64 bench bundle](farm-companion.md).
Build on a trusted, clean Linux ARM64 checkout as a non-root user. Use the frozen
dependencies and app setup below. The build host needs GNU tar, gzip and coreutils.

```sh
set -eu
build_dir=$(mktemp -d)
bun run runtime:cli
bun scripts/qualify-farm-install.ts > "$build_dir/qualification.json"
bun scripts/package-farm-companion.ts "$(git rev-parse HEAD)" "$build_dir/qualification.json" "$build_dir/transfer"
```

The builder checks the executable against the qualification receipt, packages
an explicit file list, extracts it outside the repository and verifies the installed
CLI on synthetic examples through the generated installer. It also tests a
damaged transfer. Copy the matching `.sh` and `.tar.gz` to the Pi and
supply the printed `installerSha256` independently. No deployment, autostart,
web server, camera installation or hardware access occurs. CI rehearses this
on Ubuntu ARM64. The source installation remains necessary for the web interface.

## Source installation and hardware checks

1. Install the Active Cooler, microSD and camera cable with power disconnected. Image the card using
   Raspberry Pi Imager, enable SSH with your own key and a non-default account, then boot on the official
   bench power supply. Identify the board with `cat /proc/device-tree/model`.
2. Install Bun for Linux ARM64 using the [official Bun installation instructions](https://bun.sh/docs/installation).
   Use Bun 1.4.4 and check `bun --version` before installing dependencies. Install Git through the
   OS package manager. Use a service account with serial-device access for receive-only telemetry.
3. Clone `https://github.com/stacksjs/drone`, then `bun install --frozen-lockfile`, copy `.env.example`
   to `.env` and run `./buddy key:generate`. Run `bun run simulate` before connecting a flight controller.
4. Validate the camera independently with Raspberry Pi's [AI Camera guide](https://www.raspberrypi.com/documentation/accessories/ai-camera.html)
   or [camera software guide](https://www.raspberrypi.com/documentation/computers/camera_software.html).
   `rpicam-hello --list-cameras` lists detected cameras. The [camera pipeline](camera-tracking.md) now consumes IMX500 frames/detections; its on-device validation remains pending.

Run `./buddy farming:bench examples "$HOME/pi-farm-check" --pi-health`
with an unused destination to capture the [Pi 5 firmware readings](farm-companion.md#record-raspberry-pi-5-health-during-the-farm-bench).
Keep the receipt with the OS image version, Drone commit, power supply,
cooling and ambient conditions. Keep this record separate from the
subsequent physical sensor and aircraft observations.

Before connecting an airframe, verify the source installation on the Pi with the checked-in
fictional farm requests. Each collection writes a new private destination.

```sh
uname -m
bun --version
./buddy farming:plan examples/farming-plan.json
check_dir=$(mktemp -d)
./buddy farming:collect examples/farming-collection.json "$check_dir/collection"
test -f "$check_dir/collection/attempt/manifest.json"
```

Expect `aarch64`, Bun 1.4.4 or later, a planning preview and a completed synthetic collection
with `physicalFlightEnabled: false`. Run `./buddy dev --frontend` to open `/mapping` and
`/agriculture` on the frontend. A Pi installation check does not verify the camera, power,
telemetry or bundled aircraft configuration. Record those observations when commissioning the kit.

### Verify a collection on another machine

Keep the original delivery JSON and its `attempt.manifestSha256` separately from
the collection. Transfer the complete private directory to the receiving account.
From a checkout of Drone on that machine, supply the digest from the delivery.

```sh
./buddy farming:verify "$collection_directory" "$attempt_sha256" --summary
```

The verifier checks the original bytes and recomputes the dataset and decisions.
One arithmetic model must explain the v1 plan and every replayed target. New
surveys use a scaled vector length. Older macOS recordings can use the direct
sum of squares. Independently simulated camera poses can still differ between
machines, so compare verification summaries for the same collection. A matching
digest alone cannot authenticate the producer.

### Compare the installed source and compiled commands

Before connecting USB hardware, run these checks from the repository root.
The serial fixture needs a C compiler and Linux development headers.

```sh
bun run runtime:cli
bun scripts/qualify-farm-install.ts
bun test tests/unit/serial-telemetry.test.ts
DRONE_SERIAL_TEST_CLI="$PWD/storage/runtime-build/cli/drone" bun test tests/unit/serial-telemetry.test.ts
```

The installation check makes a temporary copy of the executable outside the
checkout. Buddy and the executable each plan and collect the fictional field.
Each then verifies the other's retained data and compares the sample scouting
and ground records. The JSON receipt includes the OS, architecture, Bun version,
executable digest, two distinct attempt digests and a common dataset digest.
Save it with the Git revision and board model. Temporary collections are removed
after the check. Keep the separate collection above for a later inspection.

The `farm-linux-arm64` CI job runs these commands on an Ubuntu ARM64 runner.
The serial tests use a Linux pseudo-terminal to check incoming frames, zero
outbound data, terminal restoration and disconnect. A physical Pi OS boot,
the controller's actual USB device and a camera still need bench evidence.

## Owned runtime development

Continue with the [owned runtime bench](runtime.md#run-the-native-host-harness),
using its CMake, C++17 and CTest prerequisites on a development host. The host
harness exercises the kernel and Pi protocol with synthetic samples and neutral
outputs. Follow the separate Pico 2 and [sensor bench](sensors.md) guides when
adding those boards. Pi camera acquisition and physical board measurements still
need their own on-device validation. ArduPilot and PX4 are optional drivers.

## Optional flight-controller telemetry

Use this path when you want receive-only telemetry from an independent flight
controller. It is separate from developing the owned runtime and does not enable
physical flight commands.

5. Keep the X500 kit's supplied PX4 firmware for the initial telemetry check, or use the
   matching ArduCopter profile if the Pixhawk already runs ArduCopter. Connect the autopilot
   to the Pi over USB using the exact connector on your board, then identify its
   stable `/dev/serial/by-id/...` device. Grant the service account the OS's serial-device permissions.
6. Open the controller directly with the Pi's Linux serial receiver. Close other programs using
   that tty first. The receiver uses the OS's `/usr/bin/stty` to configure the port.

   ```sh
   ./buddy telemetry:receive px4 --serial /dev/serial/by-id/YOUR_CONTROLLER
   ```

   Replace the device path with the actual USB identity. The default serial settings are
   115200 baud, 8 data bits, no parity, one stop bit and no flow control. Select `--baud`
   to match a rate required by the endpoint. The receiver uses a read-only descriptor and sends no
   MAVLink bytes. It prints JSON once per second and reports the oldest component receipt time, or
   `null` while a component is missing. A disconnect ends the session. After reconnecting the device,
   run the command again to establish a new telemetry scope.

   Where a local router already owns the tty, use `./buddy telemetry:receive px4 --port 14551` with
   its existing loopback UDP feed.
7. Ensure HEARTBEAT, SYS_STATUS and LOCAL_POSITION_NED arrive at suitable rates. A bench controller
   may have no local EKF position. That is an expected unavailable estimate, not permission to invent it.
   The receiver expects system/component IDs 1/1. Use `./buddy telemetry:receive ardupilot` for
   ArduCopter. See the [driver contract](drivers.md) for firmware-specific mode interpretation.
8. After bench operation works, design and inspect the fused regulated Pi power harness and mechanical
   mounting. Measure loaded voltage, current, thermal behavior and centre of gravity. Check the Pi's
   undervoltage/throttling diagnostics under CPU and camera load before considering flight.

## Wiring responsibilities

- Battery XT60 feeds the supplied flight-controller power module and airframe power distribution.
- A separate protected regulator branch supplies the Pi. The Pixhawk telemetry port does not power it.
- Receiver uses the Pixhawk's documented full UART/CRSF wiring and correct supply voltage; do not plug
  CRSF UART wires into an SBUS-only socket. Configure and verify the matching serial protocol through
  current [ArduPilot CRSF documentation](https://ardupilot.org/copter/docs/common-crsf.html).
- USB carries Pi/autopilot data. Avoid feeding one supply backwards through the other's USB VBUS.
- Camera uses the Pi CSI connection. Keep its ribbon away from propellers, power wiring and vibration.
- GPS/compass mount away from high-current wiring and magnets. Calibrate after the final mounting.

The Pi application is not automatically started at boot in this release. Build a supervised service
with explicit device permissions, logging and watchdog behavior only after the bench integration is
reproducible. Do not expose MAVLink UDP or actuator APIs to the Internet.
