# Raspberry Pi 5 bring-up

Target: Pi 5, 8 GB, Raspberry Pi OS Lite 64-bit. Use Ethernet for the first bench session.
Keep propellers removed during bench integration. This release receives physical telemetry only.
Track the first aircraft setup and measured bench results in the [commissioning issue](https://github.com/stacksjs/drone/issues/112).

For a self-contained CLI trial, [install a private ARM64 bench bundle](farm-companion.md).
Build on a trusted, clean Linux ARM64 checkout as a non-root user. Use the frozen
dependencies and app setup below. The build host needs GNU tar, gzip, coreutils, /usr/bin/python3 and a C17
compiler with Linux development headers and libutil. The camera fixture
uses Python and the serial fixture compiles a pseudo-terminal peer. For a
minimal Debian 13 builder install `python3 gcc libc6-dev` alongside the
archive tools. The synthetic installer on the Pi needs neither compiler
nor Python.

```sh
set -eu
build_dir=$(mktemp -d)
bun run runtime:cli --farm-ui
bun scripts/qualify-farm-install.ts > "$build_dir/qualification.json"
bun scripts/package-farm-companion.ts "$(git rev-parse HEAD)" "$build_dir/qualification.json" "$build_dir/transfer"
```

The builder checks the executable against the qualification receipt, packages
an explicit file list, extracts it outside the repository and verifies the installed
CLI on synthetic examples through the generated installer. It also tests a
damaged transfer and the installed still worker with simulated vendor modules. Copy the matching `.sh` and `.tar.gz` to the Pi and
supply the printed `installerSha256` independently. The build check starts and stops a local farm server. Installation on
the Pi does not start it, install camera packages or access hardware. CI rehearses this
on Ubuntu ARM64. For a separate physical [still capture](farm-companion.md#check-one-pi-ai-camera-still-on-the-bench), install the vendor packages on the Pi. Open the [packaged workspace](farm-companion.md#open-the-farm-workspace)
locally or use a laptop over SSH with Pi OS Lite.

## Contents

- [Source installation and hardware checks](#source-installation-and-hardware-checks)
- [Owned runtime development](#owned-runtime-development)
- [Check HomeOS startup on a separate Pi 5 card](#check-homeos-startup-on-a-separate-pi-5-card)
- [Test the HomeOS heartbeat receiver in QEMU](#test-the-homeos-heartbeat-receiver-in-qemu)
- [Check Pi 5 board identity in a HomeOS guest](#check-pi-5-board-identity-in-a-homeos-guest)
- [Optional flight-controller telemetry](#optional-flight-controller-telemetry)
- [Measure the receive-only serial link](#measure-the-receive-only-serial-link)
- [Review a saved PX4 pilot source](#review-a-saved-px4-pilot-source)
- [Wiring responsibilities](#wiring-responsibilities)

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

With the camera installed and calibrated, repeat the
[series check with Pi health enabled](payloads.md#check-pi-health-with-the-camera-running).
Keep the camera load measurements separate from the synthetic farm bench.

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

Expect `aarch64`, pinned Bun 1.4.4, a planning preview and a completed synthetic collection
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
outbound data, terminal restoration, heartbeat expiry after a duplicate
heartbeat with further battery and position traffic, and detach after
all three streams have started. Before sending test bytes, the peer reads
the slave's terminal settings independently. Across seven sessions it
checks both speeds at 57600, 115200, 230400, 460800 and 921600 baud,
eight data bits, no parity, one stop bit, no software or hardware flow
control, no echo and noncanonical input. A pseudo-terminal does not
pace bytes at those rates or measure USB throughput. A physical Pi OS boot,
the controller's actual USB device and a camera still need bench evidence.

## Owned runtime development

Continue with the [owned runtime bench](runtime.md#run-the-native-host-harness),
using its CMake, C++17 and CTest prerequisites on a development host. The host
harness exercises the kernel and Pi protocol with synthetic samples and neutral
outputs. Follow the separate Pico 2 and [sensor bench](sensors.md) guides when
adding those boards. Pi camera acquisition and physical board measurements still
need their own on-device validation. ArduPilot and PX4 are optional drivers.

## Check HomeOS startup on a separate Pi 5 card

The [HomeOS serial build](https://github.com/home-lang/home-os/blob/0dc9f13750264727542bdf1df3894440eddcc8ee/docs/RASPBERRY_PI_5.md#build-a-serial-disk-image)
is a standalone Model B boot diagnostic. Keep the Linux farm card separate
and leave the aircraft disconnected. Use the matching
[host checker](https://github.com/home-lang/home-os/blob/0dc9f13750264727542bdf1df3894440eddcc8ee/docs/RASPBERRY_PI_5.md#capture-the-first-physical-boot).
The five-line sequence reports kernel entry, receipt of a device tree
address, debug RX configuration, counter frequency and counter progress.
The kernel stops after this output. The host rejects a missing RX line,
a second boot, a stalled counter or an incomplete final line.

In that HomeOS checkout, use a fresh private build directory and run
`./scripts/build.sh pi-image --target=rpi5 --profile=serial` with the
linked toolchain. The 513 MiB disk image contains a single FAT32 partition.
Writing it erases the selected drive. Use only a blank spare microSD.
With Home 9724bc1 Debug, Zig 0.17.1 and the default timestamp, two builds
produced the same SHA-256 for `home-os-rpi5-serial.img`:

```text
8e64fc08170f39687644d04de9a8a59c934efadab1f98cfe0f6b2b87b0b5bae0
```

All five files matched after independent extraction. The recovered kernel
passed 13 emulated tests. Physical boot is pending. This image provides
no farm application, aircraft telemetry or command path.

When the checker exits with code 5, keep the full capture private. A
missing device tree message means the kernel received a zero address.
A frequency below 1000 Hz or a counter that failed to advance prevents
the timing check from passing. A later banner in the same capture cannot
clear an earlier failure. Check the first diagnostic before repeating.

For a host rehearsal, build the serial profile in that HomeOS checkout.
Use the same `PROJECT_BUILD_DIR` for the build and the first command below.
Install Unicorn 2.1.4 and LLVM tools on the host.

```sh
python3 -B scripts/pi/test-pl011.py
python3 -B scripts/pi/test-serial.py
```

The first test runs the staged Pi kernel against emulated registers and
passes its output to the boot reader. It also checks a disabled transmitter
and a transmitter interrupted before the final newline. The second runs
the capture command on a pseudo-terminal and checks that a later valid
banner leaves the first failure visible. Neither test needs a controller.

Both `debug RX enabled` and `debug RX unavailable` are valid observations.
The check reads the UART10 control register without consuming queued data.
An enabled result cannot establish that a byte can reach the board. Keep
the debug port reserved for the console. Neither this test nor the separate
virt receiver verifies a controller link, physical boot on your board,
the farm application on HomeOS or authority to fly.

## Test the HomeOS heartbeat receiver in QEMU

[HomeOS revision e70d8e0](https://github.com/home-lang/home-os/commit/e70d8e0ba7eb42009d4791370937abd70252c37f)
includes a separate Home kernel entry for the QEMU virt board. Keep using
Linux ARM64 for the farm CLI. The Home kernel fixture has no application
runtime or Pi transport. Do not install this test image on a Pi.

Run from the Drone checkout with a separate HomeOS checkout, the Home
compiler at [9724bc1](https://github.com/home-lang/home/commit/9724bc1f23430c0593c7ea9e039de6f94bda6d83)
in Debug mode, Zig 0.17.1 and QEMU 10.2.2.

```sh
HOME_COMPILER=/path/to/home ZIG=/path/to/zig \
  bun scripts/qualify-homeos-heartbeat.ts /path/to/home-os
```

The test assembles the existing virt boot entry and links the strictly
checked Home receiver, monitor, PL011 receive driver and architecture module.
The guest excludes the debug transmitter. Disabled external reception or
internal loopback produces a receive fault before reading the data register. The host sends MAVLink bytes
to the emulated PL011, compares the results with the same receive-only
stream used by the Linux serial reader,
and requires zero bytes returned on serial. The host reads a separate
test page at guest address `0x41000000`. The first word reports waiting
(1), matched (2), expired (3), changed profile (4), receiver fault (5) or rejected clock (6).
The following five 64-bit words record consumed bytes, last accepted
heartbeat counter, sequence plus one, heartbeat count and expiry counter.
Offsets 48 through 79 store battery sequence plus one, percentage byte
(255 means unavailable), receipt counter and count as 64-bit words.
Offsets 80 through 103 store the last position boot time, receipt counter
and count in the same format. Six little-endian Float32 values at 104
give LOCAL_NED position in metres and velocity in metres per second.
Down is positive. The fixture uses one fixed simulated local origin.
Offset 128 holds the oldest of the three receipt counters, or zero
while incomplete and after a terminal fault.

One boot tests a serial line fault. The host establishes a heartbeat,
battery and position, then sends the first eight bytes of another frame.
It uses [QEMU's multiplexer](https://github.com/qemu/qemu/blob/v10.2.2/chardev/char-mux.c)
to inject a break into the [emulated PL011](https://github.com/qemu/qemu/blob/v10.2.2/hw/char/pl011.c).
The guest must enter state 5, clear freshness and invalidate the monitor
sample without counting another byte or heartbeat. The harness escapes
literal Ctrl-A bytes on that boot only. This test uses no physical port.

Use [HomeOS 75241b8](https://github.com/home-lang/home-os/blob/75241b8a46eaffe40ffbc36fb88372f7dd526a44/docs/RASPBERRY_PI_5.md#check-time-spent-assembling-a-frame)
for the matching report layout. The receiver fault code is at offset 408.
A break must produce 0x14 from the data register or 0x34 from raw status.
Offset 416 holds the longest observed frame span in raw guest ticks.
Earlier builds stored frame bytes at 408 or 416. The harness keeps both
words out of timeout dumps. Frame storage now starts at 424.

Three boots hold back all but the first byte of a heartbeat, battery or
position frame for 1.1 seconds. A local span over one second must end
reception in state 5 with the UART error word still zero. The monitor
invalidates the sample. Neither the delayed frame nor the heartbeat
queued behind it can update the counts. The host replays the measured
span through the [Linux serial receiver](#reading-the-accepted-stream-timings).
In separate MAVLink 1 and 2 tests the old prefix has a failed checksum.
A new heartbeat recovered from the failed checksum keeps its own time.

To check the deadline during a register read, set `HOMEOS_TEST_PYTHON`
to the absolute path of a Python interpreter with Unicorn 2.1.4 and put
`llvm-nm` and `llvm-objcopy` on PATH. The same command then runs the
HomeOS register test on the exact linked ELF before the serial probes.
It checks both deadlines at 54 MHz, 62.5 MHz and 1,000,000,001 Hz.
A first heartbeat assembled in exactly one second may match. One tick
later the receiver faults. A new heartbeat at exactly 1.5 seconds may
renew the session. One tick later the previous heartbeat expires. The
guest counts the drained byte and preserves the previous receipt and
sequence. No device is required.

The guest now measures each frame from the start of the first byte's
poll through completion of the poll that enables decoding. This covers
stalls during register reads. The receipt uses the second tick. Latency
before the first poll remains unknown. In one run of the original mixed
simulation from [#123](https://github.com/stacksjs/drone/issues/123),
the longest spans were 3.376 ms at 54 MHz and 5.485 ms at 62.5 MHz.
Each guest consumed all 8,780 packets, matched 20 heartbeats, 100 battery
and 600 position reports and transmitted zero bytes. Those measurements
depend on host scheduling and do not predict a physical link's latency.
Physical position health and flight commands remain disabled.

In the linked ARM64 driver tests a pending raw overrun stops reception
before reading the queue, even when it appears empty. A new error during
the read invalidates the byte. The QEMU break exercise tested the data
register path. Neither test establishes how the physical Pi buffers
incoming traffic or behaves when a cable is removed.

The [guest position timing report](https://github.com/home-lang/home-os/blob/20f9b8bd5ed0baf2a976d097110d30ffb97ed5b3/docs/RASPBERRY_PI_5.md#position-timing-in-the-emulator)
uses offsets 256 through 295. Earlier kernels stored frame bytes there
and cannot run this check. The small stepwise probes compare the guest's
running offsets and peaks against all earlier accepted positions using
exact integer arithmetic. The timing boot uses 1,000,000,001 Hz to catch
rounding, introduces a pause across a boot-time wrap, then advances source
time enough to exhaust the diagnostic range. Timing must stay unavailable
after that error while valid positions and heartbeat expiry still work.

At offset 136 a 64-bit mask reports which local receipts are within
Drone's default 1,000 ms telemetry window. Bit 0 represents heartbeat,
bit 1 a reported battery percentage from 0 to 100, and bit 2 position.
A new unknown percentage immediately clears bit 1. Repeated sequences
and repeated position boot times cannot renew the corresponding bit.
Offset 144 records the guest counter at the last mask change or terminal
event. Both words start at zero and termination clears the mask.
The mask measures local arrival age only. Even 7 cannot establish an
upstream fix age, healthy position, sufficient charge or flight readiness.

The fixture selects PX4 multirotor system 1, component 1. It accepts
unsigned HEARTBEAT, SYS_STATUS and LOCAL_POSITION_NED. It ignores other
sources and consecutive duplicate heartbeat or battery sequences,
checks CRC and rejects signed envelopes without
a verifier. It buffers at most 280 bytes. When a known unsigned frame
fails its length or checksum check, the receiver scans the retained
bytes for a following frame. Unknown message IDs and signed envelopes
stay opaque. An incomplete frame can delay decoding until its declared
length arrives. Only a valid new heartbeat can renew the deadline.

Two recovery boots at 62.5 MHz exercise MAVLink 1 and 2. Each drops
the final checksum byte, sends the next start marker separately and
checks that only the complete next heartbeat advances the sequence.
A nested heartbeat inside an unknown message must have no effect.
Finally a length overstated by one byte precedes a change of autopilot.
Both receivers must end the session and the guest must clear freshness.

Each boot uses one virtual channel. The ARM64 boot entry passes the device
tree address in x0 and the counter frequency from CNTFRQ_EL0 in x1. The
guest records that frequency in Hz at offset 152. It refuses clocks below
1,000 Hz before configuring the receiver. The guest uses one frequency
interval for freshness and one and a half for heartbeat expiry, rounding
down to a whole tick. The host converts ticks using the independently
requested QEMU frequency. Silence and partial loss run at 54 MHz, 62.5 MHz
and 1 GHz. Separate boots test a profile change and a rejected 999 Hz clock.
These checks assume an accurate counter frequency declaration. They do
not measure physical clock drift or qualify a Pi serial link.
The checks include zero-tail restoration, out-of-range percentages,
nonfinite vectors, repeated and regressing fix times, and unsigned
32-bit boot-time wrap. A heartbeat gap over 1,500 ms or a changed
profile after matching ends the run. Other messages cannot renew it.
The partial-loss boot checks each stream separately, including the
interval after heartbeat freshness expires but before session expiry.
Neither source IDs nor CRC authenticate the aircraft.

The guest exposes the [serial input counters](#when-the-heartbeat-count-is-zero)
for its three supported message types. After the byte count at offset 8,
read the following little-endian 64-bit fields on the test page.

| Offset | Counter |
| --- | --- |
| 160 | Decoded unsigned frames with matching checksum, including other sources |
| 168 | Heartbeats from another system or component |
| 176 | Selected source, another autopilot |
| 184 | Selected source and autopilot, generic vehicle type |
| 192 | Selected source and autopilot, other non-quadrotor type |

The comparison covers complete envelopes from the shared message subset.
The Linux decoder supports additional messages and can decode a complete
batch before a terminal fault. The guest stops on the terminal byte.

One 54 MHz boot schedules ten seconds of synthetic data at the
[PX4 onboard stream targets](hardware.md#what-fits-on-the-pixhawk-6c).
It sends 10 heartbeats, 50 battery reports and 300 positions, including
a wire sequence wrap, without waiting for acknowledgements. After input
stops, the guest must clear freshness and the oldest receipt on expiry.
The test checks aggregate counts, final values, input diagnostics and
loss handling. Host scheduling and QEMU buffering affect arrival times.
This does not measure sustained capacity or guarantee uninterrupted freshness.

### Replay mixed simulator traffic on HomeOS

Optionally append a private disarmed PX4 simulator capture to the command above.
Supply a JSON array of pairs containing elapsed milliseconds from capture
start and one base64 unsigned MAVLink 2 packet. Keep the entire stream
in receipt order, including unrelated messages. Limits are 1 MiB, 12,000
packets and 30 seconds. Use an uninterrupted reference session with full
coverage followed by another heartbeat. Keep files and diagnostics private.

The host checks the recording with Drone's serial reader and separately
paces both emulated UART runs. The input check counts only the three types
HomeOS decodes. Accepted counts, final battery, position boot time and all
six vector components must agree. No guest bytes may be transmitted.
The peak pending byte count samples the backlog about every 50 ms of
traffic and can miss shorter bursts.

The mixed replay prints the guest's largest relative lag increase and
catch-up in milliseconds under `positionTiming`. Changes include guest
scheduling and buffering. The host replay schedule does not establish
guest receipt times. A constant delay can leave both figures unchanged,
so `sourceAgeUpperBoundMs` stays null. Do not use these values as an
absolute age bound, flight clearance or a way to extend a deadline.

If a mixed replay fails, the harness still attempts the other clock rate
and fails the qualification. During delivery it retains up to 12 recent
observations plus a final read on failure. The JSON diagnostic contains
timing and counters only. Keep the surrounding test output private.

- Compare `queued` (bytes written to the host pipe, including buffered
  writes) with `consumed` (guest bytes). A write is no guarantee of delivery.
- `nextHeartbeat` identifies the next heartbeat accepted by the reference
  reader after the guest's accepted count. Its `endByte` is the cumulative
  byte count through that packet. A null `submittedMs` means the host
  had yet to write it. If the guest and reference diverge, the ordinal
  comparison alone cannot identify which heartbeat was lost.
- Compare `scheduledMs`, `submittedMs` and `hostMs` relative to replay start.
  For state 3, subtract `lastHeartbeatTick` from `expiryTick` and divide
  by `hz` for the guest interval in seconds. Shared memory reads during
  reception can straddle updates. The final zero-output assertion runs
  after the guest exits, independently of the sampled outbound count.

The [serial timing tests](../tests/unit/serial-timing.test.ts) exercise
a separate four-second synthetic source. They model an unlimited 8N1
queue with read times rounded up to whole milliseconds, a two-second
constant delay, and pauses that deliver a buffered heartbeat on either
side of the expiry deadline. A constant delay shifts startup while leaving
local freshness intervals unchanged. The receiver keeps physical position
unhealthy. These rates apply only to this fixture.

After termination, offsets 208 through 248 give first full coverage tick,
closed fresh ticks, recovered gap count, longest recovered gap ticks,
open gap start and total recovered gap ticks. The three durations (fresh,
recovered, terminal) must account for every guest tick after startup.
The terminal interval ends at heartbeat expiry, which may be later than
the end of the original recording. These are observed mask transitions.

Read `missingMs.recovered` for gaps that ended in a complete sample
and `missingMs.terminal` for the final incomplete interval. The
[HomeOS counters](https://github.com/home-lang/home-os/blob/20f9b8bd5ed0baf2a976d097110d30ffb97ed5b3/docs/RASPBERRY_PI_5.md#which-readings-were-missing)
at offsets 296 through 407 use the same seven combinations as the Linux
reader. Startup is excluded. If position is missing and then battery
expires too, the first interval belongs to `position` and the next to
`batteryAndPosition`. They are part of one gap. The test exercises all
seven combinations and checks both totals in ticks before conversion
to milliseconds. Use the pinned guest above. Earlier guests stored raw
frame bytes at offset 296.

One paired replay of 8,780 packets from disarmed PX4 1.18.0 SIH gave
20 heartbeats, 100 battery readings, 600 positions and 19 recovered gaps
at both frequencies. First complete sample to last heartbeat spanned
22.748 s in the source, 22.748 s at 62.5 MHz and 23.404 s at 54 MHz.
[QEMU 10.2.2](https://github.com/qemu/qemu/blob/v10.2.2/target/arm/cpu.c#L1252-L1274)
uses an integer nanosecond tick period. At 54 MHz this is 18 ns,
so one nominal guest second spans 972 ms of virtual time. Keep the
declared clock and deadlines unchanged. An earlier run expired after
12 heartbeats. Its cause remains unresolved. Completed replays do not
establish reliable delivery.

In the [same recording](https://github.com/stacksjs/drone/issues/123)
the 19 intervals between accepted heartbeats ranged from 1,175 to
1,239 ms. All exceeded the one-second freshness limit. Battery intervals
stayed under 285 ms and position intervals under 84 ms. A later paired
replay attributed all recovered gap time to heartbeat alone. It counted
18 gaps at 54 MHz and 19 at 62.5 MHz. Queueing and replay timing can
change observed intervals even with identical bytes. A lower gap count
does not establish better delivery. The counters cannot rule out stale
source data or identify where delay occurred.

The source carried 521,577 bytes in 25.502 s. At 8N1 that would require
about 205 kbit/s on average on a physical UART, beyond 115200 baud.
The virtual pipe does not enforce that wire budget. Measure the actual
controller stream and transport independently, including USB behavior.

#### Would the recorded stream fit a serial link?

The optional mixed replay loads one capture for all comparisons. Read
the `model-8n1` JSON line before the two guest results. It runs the
receive-only PX4 reader on a simulated UART at each supported baud rate.
Each packet joins one queue at the recorded arrival time. It waits for
earlier packets, including unrelated traffic. Ten bits per byte account
for the start bit, eight data bits and one stop bit. Each read completes
at the final stop bit. There is no flow control, capacity limit or loss.
Packets arriving together queue in file order.

For the disarmed [issue 123 recording](https://github.com/stacksjs/drone/issues/123)
the model gave these results. Times are rounded to the nearest millisecond.

| Baud | Longest queue wait (ms) | Drain after final arrival (ms) | Packets read of 8,780 | Accepted heartbeats | Reader outcome |
| ---: | ---: | ---: | ---: | ---: | --- |
| 57,600 | 65,443 | 65,485 | 358 | 1 | Expired |
| 115,200 | 20,257 | 20,272 | 497 | 1 | Expired |
| 230,400 | 51 | 12 | 8,780 | 20 | End of recording |
| 460,800 | 22 | 6 | 8,780 | 20 | End of recording |
| 921,600 | 11 | 3 | 8,780 | 20 | End of recording |

`maxWaitMs` excludes the packet's own transmission. `drainMs` includes
the last packet. Both describe the entire queue even when the reader
expires. The reader stays closed after expiry. A `stopped` result means
the recording ended while the reader was active. All three such runs
still had 19 recovered gaps in joint freshness. Completing the stream
does not establish continuous coverage. At those three rates, position
lag still grew by about 3,957 ms relative to the simulator boot clock
even as the longest queue wait fell from 51 to 11 ms. This measures
the changing offset between two clocks. It cannot establish how old
an individual position was when the receiver read it.

For this workload, the default 115200 setting warrants a bench check
before selecting a UART. Check both endpoints and measure the intended
message mix. The first rate to finish here, 230400, is a test candidate
only. The model cannot infer actual sender timing, USB buffering, clock
drift, cable reliability or the absolute source age. It does not change
the device settings, pace the QEMU guest, extend the 1,500 ms heartbeat
limit or enable physical commands.

#### What if the transmit queue fills?

The second JSON line, `model-8n1-limited`, repeats the same arrivals with
3,000 byte slots. The [Pixhawk 6C port map](https://docs.px4.io/main/en/flight_controller/pixhawk6c)
assigns TELEM2 to UART5. The pinned
[PX4 configuration](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6c/nuttx-config/nsh/defconfig#L237)
sets that nominal transmit buffer size. The
[MAVLink sender](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/mavlink/mavlink_main.cpp#L865-L946)
checks available space before writing. In this model a byte occupies a
slot through its stop bit. If the whole packet cannot fit at arrival,
the model discards it immediately. Both QEMU runs still receive the
complete original recording.

| Baud | Peak bytes | Packets dropped | Heartbeats of 20 | Known battery reports of 100 | Positions of 600 | Jointly fresh ms / observed ms |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 57,600 | 3,000 | 5,312 | 20 | 0 | 538 | 0 / 26,019 |
| 115,200 | 3,000 | 2,490 | 20 | 1 | 599 | 781 / 25,750 |
| 230,400 | 1,208 | 0 | 20 | 100 | 600 | 19,963 / 25,514 |
| 460,800 | 1,043 | 0 | 20 | 100 | 600 | 19,974 / 25,508 |
| 921,600 | 1,041 | 0 | 20 | 100 | 600 | 19,975 / 25,505 |

All five runs kept the heartbeat alive. At 57,600 the reader reported
zero recovered gaps because it never had all three signals fresh together.
Check `freshMs` against `durationMs` and the individual counts. Freshness
uses a one-second local receive window. Source age remains unknown.
Bench measurements must establish effective capacity and loss with real
scheduling, rate control, DMA, partial writes and the intended wiring.

#### Check the native monitor

A separate boot tests the native Home monitor with 24 sets of scalar
arguments. These include unknown links, invalid clocks, future receipts,
the exact one-second limit and a valid empty battery. The host writes
full unsigned 64-bit arguments and compares all 64 result bits. With
the current tick at 2^63 and a 1 kHz clock, the monitor must accept a
heartbeat 1,000 ticks old and reject one 1,001 ticks old. At the final
unsigned tick it repeats that boundary for position at 4,294,967,295 Hz.
A receipt from the previous counter cycle that appears to be in the
future stays unavailable. High bits cannot alias a supported link or
valid battery percentage. These are injected inputs to the monitor.
They do not measure counter rollover or upstream delay on a real Pi.

During receiver tests
the harness compares the monitor word at offset 200 with the receiver state,
freshness mask and battery percentage. See the [v1 interface](https://github.com/home-lang/home-os/blob/b4dd368493188338a0fd589223d90897873da3f8/docs/RASPBERRY_PI_5.md#separate-receive-only-emulator-test).
This linked code runs at kernel privilege. It cannot verify GPS quality or
establish flight readiness.

The default check requires seventeen receiver boots and one observer boot
with zero bytes transmitted. [Issue 114](https://github.com/stacksjs/drone/issues/114)
still requires physical boot, device identity, clock and disconnect
checks, measured sensor reception and integration with a native Pi application.

## Check Pi 5 board identity in a HomeOS guest

Use [HomeOS 3dfda7a](https://github.com/home-lang/home-os/commit/3dfda7a0e74801fb77804b6fba9dae2eb8fcc0bc)
and the Home compiler, Zig and QEMU versions above. From the Drone
checkout, fetch the three pinned Raspberry Pi firmware trees into a new
private directory. A verified directory can be reused for offline tests.

```sh
os=/path/to/home-os
trees=$(mktemp -d)
"$os/scripts/pi/fetch-firmware-dtb.sh" "$trees"
HOME_COMPILER=/path/to/home ZIG=/path/to/zig \
  bun scripts/qualify-homeos-dtb.ts "$os" "$trees"
```

The harness verifies the SHA-256 pins, then supplies each blob and
its independent byte count to a QEMU virt guest. The Home reader uses
the [flattened device tree layout](https://devicetree-specification.readthedocs.io/en/stable/flattened-format.html)
with version 17, ordered blocks, up to 2 MiB of accessible memory and
at most 64 nested nodes. The pinned files report model `Raspberry Pi 5`.
The guest checks that the first two root compatible strings are
`raspberrypi,5-model-b` and `brcm,bcm2712`. The host checks the actual
property addresses and contents. Other tests cover QEMU's own tree,
changed board and SoC identifiers, truncated buffers and invalid tokens.

### Check memory and console declarations

The same command reads named nodes in the guest and checks the returned
property addresses against the original bytes. The
[device tree memory layout](https://devicetree-specification.readthedocs.io/en/stable/devicenodes.html)
uses the parent address and size cell counts. This reader supports one
64-bit address and one 64-bit size per named range. Static reservations
also require matching cell counts and an empty `ranges` property.

| Declaration | Three pinned Model B files | QEMU virt example |
| --- | --- | --- |
| Memory node | `memory@0`, 640 MiB | `memory@40000000`, 128 MiB |
| Static `reserved-memory/atf@0` | 512 KiB at zero | No such entry |
| Chosen console | `serial10:115200n8` | `/pl011@9000000` |
| `serial10` alias | `/soc@107c000000/serial@7d001000` | No such entry |

These are declarations in the supplied blobs. Firmware can change them
before boot. Do not size a Pi purchase or allocate RAM from these numbers.
The guest rejects the zero-sized NVRAM placeholder as a range. Mutated
fixtures exercise high addresses, wraparound, unsupported cell widths,
incorrect device type, truncated tuples and duplicate paths.
The reader does not enumerate all banks or reservations or subtract firmware
and kernel regions.

For this specific console binding, HomeOS checks the chosen alias, enabled
PL011 node, compatibility strings and 512-byte register span. It uses the
[simple bus ranges property](https://devicetree-specification.readthedocs.io/en/stable/devicetree-basics.html)
to compute the parent address as parent base plus the register offset
from the child base. All three files yield `0x107d001000`. Tests relocate
the window and reject overflow, a window one byte too short and changes
to the binding. Unsupported layouts return zero. The guest only reports
the result in RAM. UART access, clock setup and physical serial output
remain open in [HomeOS issue 58](https://github.com/home-lang/home-os/issues/58).

The parser checks above use a host-loaded buffer. The next check follows
the address supplied at raw kernel entry.

### Check the bootloader handoff in QEMU

Use [HomeOS d7ad6c3](https://github.com/home-lang/home-os/commit/d7ad6c3bf3dae5a1b2030d16dd941e0e0551fa9c)
and the verified firmware directory above. These commands use
[Home 9724bc1](https://github.com/home-lang/home/commit/9724bc1f23430c0593c7ea9e039de6f94bda6d83),
Zig `0.17.0-dev.2163+89ff10d56` and QEMU `10.2.2`. Build the compiler
in its own checkout with `zig build home -Denable_jsc=false -Doptimize=Debug -j1`.
Keep strict type checking enabled. This compiler selection applies to
these companion tests only. HomeOS tracks its shared compiler separately
in [issue 115](https://github.com/home-lang/home-os/issues/115).

```sh
export HOME_COMPILER=/path/to/home-compiler/zig-out/bin/home
export ZIG=/path/to/zig
bun scripts/qualify-homeos-boot.ts "$os" "$trees"
```

The [AArch64 boot protocol](https://docs.kernel.org/arch/arm64/booting.html)
passes a device tree address in `x0`. The harness builds the Home guest
with the existing ARM64 entry and the virt linker script, then extracts a
raw image. The [QEMU virt loader](https://www.qemu.org/docs/master/system/arm/virt.html)
supplies a tree on each raw boot. The guest accepts aligned addresses
within a reserved test window from `0x42000000` up to but excluding
`0x46000000`. It limits reads to the smaller of 2 MiB or the remaining
window, independently of the tree header. It writes its report to test
RAM at `0x41000000`. It never opens the reported UART.

Each virtualization setting runs these ten boots.

| Input | Expected evidence |
| --- | --- |
| Direct ELF | Zero address and no reported properties |
| Raw image with 192 MiB | Address at the upper bound, no tree reads |
| 96 and 128 MiB, QEMU tree | Addresses `0x43000000` and `0x44000000`, virt identity and no Pi console |
| Same two sizes with each of three pinned Pi trees | Pi identity and translated console address `0x107d001000` |

For all 16 accepted boots, the host checks the property names, lengths
and contents in guest RAM, including a fresh boot argument and the RAM
range for that launch. QEMU edits the supplied tree to describe the
emulated machine. A Pi identity in this test does not establish board
authenticity, installed Pi memory or real peripheral addresses. Physical
boot, memory allocation and [HomeOS platform integration](https://github.com/home-lang/home-os/issues/59)
still need independent evidence. Keep this virt image off Pi boot media.

## Optional flight-controller telemetry

Use this path when you want receive-only telemetry from an independent flight
controller. It is separate from developing the owned runtime and does not enable
physical flight commands.

5. Keep the X500 kit's supplied PX4 firmware for the initial telemetry check, or use the
   matching ArduCopter profile if the Pixhawk already runs ArduCopter. Connect the autopilot
   to the Pi over USB using the exact connector on your board, then
   [verify the controller and port](#check-the-controller-before-opening-the-port).
   Grant the service account the OS's serial-device permissions.
6. Open the controller directly with the Pi's Linux serial receiver. Close other programs using
   that tty first. The receiver uses the OS's `/usr/bin/stty` to configure the port.

   ```sh
   ./buddy telemetry:receive px4 --serial /dev/serial/by-id/YOUR_CONTROLLER
   ```

   Replace the example with the verified device path. The default serial settings are
   115200 baud, 8 data bits, no parity, one stop bit and no flow control. Select `--baud`
   to match a rate required by the endpoint. The [UART model](#would-the-recorded-stream-fit-a-serial-link)
   does not set a USB speed. For PX4, check the saved export with
   `telemetry:inspect-px4` before the session. The receiver uses a read-only descriptor and sends no
   MAVLink bytes. It also prints [what the vehicle says](driver-protocols.md#what-the-vehicle-says),
   such as a failed arming check. It prints JSON once per second and reports the oldest component receipt time, or
   `null` while a component is missing. A disconnect, changed profile or
   heartbeat gap over 1,500 ms after matching ends the session. A repeated
   heartbeat sequence does not renew it. After checking the device and link,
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

### Check the controller before opening the port

Keep propellers removed. On the two [checked PX4 releases](hardware.md#compare-the-6c-and-6x-packages)
the application USB serial string is `0`. Two boards of the same model can
produce the same [Linux by-id name](https://github.com/systemd/systemd/blob/v257/rules.d/60-serial.rules#L10-L24).
The usual MAVLink IDs 1/1 can also match. A by-path link identifies a port
and can follow a different aircraft plugged into it.

1. Label the aircraft and trace its cable to the Pi. With the controller
   disconnected, record the existing tty devices privately. Repeat after
   attaching just that controller and waiting for application startup.

   ```sh
   udevadm settle
   ls -l /sys/class/tty/ttyACM* /sys/class/tty/ttyUSB*
   ```

   Unmatched patterns can report no such file. Inspect the one new tty,
   replacing `ttyACM0` below with its actual name.

   ```sh
   udevadm info --query=property --name=/dev/ttyACM0
   ```

2. Compare the model, serial, location and device links with the labeled
   installation. Verify the selected link resolves to that tty. Unplug it
   and confirm the tty and link disappear. Reconnect and repeat the check.
   A bootloader can enumerate differently from the running application.
3. If the link changes targets, another controller shares the name, or the
   physical association is unclear, stop. Keep one verified controller per
   bench session. Repeat the identification after any disconnect or swap.
   Never automatically resume a prior aircraft session from a matching path.

## Measure the receive-only serial link

For [issue 112](https://github.com/stacksjs/drone/issues/112), keep propellers removed
and record the exact board, firmware, USB identity and radio configuration privately.
Use the Linux instructions above before taking measurements. Select a stable path and
an unused private folder. The standalone Linux ARM64 companion can run the same
command as `./drone` from its installed directory.

```sh
log_dir=$(mktemp -d)
./buddy telemetry:receive px4 --serial /dev/serial/by-id/YOUR_CONTROLLER --summary > "$log_dir/connected.jsonl"
```

Wait for a representative observation interval and stop with Ctrl+C. For a separate
loss observation, use a new process and a different filename. Record whether the USB
device disconnected or the sender stopped. A missing terminal receipt is incomplete
evidence. Keep a record of the exit code. Do not upload raw telemetry or hardware IDs.

Summary mode applies to direct serial only. The opening marker `serial-open-v1`
identifies the selected driver. The final `serial-receipt-v1` records the driver,
system and component IDs, baud, elapsed milliseconds, terminal reason and whether
the original tty settings were read back successfully after restoration. It omits
the device path and all coordinates. Unplugging can make restoration impossible.
A transport end can mean EOF or a read error. Only an independent observation can
identify a physical disconnect. A profile change and a heartbeat expiry have
separate reasons. Start a fresh session after investigating any fault.

### When the heartbeat count is zero

Use the final receipt's `input` counters. Older receipts without this object
cannot distinguish the following cases. Keep the board disarmed and the link
receive-only throughout.

| Observation | What the receiver saw |
| --- | --- |
| `bytes` is zero | No data reached the decoder during this observation. Check the selected device, cable and firmware's USB startup policy. |
| Bytes arrived, `decodedFrames` is zero | No complete supported frame passed decoding. Incomplete, corrupt, unsupported or unverified signed traffic can give this result. |
| `otherSourceHeartbeats` | Heartbeats from a different system or component. Check the expected source independently. |
| `otherAutopilotHeartbeats` | Selected source, different autopilot. Verify the installed firmware and selected driver. |
| `genericVehicleHeartbeats` | Selected source and autopilot, generic vehicle type 0. Verify the recorded airframe configuration. |
| `otherVehicleHeartbeats` | Selected source and autopilot, another non-quadrotor vehicle type. |

The first two counters cover entire reads including the final batch.
Each processed mismatched heartbeat counts in one category, in table order.
After a match, a changed vehicle or autopilot on the selected source still
ends the session. Other sources never qualify it. No counter authorizes
changing the profile or sending traffic. A board can transmit other messages
without supplying a usable heartbeat.

### Reading the accepted stream timings

For each of HEARTBEAT, SYS_STATUS and LOCAL_POSITION_NED, inspect the accepted
count, first and last local receipt times, longest interval between accepted
messages and age at termination. Times are monotonic milliseconds relative to
the session start. A local receipt is stamped when the reader delivers the
bytes, before decoding or signature verification. A split frame uses the
read that completed it. All frames completed in one read share a timestamp.
Session telemetry and heartbeat expiry use this same stamp. Processing
time still counts against the deadline. A matching first heartbeat held in
decoding for more than 1,500 ms ends the reader with `heartbeat-expired`
even if the accepted heartbeat count is zero. A new batch cannot revive a
previously expired heartbeat.

The Linux serial reader also tracks when it first saw each frame's start
byte. In newer receipts, `maxFrameSpanMs` is the largest elapsed time from
that read to the read that delivered the decoded frame. This includes time
spent waiting for a damaged preceding frame to resolve. The reader checks
heartbeats from the selected system and component, then SYS_STATUS and
LOCAL_POSITION_NED from that source once a heartbeat has been accepted.
It checks before rejecting duplicates or invalid values. Null means no such
frame was checked. Zero means every checked frame arrived within one local
clock tick.

If that span exceeds `jointFreshness.windowMs` (1,000 ms), the session
ends with `frame-too-old` before accepting the delayed frame or any later
frame in the same read. The normal heartbeat deadline still applies.
Keep the terminal receipt and investigate buffering and scheduling before
opening a new session. Older reports omit the field. A small span cannot
rule out a complete packet waiting upstream or in a kernel queue. The
source age stays unknown and physical position stays unhealthy.

Mean Hz is
one less than the count divided by elapsed seconds between first and last arrivals.
It is null without two distinct receipt times. Check first arrival delay and final
age separately because the mean excludes both. These measurements include host
buffering and scheduling. They cannot establish sender frequency, upstream fix
age, sensor accuracy or suitability for flight. SYS_STATUS can contain an unknown
battery value. A position message cannot make physical position healthy.

### Did the Pi receive several messages at once?

Inspect each of `heartbeat`, `sysStatus`, `knownBattery` and
`localPositionNed` separately. A read can complete several accepted
messages of one kind. For example, one heartbeat at the start and three
in a single read one second later give `meanHz` of 3, but only two reads
carried heartbeats. The following fields help identify this difference.

| Field | Interpretation |
| --- | --- |
| `reads` | Number of reads completing at least one accepted message in this group |
| `maxPerRead` | Largest number of those messages completed in a single read, zero if none |
| `meanReadHz` | Reads minus one divided by seconds between first and last accepted receipts, here 1 Hz |

Distinct reads count separately even when their timestamps are equal.
Both rates are null without a positive time span. A split message counts
on completion. A single read can contribute to several groups, so do not
sum their read counts. Older receipts omit these fields. A burst cannot
identify where messages waited, and separate reads cannot rule out a
queue. Keep checking the heartbeat deadline, joint freshness and
controller timing independently.

Compare `knownBattery` timing with `sysStatus`. Only accepted messages
with a reported 0 to 100 percent enter the former. A sentinel of -1 adds
to `unknownBatteryCount`. A measurable SYS_STATUS rate with zero known
readings gives no battery reserve evidence. The summary omits percentages.

Inspect `skipped` for the selected system and component. After the first
matching heartbeat the reader counts same-sequence heartbeats and battery
messages, invalid percentages, repeated or regressed/ambiguous position
boot times and non-finite position or velocity. Each skipped frame counts
once, at its first failed check. A forward boot counter wrap is allowed.
These counters exclude traffic discarded by the decoder and other sources.
Sequence numbers can wrap. The counters cannot prove replay or measure
all packet loss. Skipped frames never refresh the accepted rates.

### How often were all three readings fresh together?

Inspect `jointFreshness` even when the command exits successfully. Each accepted
heartbeat, position and battery report must be within `windowMs` (the default
1,000 ms telemetry limit). An accepted unknown battery reading immediately ends
coverage. Zero percent is known but provides no reserve. The calculation uses
local read times and includes silence through termination.

- `firstFreshMs` is the start of the first positive interval of coverage.
- `freshMs` totals all covered time. Divide by `durationMs` for the full session
  fraction, or by `durationMs - firstFreshMs` to exclude startup.
- `recoveredGaps` counts breaks between covered intervals. The longest such
  break is `longestRecoveredGapMs`, zero if there were none.
- `terminalGapMs` measures time from the last covered interval to termination.
  Without any coverage both this and `firstFreshMs` are null. Skip ratios
  with a missing or zero denominator.

### Did position packets arrive in a burst?

Use the optional `positionTiming` section of the Linux serial receipt.
Only positions accepted by the selected receiver count. The receiver compares
elapsed local time since the first accepted position with the sum of forward
controller boot-time advances, including unsigned 32-bit wrap. Subtracting
the second interval from the first gives an offset for each position.

| Field | What it measures |
| --- | --- |
| `maxLagGrowthMs` | Largest rise in offset from any earlier low |
| `maxCatchUpMs` | Largest drop in offset from any earlier high |
| `maxBatchSpanMs` | Largest controller time span between accepted positions completed in one read |
| `sourceAgeUpperBoundMs` | Always null because this link has no independent source-time reference |

The three maxima are null until two positions arrive. Separate reads can
share a local timestamp. A frame split across reads counts when it completes.
The maxima cover the whole session, so a rise and a drop can come from
different events. They cannot locate the delay. Clock drift, timestamp
generation, buffering and reader scheduling can all affect these values.

In the [timing fixture](../tests/unit/serial-timing.test.ts), holding traffic
from 1,100 through 2,400 ms produces 1,300 ms on all three measures. Delaying
every read by two seconds instead leaves all three at zero. A zero result
cannot establish that data is current. Inspect the transport independently
and retain the receipt alongside the observed detach time. The diagnostic
does not extend the heartbeat deadline, enable physical control or establish
position health. The HomeOS guest measures the first two changes on its
own clock. Only the Linux reader reports spans within a read.

### Was PX4 already publishing delayed samples?

Check one controller log separately from the Pi receipt. Keep the ULog
and its CSV private. They can contain positions, geographic references
and identifiers. Use [pyulog](https://github.com/PX4/pyulog/blob/07efc5ba91eea280fa48b6f8a061c9512c7b5c2b/pyulog/ulog2csv.py)
to export one vehicle_local_position instance in a private directory.
Record the selected instance, source firmware and log interval separately.
Do not merge estimators or boots.

```sh
ulog2csv -m vehicle_local_position -o /private/output /private/bench.ulg
./buddy telemetry:inspect-position /private/output/bench_vehicle_local_position_0.csv 2500
```

Choose the maximum lag in whole microseconds before evaluating the log.
The example 2,500 µs is a synthetic test boundary. It has no flight
qualification. The same command works with an updated standalone
`./drone` binary. For a check without a board use
[the synthetic CSV](../tests/fixtures/px4-position.csv).

In the pinned PX4 1.18.0 source,
[EKF2](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/ekf2/EKF2.cpp#L1697-L1818)
sets `timestamp_sample` from the update time and `timestamp` at publication.
Replay can give both fields the same value.
[LOCAL_POSITION_NED](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/mavlink/streams/LOCAL_POSITION_NED.hpp#L62)
carries the publication time truncated to milliseconds. The
[logged message](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/msg/versioned/VehicleLocalPosition.msg)
retains both times and validity flags.

- Exit 0 means no listed concern in the logged rows. Exit 2 reports
  observed lag strictly over the limit, false validity flags, dead
  reckoning, nonfinite position or velocity, or a change in a position
  or velocity reset counter. Each concern counts affected rows. A row
  with several concerns counts once in `flaggedRows`. Row numbers start
  at one after the header. The first peak wins a tie.
- Exit 1 means invalid input. Both timestamps must be positive and
  strictly increasing, with sample time no later than publication.
  Require all columns in the fixture, in any order. Other numeric
  columns are allowed. Use one unquoted CSV of at most 16 MiB,
  128 columns and 100,000 rows. A single row has no measurable gaps.
- Keep the SHA-256 and the report for the private review. Logging
  can skip updates. A reset counter change cannot tell how many resets
  happened between rows. Maximum gaps describe logged rows only.
  Never add these maxima to the serial offset or treat the result as
  a bound on GNSS fix age or end-to-end delay. No synchronized
  association with a received packet exists. Physical health remains
  false and no commands are enabled.

The [public PX4 events log](https://github.com/PX4/pyulog/blob/07efc5ba91eea280fa48b6f8a061c9512c7b5c2b/test/sample_px4_events.ulg)
gave 313 rows over 31.104 seconds with zero observed lag. The first 98
reported invalid horizontal position and dead reckoning. All four reset
counters changed at row 99. The example exits 2 even with zero lag.

### Was there a distinct GPS sample time at each local update?

Export both topics from the same private ULog and boot. Check the selected
instances and the interval yourself. The CSV files cannot prove that they
belong together. Keep the coordinates private. Supply both optional flags
or omit both to keep the original report.

```sh
ulog2csv -m vehicle_local_position,vehicle_gps_position -o /private/output /private/bench.ulg
./buddy telemetry:inspect-position /private/output/bench_vehicle_local_position_0.csv 2500 \
  --gps /private/output/bench_vehicle_gps_position_0.csv --gps-limit-us 200000
```

Choose both limits in whole microseconds before reviewing the log.
The values above illustrate the command. They have no flight qualification.
For a synthetic boundary check, use the two fixtures below. Lowering
105000 to 104999 changes the exit from 0 to 2.

```sh
./buddy telemetry:inspect-position tests/fixtures/px4-position.csv 2500 \
  --gps tests/fixtures/px4-gps.csv --gps-limit-us 105000
```

For each local `timestamp_sample`, take the last logged GPS `timestamp`
at or before that update. A later stamp never fills a gap, even if it
precedes local publication. The same GPS row can span multiple updates.

- `gps.updates.noPrior` counts updates before the first GPS stamp.
  `noSample` counts updates whose selected GPS sample time is zero or
  identical to its stamp. Neither case contributes a zero delay.
- `compared` counts updates with a distinct sample time. Subtract that
  time from the local update time. `overLimit` counts differences strictly
  above the GPS limit. `largest` gives the first peak with both data row
  numbers, starting at one, or null when no comparison was possible.
- Exit 2 also covers any of those missing or excessive timings and any
  flagged GPS row, including rows outside the local interval. The GPS
  checks flag absent or equal sample times, zero or changing device IDs,
  fix types outside 3 through 6 and invalid NED velocity. The counts
  overlap. Timing comparisons alone say nothing about fix quality.
- Exit 1 covers malformed CSVs or options. Apply the same file limits as
  above. Require the [five GPS columns](../tests/fixtures/px4-gps.csv).
  GPS stamps must increase strictly. Positive sample times must also
  increase strictly and cannot exceed their corresponding stamps.

PX4's [GPS module](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/sensors/vehicle_gps_position/VehicleGPSPosition.cpp#L166-L213)
can subtract a configured receiver delay or use a pulse-per-second
correction. [EKF2](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/ekf2/EKF2.cpp#L2647-L2653)
falls back to the GPS stamp when the sample time is absent or identical.
Even a distinct time can be an estimate. These comparisons cannot
identify a fused observation, measure transport delay, verify a common
boot or bound the age of a physical fix at the Pi.

In the public events log above, all 583 GPS rows had zero sample times.
Ten local updates preceded the first GPS stamp. The remaining 303 had no
distinct sample time. None supported this comparison despite the zero
local publication lag.

### How much time elapsed by local position publication?

Add an optional third limit in microseconds to the paired CSV check.
Choose it independently before reviewing results. Without this option
the original two reports are unchanged.

```sh
./buddy telemetry:inspect-position tests/fixtures/px4-position.csv 2500 \
  --gps tests/fixtures/px4-gps.csv --gps-limit-us 105000 \
  --gps-publication-limit-us 107500
```

Read `gps.publications`. For each comparable update, subtract the selected
GPS sample time from the local publication time. The selected GPS row
stays fixed at the local update. A later GPS stamp cannot shorten this
interval. The first maximum records both row numbers and its three parts.

| Interval on local row 2 | Microseconds |
| --- | ---: |
| GPS sample to GPS stamp | 5,000 |
| GPS stamp to local update | 100,000 |
| Local update to publication | 2,500 |
| Total from GPS sample to publication | 107,500 |

The synthetic GPS row 2 arrived one microsecond after the update, so this
example uses GPS row 1. Lowering only the publication limit to 107499
returns exit 2 with one publication over the limit. Do not add peaks
from separate reports. They may belong to different updates.

The same missing observations as in `gps.updates` remain unassessed.
The public events log gives zero comparable publications and a null
peak. Neither the selected GPS row nor its sample time establishes what
the estimator fused. This check ends at controller publication. It cannot
measure time in transit to the Pi or authorize physical control.

### Which readings were missing?

In the serial summary, `missingMs.startup` counts time before the first
positive interval with all three readings fresh. If that never happens,
startup covers the entire session. `missingMs.afterFirstFresh` counts the
later gaps, including silence before the receiver stops.

Each millisecond of missing coverage belongs to one group per phase.
For example, `heartbeat` means only the heartbeat was unavailable.
`heartbeatAndBattery` means position was still fresh. The remaining groups
are `battery`, `position`, `heartbeatAndPosition`, `batteryAndPosition` and
`all`. A reading can be unseen, expired or, for battery, explicitly unknown.
A single gap can move through several groups as readings expire. Sum both
phases and add `jointFreshness.freshMs` to recover `durationMs` up to
floating-point rounding. No coordinates or battery percentages are retained.

For example, a disarmed PX4 1.18.0 SIH capture replayed with its original
loopback receipt times had 20 heartbeats, 100 known battery reports and 600
positions accepted over 25.502 s. Coverage began at 1.580 s and lasted a
total of 19.976 s (78.3% overall, 83.5% after startup). There were 19
recovered gaps up to 239 ms and a final 174 ms gap. The longest heartbeat
interval was 1,239 ms, below the 1,500 ms session timeout. All 3,947 ms
of missing coverage after startup were in the heartbeat-only group. A
healthy-looking position rate cannot compensate for that gap. Check the timing
again on the actual USB link. These figures cannot establish sensor accuracy,
physical link quality or flight readiness.

Exit 0 means a normal stop with all three rates measurable and settings restored.
Exit 2 means a normal stop with at least one rate unavailable. Exit 1 indicates
a failed session, including link loss or a failed restoration. No rate is treated
as an acceptance threshold. This receiver never requests a stream or commands a vehicle.

## Review a saved PX4 pilot source

Before the props-off pilot check, save a fresh [QGroundControl parameter export](https://docs.qgroundcontrol.com/master/en/qgc-user-guide/setup_view/parameters.html)
privately after the controller has booted and the parameter download has finished.
Keep the original text file outside the repository. Never load the test fixture onto a vehicle.

```sh
./buddy telemetry:inspect-px4 /private/path/vehicle.params
# In a newly built standalone companion installation
./drone telemetry:inspect-px4 /private/path/vehicle.params
```

This offline review reads a regular UTF-8 file up to 1 MiB in
[QGroundControl's five-column format](https://github.com/mavlink/qgroundcontrol/blob/22c37bac674744b6e855325b654d9ae87e285dd9/src/FactSystem/ParameterManager.cc#L1285-L1306).
It expects vehicle 1 and autopilot component 1. Other components cannot supply the
autopilot settings. Keep the SHA-256 with the private bench notes. It identifies the
bytes read and cannot prove the configuration is current or came from the aircraft.

| Exit | Meaning |
| --- | --- |
| 0 | The selected fields match the comparison below. Pilot authority and live telemetry remain unverified. |
| 2 | Review the differences in the JSON report before continuing. |
| 1 | Could not inspect the file. Check the export format, IDs, required fields and types. |

Read the `usb` section alongside the pilot settings. The reference is the
[PX4 v1.18.0 USB startup policy](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/drivers/cdcacm_autostart/cdcacm_autostart.cpp#L659-L662)
and the [onboard message profile](hardware.md#compare-the-6c-and-6x-packages).

| Export field | Reference | What a mismatch can explain |
| --- | --- | --- |
| SYS_USB_AUTO | 2, start MAVLink | With 0 the serial port can appear without MAVLink. With 1 the controller waits for bytes the read-only Pi never sends. |
| USB_MAV_MODE | 2, onboard | A different profile can change the messages available to the Pi. |
| MAV_TYPE | 2, quadrotor | A generic or different vehicle can send heartbeats the receiver rejects. |

Missing fields appear as `null` and require review (exit 2), even if
another component supplies matching values. Malformed fields fail parsing
(exit 1). An older pilot-only report without `usb` cannot answer these
questions. Recheck the original file with the updated command.
Keep `telemetryVerified` false. Confirm the actual running configuration
and [measure incoming traffic](#measure-the-receive-only-serial-link).
The inspector never opens a port or writes settings.

The pilot reference is PX4 v1.18.0, X500 v2 profile 4019 and independent RC-only input.
Both stock release packages instead declare [COM_RC_IN_MODE](https://docs.px4.io/v1.18/en/advanced_config/parameter_reference#COM_RC_IN_MODE)
3. A MAVLink joystick that supplies the first valid manual input can retain selection
even after timeout. Ordinary heartbeat traffic does not select a joystick. Mode 0
selects RC only and requires a calibrated receiver. Review every other mode.
For comparison the pinned release defaults are COM_RC_LOSS_T 0.5 s,
COM_FAIL_ACT_T 5 s, COM_RCL_EXCEPT 0 and NAV_RCL_ACT 2 (Return).
Assess the suitability of each value for the actual site and aircraft.
The input timeout and action delay describe different stages. Neither measures
time from a radio failure to aircraft response.

With propellers removed, verify the active settings, calibration and channel mapping.
Check cold starts with and without the ground station, radio loss and radio recovery.
Repeat with the receive-only Pi connected. Stop if another input takes control or the
last stick values remain usable on loss. Keep those observations separate from the
file report. The command cannot change settings, verify a radio or authorize flight.

### Compare the analog power settings

For the X500 v2 with a full-size Pixhawk 6C, PM02 V3 and 4S 5,000 mAh
pack, add the optional comparison to the pilot review. It only reads a
saved file. Check that the installed command lists `--pm02` in its help.

```sh
./buddy telemetry:inspect-px4 /private/path/vehicle.params --pm02
```

The `battery` section compares component 1 with the following reference.
Missing rows produce nulls and `missing-` concerns. Different values
produce `review-` concerns. Either gives exit 2. Malformed types give
exit 1. REAL32 comparisons use the precision of the saved PX4 parameter.

| Parameter | Comparison | What to check |
| --- | ---: | --- |
| BAT1_SOURCE | 0 | Power module input. This value also permits certain digital monitors and cannot identify the actual module. |
| BAT1_V_CHANNEL | -1 | Board voltage channel. A value of -2 disables analog monitoring. |
| BAT1_N_CELLS | 4 | Series cell count on the pack label |
| BAT1_CAPACITY | 5000 | Nominal mAh for this example |
| BAT1_V_DIV | 18.182 | [PM02 V3 reference](hardware.md#review-the-pm02-v3-battery-readings) |
| BAT1_A_PER_V | 36.364 | Compare against independent current measurements. |
| BAT_V_OFFS_CURR | 0 | PX4 [subtracts this voltage before scaling current](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/battery_status/analog_battery.cpp#L80-L83). |
| BAT1_I_OVERWRITE | 0 | A positive value above float epsilon [replaces measured current while disarmed](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/lib/battery/battery.cpp#L108-L116). |

Keep any measured calibration records alongside the file. Do not change
calibrated settings to silence a difference. Even exit 0 leaves calibration,
usable energy and the complete [power path](hardware.md#verify-the-x500-power-path)
unverified. Never infer a safe load or flight duration from this report.

## Wiring responsibilities

- Battery XT60 feeds the supplied flight-controller power module and airframe power distribution.
- A separate protected regulator branch supplies the Pi. The Pixhawk telemetry port does not power it.
- Check [PX4 receiver compatibility](hardware.md#receiver-compatibility) first. For ArduPilot with CRSF,
  use the Pixhawk's documented full UART/CRSF wiring and correct supply voltage. Do not plug
  CRSF UART wires into an SBUS-only socket. Configure and verify the matching serial protocol through
  current [ArduPilot CRSF documentation](https://ardupilot.org/copter/docs/common-crsf.html).
- USB carries Pi/autopilot data. Avoid feeding one supply backwards through the other's USB VBUS.
- Camera uses the Pi CSI connection. Keep its ribbon away from propellers, power wiring and vibration.
- GPS/compass mount away from high-current wiring and magnets. Calibrate after the final mounting.

The Pi application is not automatically started at boot by default. After the bench integration is
reproducible, inspect the generated unit with `./buddy x500:setup --print-service` and install it
only as an explicit opt-in via `./scripts/setup-pi5.sh --install-service` (with explicit device
permissions, logging and watchdog behavior). Do not expose MAVLink UDP or actuator APIs to the
Internet.
