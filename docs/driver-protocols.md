# Acknowledged external-driver protocols

Issue [#7](https://github.com/stacksjs/drone/issues/7) adds a shared MAVLink 2 transaction engine
behind the ArduPilot and PX4 UDP/TCP factories. It implements discovery, acknowledged commands,
message-rate requests, named parameter reads/writes, bounded waypoint transfers and resume requests.
Physical telemetry remains receive-only. No HTTP arm, mode or actuator endpoint is introduced.

## Contents

- [Disarmed ArduCopter firmware qualification](#disarmed-arducopter-firmware-qualification)
- [Isolated Guided survey pass](#isolated-guided-survey-pass)
- [Guided crosshatch campaign](#guided-crosshatch-campaign)
- [Disarmed PX4 survey transfer](#disarmed-px4-survey-transfer)
- [Driver services on real firmware](#driver-services-on-real-firmware)
- [Native Stacks tooling](#native-stacks-tooling)
- [Public driver contract](#public-driver-contract)
- [TCP framing, loss and reconnection](#tcp-framing-loss-and-reconnection)
- [Discovery, commands and timing](#discovery-commands-and-timing)
- [Parameters](#parameters)
- [Missions](#missions)
- [Fences and rally points](#fences-and-rally-points)
- [Resume](#resume)
- [What the vehicle says](#what-the-vehicle-says)
- [Logs and clock offset](#logs-and-clock-offset)
- [Files on the vehicle](#files-on-the-vehicle)
- [Correction data for the GNSS receiver](#correction-data-for-the-gnss-receiver)
- [Signing and replay boundaries](#signing-and-replay-boundaries)
- [Remaining issue #7 gates](#remaining-issue-7-gates)

## Disarmed ArduCopter firmware qualification

The [retained result](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-evidence.json)
comes from the official Linux x86-64 ArduCopter 4.7.3 simulator running
under x86-64 emulation in a Linux ARM64 container. The native Bun driver
connected to the simulator on loopback TCP. The network namespace had
only loopback. The simulator had no physical links.

ArduPilot replaced that download with a rebuild of the same source commit on
19 December 2026, so its hash no longer matches the retained result. Build the
pinned commit instead. The script accepts the original file or a build of that
commit, and reports the hash that ran. No external endpoint is accepted.

Build on x86-64 Linux with a C++ compiler and Python, outside Drone:

```sh
set -eu
git clone --depth 1 --branch Copter-4.7.3 --recurse-submodules --shallow-submodules https://github.com/ArduPilot/ardupilot.git
cd ardupilot
test "$(git rev-parse HEAD)" = d9c5097c3d8333435712ffed86bca8ce00c4bb46
python3 -m venv ../python && . ../python/bin/activate
pip install empy==3.3.4 pexpect setuptools
./waf configure --board sitl --static
./waf copter
export inputs="$PWD/../inputs"
mkdir "$inputs"
cp build/sitl/bin/arducopter Tools/autotest/default_params/copter.parm "$inputs/"
```

Then run from the Drone root in the same shell. The container is disposable and
has no network:

```sh
set -eu
bun build scripts/qualify-arducopter.ts --target bun --outfile "$inputs/qualify.js"
COPYFILE_DISABLE=1 tar --no-xattrs -cf - -C "$inputs" arducopter copter.parm qualify.js |
  docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 -w /tmp -i oven/bun:1.4.4 sh -ec 'tar xf -; timeout 125 bun qualify.js'
```

The [ArduCopter workflow](https://github.com/stacksjs/drone/blob/main/.github/workflows/arducopter-services.yml)
does the same on every driver change.

The test checks the child process owns the listener, discovers version and
capabilities and requests local position at 5 Hz, system status at 2 Hz
and heartbeat at 2 Hz, in that order. The firmware's
[default heartbeat interval](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/GCS_MAVLink/GCS_Common.cpp#L7114-L7120)
is one second. A [baseline run](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-default-heartbeat.json) with that default saw a 1,177 ms heartbeat
gap. This exceeded the controller's 1,000 ms telemetry age limit even
though the protocol's 1,500 ms link timeout had yet to expire.

After fresh disarmed telemetry arrives, the test measures ten seconds
of TCP arrivals. All three streams must stay within the controller's
unchanged age limit. Rates describe this run only. Count admitted
frames per elapsed wall second, including any bursts, and inspect the
longest gaps separately. These are host receipt times. They do not
measure sensor age, vehicle clock drift or radio latency.

It reads, changes and restores the simulated wind speed. Then it uploads
a home entry and one waypoint. **ArduCopter supplies home at row zero.**
Reserve that entry explicitly. The firmware can replace its coordinates
and altitude. It can also discard waypoint fields such as acceptance
radius and yaw. This test checks home against the simulated start,
and requires exact readback of the second entry with zero optional fields.

The driver observes item selection at index one. The firmware rejects
continue (command 193, result 4) in this disarmed scenario. This is the
expected negative case. It then replaces that mission with a synthetic
[two-parcel survey](mapping.md#verify-a-farm-survey-transfer-in-arducopter-sitl)
and checks all 48 endpoints without requesting execution. Finally the test suspends the simulator with
its socket open. The driver must expire the heartbeat, reject further
transactions, withdraw telemetry and produce a release decision.
An accepted resume, full mission execution, physical link loss and hardware
require separate evidence.

## Isolated Guided survey pass

Repeat the container command above with the same pinned inputs. Inside
the container replace `timeout 125 bun qualify.js`
with `timeout 330 bun qualify.js --survey-pass`.
The default run stays disarmed. The optional test checks that the pinned
child process owns both the listener and the connected loopback socket
before requesting Guided mode. It uses normal simulator arming checks.

The [recorded run](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-survey-pass.json)
uses local NED metres relative to the fixed synthetic origin. The vehicle
climbs to 12 m, approaches the east end of lane 17, travels west from
east +12 m to -12 m at a requested 0.6 m/s, returns and lands. The
planner's 90 degree heading describes the lane axis. It does not measure yaw.
Each leg requires five distinct position updates within 25 cm horizontally
and vertically with horizontal speed below 0.2 m/s.

The observer keeps the first position in each consecutive one-metre interval
and checks deviations across all sampled frames. A missing interval, sample
gap over one second or lateral or vertical error of at least one metre fails
the test. The simulator must disarm automatically near the origin.
An [offline camera replay](mapping.md#replay-a-synthetic-camera-on-a-recorded-simulator-lane) uses the retained position frames. These positions measure simulated tracking only. The run captures no images
and does not execute the uploaded mission or demonstrate physical control.

## Guided crosshatch campaign

The [fixed two-parcel survey](mapping.md#verify-a-farm-survey-transfer-in-arducopter-sitl)
also has a 12-run qualification. Each fresh simulator takes exactly two
adjacent lanes from the original planner order, approaches the first,
flies both with a connector, returns to the local origin, lands and
disarms automatically. The first nine lanes run north/south for 40 m.
The remaining fifteen run east/west for 24 m. The two-lane test has a
24 m radial bound around the synthetic home and rejects a reported
battery below 30%. The single-lane test retains its 18 m bound. Both
require absolute local down below 15 m. These constraints apply only
inside the isolated test. The owned runtime envelope stays unchanged.

Use the pinned inputs and disposable container above. Run sequentially
to avoid competing for simulator CPU time. Each command writes a new
report. A failed process stops the campaign.

```sh
set -eu
results=$(mktemp -d)
for pair in 1 2 3 4 5 6 7 8 9 10 11 12
do
  COPYFILE_DISABLE=1 tar --no-xattrs -cf - -C "$inputs" arducopter copter.parm qualify.js |
    docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges --user 1000:1000 -w /tmp -i oven/bun:1.4.4 sh -ec 'tar xf -; timeout 440 bun qualify.js "--survey-pair=$1"' sh "$pair" > "$results/pair-$pair.json"
done
bun scripts/replay-survey-camera.ts "$results/map" --crosshatch "$results"
```

During the first batch, 12 processes shared six Linux VM CPUs.
Pairs 2, 3, 8 and 9 stopped on stale telemetry. Pair 2 had completed
its first lane. No partial trace from these runs entered the dataset.
CPU saturation was observed, though the exact cause of each delay
was not isolated. The one-second freshness limit stayed in effect.
The observer now uses the midpoint of the two endpoints on the lateral
axis to avoid trigonometric roundoff at the exact one-metre threshold.
All retained samples are checked again using that calculation.

The offline verifier accepts only the original simulator file behind the retained
results, so it refuses runs of your own build. It also requires the pinned defaults, ordered
lane identities, fresh telemetry samples, the original lane endpoints,
clock and frame ordering within each run, landing near home, reserve and
disarm. The combined JSON is unsigned. It supports repeatable offline
analysis and cannot authenticate the machine that produced it.

## Disarmed PX4 survey transfer

The [recorded run](px4-sitl-evidence.json) used the
[PX4 v1.18.0 source](https://github.com/PX4/PX4-Autopilot/tree/935addf1d6bec6e955b155494a52e7eb4b750eb3)
on Linux ARM64. The Stacks driver exchanged MAVLink 2 packets with
the PX4 SIH quadrotor on UDP loopback. The simulator remained disarmed.
The test sent zero velocity during Offboard preparation. It did not
request Offboard mode, arm, take off or trigger a camera.

* **Transfer.** The planner covered two fictional parcels with 24 lanes.
  PX4 stored and returned the 48 ordered endpoints. It uses row zero
  for the first waypoint. An ArduCopter home row here would add an
  unintended destination. Maximum horizontal rounding error against
  the planner was 5.7 mm. This measures coordinate conversion only.
* **Timing.** PX4 acknowledged the position and system status requests.
  Its [interval handler](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/mavlink/mavlink_receiver.cpp#L2505-L2507)
  rejected the remote heartbeat interval request with command 511,
  result 4. With the default 1 Hz heartbeat, the longest observed gap
  was 1,308 ms. That exceeds the controller's 1,000 ms freshness limit.
  A separate simulator-local configuration requested 2 Hz on the
  Offboard link. The longest observed heartbeat gap fell to 592 ms.
  These are host arrival times during two ten-second windows. Both
  controller and protocol deadlines stayed unchanged. The production
  driver does not issue local PX4 shell commands.
* **Preparation.** In the second window two successive PX4 topic samples
  reported velocity mode requests with advancing timestamps. This
  confirms receipt of the preparation stream. It cannot prove that
  the aircraft would enter Offboard or follow the path. PX4 starts in
  Hold, where the driver has refused preparation since 16 December 2026.
  The current campaign checks that refusal, then uses a simulator-local
  command to select altitude mode before it prepares.
* **Parameters and resume.** The driver read the integer airframe ID
  and changed and restored simulated north wind. PX4 rejected command
  224 with result 3 (unsupported). The driver now resumes PX4
  [another way](#resume) and refuses while it is disarmed.
* **Loss.** With PX4 suspended and its socket open, the heartbeat
  expired after the 1,500 ms limit. The final UDP snapshot remained
  available for inspection with unhealthy position. The controller
  returned release and the driver refused another parameter read.

### Repeat the PX4 check

Use a trusted clean Linux checkout of PX4 with the
[PX4 build dependencies](https://docs.px4.io/main/en/dev_setup/dev_env_linux).
The recorded build used Debian 13 ARM64, GCC 14.2, CMake 3.31.6 and
the Python dependencies in the release's Tools/setup/requirements.txt.
Build the SIH simulator from the pinned revision, outside Drone.

```sh
set -eu
git clone --depth 1 --branch v1.18.0 https://github.com/PX4/PX4-Autopilot.git
cd PX4-Autopilot
test "$(git rev-parse HEAD)" = 935addf1d6bec6e955b155494a52e7eb4b750eb3
git submodule update --init --recursive --depth 1 src/modules/mavlink/mavlink
git submodule update --init --depth 1 src/drivers/gps/devices src/lib/events/libevents \
  src/modules/uxrce_dds_client/Micro-XRCE-DDS-Client src/lib/cdrstream/cyclonedds \
  src/lib/cdrstream/rosidl src/lib/heatshrink/heatshrink src/lib/crypto/monocypher
make -j2 px4_sitl_sih
export sitl="$PWD/build/px4_sitl_sih"
```

From the Drone root in the same shell, mount that build read-only.
Use the same architecture and a compatible Linux runtime. The runner
checks the embedded revision, records the executable digest and
requires a non-root account with only loopback. Its UDP peer must
belong to the spawned simulator. The revision string does not
authenticate an arbitrary third-party binary.

```sh
set -eu
campaign=$(mktemp -d)
chmod 755 "$campaign"
bun build scripts/qualify-px4.ts --target bun --outfile "$campaign/qualify.js"
docker run --rm --network none --cap-drop ALL --security-opt no-new-privileges \
  --user 1000:1000 -w /tmp -v "$sitl:/sitl:ro" -v "$campaign:/campaign:ro" \
  oven/bun:1.4.4@sha256:1d22548f177f4ff38e0c15baa3c2c46c6c2060ba2d1bc573bb4720b407548f1d \
  timeout 180 bun /campaign/qualify.js
```

Treat the JSON on stdout as evidence only after exit zero. PX4 logs
go to stderr. The synthetic latitude and longitude are both 1 degree
and simulator home is 10 m MSL. Every survey altitude is relative
to home. Never send this fixture to a physical controller. A booting
Pixhawk, Pi serial timing, loaded flight and real imagery need
separate tests.

## Driver services on real firmware

`--services` runs every bounded driver service against the simulated firmware while it stays disarmed.
Two workflows build the pinned commits and repeat this on every driver change. The retained results are
[ArduCopter 4.7.3](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-services.json) and
[PX4 1.18.0](https://github.com/stacksjs/drone/blob/main/docs/px4-sitl-services.json).

| Service | ArduCopter | PX4 |
| --- | --- | --- |
| Message interval readback | 5 Hz as requested | 5 Hz as requested |
| Clock offset | 8 round trips | 8 round trips |
| Parameter table | 1,389 entries | 970 entries |
| Parameter descriptions | Refused, as it stores none | 1,880 read in 1 s. They cover all 970 live parameters with the right type and limits. A value above its limit was refused and an allowed one written |
| [Mode and disarm commands](#commands-that-check-the-vehicle-state) | Hold, return and hold again, each confirmed by a heartbeat. Starting a mission without a plan, taking off while disarmed and a forced arm were refused before sending | The same, and a raw takeoff was refused before sending |
| Setting home | Confirmed by its own report | Confirmed by its own report |
| `COMMAND_INT` reposition | Refused while disarmed | Accepted in Hold while disarmed |
| Aiming a gimbal and pointing it at a location | Reported angles within 0.5 degrees of the request and of the geometry | Angles sent to the servos within 2.5 degrees. A request of -60 degrees stopped near -45, while PX4's own report repeated -60 |
| Control of the gimbal | Not needed | Refused before the claim, then claimed, taken by another client, taken back and released |
| [Correction data](#correction-data-for-the-gnss-receiver) | Log counts all 9 fragments as used and none as discarded | Rebuilt byte for byte, up to 720 bytes |
| Vehicle date | Had none, then set and read back. An earlier date was refused | Had the right one. A later and an earlier date were refused |
| [Mission items](#missions) | 13 commands and terrain altitude, exact after its home item | The 12 commands it has, exact |
| Fence and rally plans | Stored, read back, cleared | Stored, read back, cleared |
| Listing and copying files | 31 entries over several pages, 70,000 bytes | 31 entries over several pages, 70,000 bytes |
| Copying a flight log | Equal to the simulator's own file, two ways | Equal to the simulator's own file, two ways |

Copied files and logs are compared with the files the simulator itself wrote. The first PX4 run found a
driver fault: PX4 sends full log packets past the end of the requested range, so a log above 256 KiB was
refused. The driver now keeps only the bytes it asked for, and the scripted peer behaves the same way.

ArduPilot's simulator does not list files that sit directly in `/`. Folders and everything inside them are
listed. These are loopback runs of a simulator. They show protocol behavior, not flight, radio links or
storage on a real board.

### Restarted firmware and signing

`--recovery` kills the actual firmware process and starts it again under `createDriverConnection`, first
without signing and then with it. The vehicle stays disarmed. Retained results:
[ArduCopter 4.7.3](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-recovery.json),
[PX4 1.18.0](https://github.com/stacksjs/drone/blob/main/docs/px4-sitl-recovery.json).

| Step | ArduCopter over TCP | PX4 over UDP |
| --- | --- | --- |
| Kill it while a request is unanswered, then reconnect | Same identity, request still blocked | Same identity, request still blocked |
| Set a first key, then replace it | Both took effect | Both took effect |
| Unsigned, wrongly signed and replayed writes | Ignored | Ignored |
| Three signed restarts | Reconnected each time | Reconnected each time |
| A changed parameter after those restarts | Kept | Kept |
| The replaced key | Refused | Refused |

Three driver faults came out of this work. Scripted peers had hidden all of them:

- ArduPilot's signing time starts at least a minute ahead after each start. The driver refused anything
  more than a minute ahead and did not follow the vehicle's time, so the two could refuse each other.
- PX4 comes back with the time its key was set. The driver called those packets too old and waited for a
  newer one, which PX4 sends only after it hears a signed packet.
- A vehicle can restart over UDP before its heartbeat expires. The driver kept the old session.

## Native Stacks tooling

```sh
./buddy drivers:bench --driver ardupilot --drop-first-ack
./buddy drivers:bench --driver px4 --signed --drop-first-ack
./buddy drivers:bench --driver px4 --transport tcp --signed --drop-first-ack
bun run runtime:cli
./storage/runtime-build/cli/drone drivers:bench --driver px4 --signed
bun tests/fixtures/drivers/evaluate.ts
```

`drivers:bench` uses native Stacks `defineCommand()` and is shared by Buddy and the compiled CLI.
It creates a scripted loopback UDP or TCP peer with the selected firmware identity, performs discovery,
negotiates a requested 5 Hz message interval and reads it back, lists 24 parameters with one lost entry,
sets and confirms home, reads/writes an integer, uploads/downloads two waypoints,
requests resume at item 1 and sends one `COMMAND_INT` reposition. The optional ACK drop verifies a retry with confirmation 1.
The public signing key is a test vector, never a deployed credential. All sockets/timers close.
The [retained report](https://github.com/stacksjs/drone/blob/main/docs/driver-protocol-evidence.json) identifies this as a protocol peer, not actual
ArduPilot/PX4 firmware, SITL flight, HIL or measured vehicle execution.

## Public driver contract

```ts
import { createPx4Driver } from '../resources/functions/drone/drivers'

const driver = await createPx4Driver({
  kind: 'sitl', listenPort: 14540, sitlPort: 14580,
})
try {
  const capabilities = await driver.protocol.discover()
  await driver.protocol.setMessageRate(32, 5)
  const current = await driver.protocol.readParameter('EXISTING_PARAM')
  // Only after checking the simulator's parameter metadata and intended value:
  await driver.protocol.writeParameter(current.id, current.value, current.type)
  // uploadMission(items), downloadMission(), resumeMission(index)
}
finally { driver.close() }
```

The ArduPilot factory has the same interface. Use only a local simulator endpoint without physical
forwarding. `listenPort: 0` chooses an ephemeral local port, exposed as `localPort`. Target system
and component default to 1/1 and are explicit options. Client identity is 245/191. Loopback IP,
peer port and source identity are pinned. A matching quadcopter firmware heartbeat must precede
transactions even when a destination port was configured. There is no multi-vehicle router.

The engine runs under `resources/functions/drone/drivers/`; it has no dependency on the owned
runtime, authority supervisor or future mission engine. Domain workflows can replace these drivers.
Stacks owns command discovery, packaging, tests and read-only capability reporting. No database
queue or HTTP retry middleware owns this clock-sensitive protocol state.

`protocol.snapshot()` reports negotiated capabilities, source, heartbeat time, active operation,
quarantined transaction keys and terminal faults. It does not transmit or refresh time. It contains
no keys or physical authority. Constructor options are captured; changing `kind` on the caller's
object cannot promote a physical receiver.

## TCP framing, loss and reconnection

Select TCP explicitly through either public factory:

```ts
const driver = await createPx4Driver({ transport: 'tcp', kind: 'sitl', port: 5760 })
```

TCP always connects to literal `127.0.0.1`, with a 2-second connection deadline and a separate
2-second deadline for the first matching heartbeat. The configured system/component and firmware
identity must match before TCP telemetry can be admitted. No arbitrary host, serial port, physical
writer or forwarding service is added. Existing UDP options and default transport remain compatible.
Connect and initial-heartbeat admission check their absolute deadlines in the receiving callbacks,
so a delayed timer cannot admit a late connection or first heartbeat after an event-loop pause.

The stream decoder reconstructs v1/v2 packets across fragmented or coalesced reads, with CRC and
the existing strict signing verifier. Its partial-frame storage is 280 bytes, the signed MAVLink 2
wire maximum; each decoding call accepts at most 65,536 bytes. TCP reads larger than that are
processed in bounded chunks. Invalid CRC/length candidates for supported unsigned messages
can resynchronize without refreshing telemetry. An unsupported message has no known CRC extra.
The reader consumes its complete declared envelope, including any signature, and never
searches the payload or checksum for another frame. A damaged length on an unsupported
message can therefore lose subsequent bytes within that envelope. Unknown dialects and
unsupported flags cannot satisfy a transaction. A decoder reset
clears framing bytes while preserving the supplied verifier's in-session replay watermark.

The [mixed stream fixtures](../tests/fixtures/px4-sih-stream.json) come from an isolated,
disarmed PX4 1.18.0 SIH quadrotor. A HIGHRES_IMU payload contained start markers and
an EXTENDED_SYS_STATE checksum began with FE. The tests split these packets before
a LOCAL_POSITION_NED message at every byte boundary. The Linux pseudo-terminal
test also sends the original consecutive IMU and position packets.

In one 25.5 s loopback observation, the receiver consumed 8,780 UDP packets
(521,577 bytes) from the onboard stream. Replaying those bytes in arrival order
through the [HomeOS virt guest](raspberry-pi.md#test-the-homeos-heartbeat-receiver-in-qemu)
and the Drone serial reader gave the same accepted counts as preserving packet
boundaries. Both accepted 20 heartbeats, 100 SYS_STATUS reports and 600 positions.
Before the framing fix the serial reader accepted 598 positions. The longest observed
heartbeat gap was about 1,239 ms, longer than the 1,000 ms combined freshness window.
This replay cannot establish a continuous fresh sample or physical link performance.

The per-connection stream watermark is 4 KiB so native pressure is observed below the separate
application cap. Outbound bytes awaiting write callbacks are capped at 16 KiB, alongside the runtime's reported
queue length. A write that reports backpressure is already accepted by the stream and is never
resent on `drain`. Further writes during pressure terminate the session. No drain or write-callback
progress for 500 ms also terminates it. These are application buffering bounds, not confirmation
that a peer received or executed a command. Focused tests exercise the bound against an actual
paused loopback peer; they do not establish kernel buffer capacity or hardware link timing.
Native loopback campaigns distinguish the drain timeout from callback progress below the watermark,
and verify recovery within budget without resending accepted bytes.
Drain and write callbacks check expiry before crediting progress, so a delayed event loop cannot
reset an already expired output budget. A backpressured stream still holds unsettled writes, so both
500 ms limits can run at once. If nothing settles, the older callback expires first and a poll landing
between the two deadlines reports write progress. A poll after both reports the drain.
`transportSnapshot().expiry` retains the reported cause, the clock value used for the decision and
both deadlines it compared, or null for a limit that was not running. These host observations do not establish real-time scheduling.

An explicitly typed TCP factory result also provides `transportSnapshot()`. Its detached, read-only
record reports connection state, backpressure, pending callback bytes, runtime writable bytes and
active progress/block timestamps in the local `performance.now()` clock domain. These local queue
observations do not establish remote receipt or execution and cannot change transport authority.

Use `startTelemetryWindow()` on a TCP or UDP adapter to reset just the counters,
then read `telemetryWindow()` for a detached snapshot. The maximum
gap includes both partial intervals at the edges of the window.
Neither method changes protocol deadlines or telemetry freshness.
After a terminal protocol fault, a late burst cannot update the last
telemetry snapshot. UDP retains its last sample with position health
inhibited. TCP withdraws it on transport failure.

EOF, socket failure, heartbeat expiry and explicit close reject pending work and discard partial
frames. An adapter never reconnects by itself. Close the old adapter, reconcile any uncertain remote
effects, then create a new one, or use the supervised connection below. The new session
requires fresh heartbeat/capability discovery, and PX4 setpoints require fresh explicit priming.
An already accepted write may still reach the old peer after local failure. Fresh construction
does not solve stale-ACK ambiguity or exclusive remote plan ownership; those issue #7 gates remain
open. A [signing store](#signing-and-replay-boundaries) keeps replay state across sessions.

### Automatic reconnection

`createDriverConnection('px4', options)` replaces a lost adapter with a new one over TCP or UDP. It is
opt-in, and it never repeats a command, parameter write, mission transfer or setpoint.

```ts
const connection = createDriverConnection('px4', { transport: 'tcp', kind: 'sitl', port: 5760 })
const driver = connection.current() // null until ready. Fetch it again after every change.
```

- Each session needs a matching heartbeat within 2 s and, for a simulator, its own discovery.
- Retries wait 250 ms, then double up to 8 s. The eighth failure in a row stops the connection.
  Only a connection that stays ready for 10 s resets that count.
- A transaction with an unknown outcome stays blocked in later sessions. Read the vehicle's real state,
  then call `reconcile(key)`. After a timeout on a working link, call `restart()` first.
- A different UID, software version or capability set stops the connection instead of adopting it.
- Signed connections need a [signing store](#signing-and-replay-boundaries), so packets from the earlier session stay refused.
- `telemetry-only` connections come back without sending a byte.
- A simulator session also ends when the vehicle's boot clock steps back by more than a second. Over UDP
  that can be the only sign of a restart. A vehicle that restarts within about a second of its last start
  can still go unnoticed, and so can one that does not send its position.

Tests use scripted TCP and UDP peers. CI also [restarts both pinned firmwares](#restarted-firmware-and-signing).

## Discovery, commands and timing

Discovery sends `MAV_CMD_REQUEST_MESSAGE` (512) for `AUTOPILOT_VERSION` (148). Both an accepted
`COMMAND_ACK` and a version response are required, in either order. MAVLink 2 capability is required
for the new microservices; legacy v1 telemetry and velocity behavior remain compatible. Mission
transfers require the advertised `MISSION_INT` capability. Changed UID, software version or
capability data invalidates the session. Target discovery selects only the configured system/component
and chosen firmware profile; it does not infer a vehicle from arbitrary packets.

`sendCommand(id, params, { signal })` sends finite, bounded float32 parameters in `COMMAND_LONG`.
This generic API is SITL-only and may affect the local simulator, including if a caller explicitly
chooses an arm/mode command. It ends at the ACK, and most commands have no checks of their own. Do not
interpret generic serialization as vehicle-specific command support. Two requests are refused because
their effect is easy to miss:

- Forced arming or disarming (command 400 with 21196 or 2989) skips the safety checks of the vehicle.
- A raw takeoff (22) on PX4. PX4 [uses the position in this command](https://github.com/PX4/PX4-Autopilot/blob/v1.18.0/src/modules/navigator/navigator_main.cpp), so zeros mean latitude 0, longitude 0.

### Commands that check the vehicle state

These check what the vehicle reports first and send nothing when it is not ready. After the ACK they wait
for a report that shows the change. They are SITL-only like everything else here.

| Function | Needs | Confirmed by |
| --- | --- | --- |
| `arm()` and `disarm()` | A report of being on the ground | A heartbeat with the new arming state |
| `setMode(mode)` | A transferred, unchanged plan for `mission`. On PX4 an armed vehicle for `mission` and `takeoff`, and the ground for `takeoff` | A heartbeat with exactly that mode |
| `takeOff(heightM)` | ArduCopter, armed, in Guided and on the ground. 2 to 120 m | A landed state of taking off or in the air |
| `readLandedState()` | Nothing | Returns `on-ground`, `taking-off`, `in-air`, `landing` or `unknown` |

Modes are `hold`, `mission`, `return` and `land` on both, `guided` on ArduCopter and `takeoff` on PX4.
On ArduCopter `hold` is Brake, because Loiter follows the throttle stick and can descend. On PX4,
`takeoff` climbs to the height in its own `MIS_TAKEOFF_ALT`.

Three heartbeats that still show another state end the operation as `rejected`. The state is then known,
so the command can be sent again. A missing ACK still leaves the outcome uncertain. The vehicle can change
between the check and the command, so its own checks remain the last word. A confirmed takeoff has left
the ground, not reached its height, and a confirmed mode does not show that the vehicle follows it.

`sendLocationCommand({ action, latitudeDeg, longitudeDeg, altitudeM, altitudeReference })` sends one
`COMMAND_INT` (75) and is SITL-only too. `action` is `set-home` (179), `reposition` (192) or
`point-at` (195). Integer degrees keep about 1 cm, while a `COMMAND_LONG` float can be off by most of
a metre. The peer must advertise the `COMMAND_INT` capability. The packet has no confirmation field,
so a retry repeats identical bytes. A command ID has one uncertain outcome whichever message carried
it, so a lost `COMMAND_INT` also blocks the matching `COMMAND_LONG`. An ACK of 7 or 8 names the
message the autopilot wants, and the driver never switches messages by itself.

Two values are refused because the pinned firmware would quietly change their meaning:

- PX4 1.18.0 [copies z without its frame](https://github.com/PX4/PX4-Autopilot/blob/v1.18.0/src/modules/mavlink/mavlink_receiver.cpp), so PX4 accepts only `msl` altitudes here.
- ArduPilot Copter 4.7.3 [reads a 0, 0 home as the current position](https://github.com/ArduPilot/ardupilot/blob/Copter-4.7.3/libraries/GCS_MAVLink/GCS_Common.cpp), so that location is refused for both.

`pointGimbal({ pitchDeg, yawDeg, yawReference })` aims a camera gimbal. `yawReference` is `vehicle`, or
`north` to hold a compass direction while the vehicle turns. The ACK only means the request was accepted,
and ArduPilot limits the angles to its own settings without saying so. `readGimbal()` returns the
reported attitude. For a gimbal moved by plain servos, ArduPilot has no sensor and reports the angles it
asked for. All gimbal functions are SITL-only.

PX4 obeys one client at a time and refuses aiming from the others:

| Function | What it does |
| --- | --- |
| `readGimbalControl()` | Says which client is in control, if any |
| `claimGimbal()` | Takes control and waits until PX4 reports it. Refuses when another client has it, unless called with `{ takeOver: true }` |
| `releaseGimbal()` | Gives up control. Does nothing when another client has it |
| `readGimbalOutput()` | Returns the angles PX4 is sending to the servos, against the vehicle and against north |

PX4 itself lets any client take control at any time, so holding it is not a lock. Clients are told apart by
their MAVLink IDs only. PX4 1.18.0 ignores the gimbal number, so only gimbal 1 is offered.

Check `readGimbalOutput()` after aiming a PX4 servo gimbal, not `readGimbal()`. PX4's attitude report
[repeats the request](https://github.com/PX4/PX4-Autopilot/blob/v1.18.0/src/modules/gimbal/output_rc.cpp),
also when a limit such as `MNT_MIN_PITCH` stops the servos earlier. With `MNT_DO_STAB` at its default of 0,
PX4 accepts a `north` request and reports it as reached, but
[does not move the yaw servo](https://github.com/PX4/PX4-Autopilot/blob/v1.18.0/src/modules/gimbal/output.cpp).

PX4 also denies a request for either angle report when it has just streamed one and has nothing newer. The
driver waits for the next sample and asks again. Four denials in a row mean there is no such gimbal.

Remote cancellation with `COMMAND_CANCEL` (80) is not offered. MAVLink marks it as work in progress,
and neither pinned firmware handles it. Aborting a local operation stops waiting and leaves the
remote outcome uncertain.

`setMessageRate(messageId, hz)` uses command 511 and permits 0.1..50 Hz. Its ACK proves acceptance
of the request, not measured delivery rate. A denied/unsupported ACK is a typed rejection.

These operations also compare the autopilot's own report instead of trusting an ACK:

- `setHome({ latitudeDeg, longitudeDeg, altitudeM })` sends `set-home`, waits for its ACK, then requests
  `HOME_POSITION` until a report matches. Reports that arrive before the ACK do not count. The match allows
  one unit in the seventh decimal and 2 cm of height, because PX4 truncates and ArduPilot stores whole
  centimetres. If no match arrives, the operation times out and stays uncertain.
- `readHome()` returns the home the autopilot reports, above mean sea level.
- `readMessageInterval(messageId)` returns `streaming` with its interval, `disabled` or `unavailable`.
  An autopilot can round or limit a requested rate, so compare the two yourself.

Other commands still end at their ACK. A matching report is protocol evidence, not proof of motion.

| Bound | Behavior |
| --- | --- |
| Active operations | One per driver session, no unbounded queue |
| Initial response wait | 500 ms |
| Retries | Three after the initial send; command confirmation increments |
| In-progress ACK | No command retransmission; wait up to 5 s for another update/final ACK |
| Entire operation | 30 s maximum, including mission stages/progress |
| Matching heartbeat | Expires after 1500 ms, before a late heartbeat can revive the session |
| Ambiguous transaction keys | At most 64; then the session terminates |
| Download completion record | One final item or empty COUNT, retained up to 10 s for re-ACK |

Both adapters poll every 25 ms and emit a client heartbeat at 1 Hz only after explicit SITL
capability discovery. The pure engine can also be driven by deterministic `tick()` calls in tests.
Clock reversal, link expiry, transport failure and close terminate pending work and require a new
adapter. Node/Bun event-loop timing is not a real-time safety mechanism.

ACKs are matched by source, command and optional recipient fields. Progress never implies completion.
A final accepted ACK returns `executionConfirmed: false`: validate actual mode/mission/vehicle state
separately. MAVLink command ACKs have no request nonce. Operations are serialized; mission duplicates are handled by their transfer stage, and
timeout/cancellation quarantines the affected key, including every command stage
of resume. Repeating an uncertain command requires a fresh connection and reconciliation of remote
state. This does not establish exactly-once execution or eliminate all stale-response ambiguity.

All operations accept `AbortSignal`. An already aborted signal sends nothing. Active cancellation
stops local retries and rejects; mission cancellation sends a best-effort `MISSION_ACK` cancellation.
There is no remote cancellation. A remote command or partial write
may already have taken effect, even when the local result is cancelled or timed out.

## Parameters

Capabilities select bytewise or C-cast encoding; contradictory advertised encoding bits are rejected.
When neither bit is advertised, the explicitly selected profile supplies PX4 bytewise or ArduPilot
C-cast encoding and reports `encodingEvidence: 'explicit-driver-profile'`. This compatibility fallback
is visible, not inferred from whichever packet arrives first. Verify it against the actual firmware
version during the outstanding SITL campaign.

IDs are 1..16 printable ASCII characters without spaces, with exact handling of a full 16-byte name.
Single reads are by name and nothing is cached. `listParameters()` reads the whole table, up to 4096
entries, and returns it in index order. Entries that go missing are requested by index, ten at a time, so
one lost packet does not restart the list. The 30 s operation limit still applies. A changed count, a
name under two indices or an index under two names is refused, because the table changed during the read.
A failed list changes nothing on the vehicle and leaves nothing uncertain. A write first reads
metadata, requires the same type, sends `PARAM_SET`, then explicitly requests/readbacks the value.
This supports ArduPilot implementations that omit a set echo. Old/mismatched values cannot confirm
a write; retries remain bounded. Unrelated parameter broadcasts are ignored by ID.

Supported types are uint8/int8, uint16/int16, uint32/int32 and finite float32. Integer ranges and
float32 overflow are checked; C-cast integers must survive float32 conversion exactly. Bytewise
integers use their actual raw bits, including patterns that would be NaN as floats. Unsupported
64-bit/extended types, non-finite floats, wrong metadata and malformed count/index/ID are refused.
A reported match confirms readback, not persistence across reboot or unchanged external ownership.

For a named request, [ArduPilot 4.7.3](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/GCS_MAVLink/GCS_Param.cpp#L396-L422)
echoes the request's index of -1 in an unsigned field. The ArduPilot driver
represents this as `index: null`. A zero count, other out-of-range indices
and an unsolicited sentinel on the PX4 profile remain invalid.

Writing a value that already is the default makes ArduPilot 4.7.3
[announce it with the type of the enclosing group](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AP_Param/AP_Param.cpp#L1210-L1215),
so an integer looks like a float. The first simulated fence flight found this, because the driver took it for a
refused write. The ArduPilot driver now ignores such an announcement and waits for the readback it asked for.

### Limits and units from the vehicle

PX4 stores a description of every parameter, built with the same firmware. `readParameterCatalog(protocol)`
asks the vehicle where it is, copies it over [MAVLink FTP](#files-on-the-vehicle) and returns limits, units,
named values, named bits and the read-only and restart flags.

- Every file has to match a checksum: the vehicle announces the one for its index, and the index holds the
  one for the parameter file.
- Only files on the vehicle are read. A web address is refused, even as the vehicle's own suggestion.
- Sizes are bounded before and after unpacking. The files are `.xz`, which Bun cannot read, so the driver
  has its own decoder for plain LZMA2.
- ArduPilot stores no description, so the request is refused there.

`parameterValueProblem(description, value)` says why a value does not fit, or returns null.
`writeDescribedParameter(protocol, catalog, id, value)` refuses such a value before anything is sent, uses
the declared type and reports whether the change needs a restart. `writeParameter` does not check a
description. A value inside its limits is one the firmware expects, not one that is safe for this vehicle.

## Missions

[ArduCopter firmware](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AP_Mission/AP_Mission.cpp#L2003-L2007)
returns frames 0 and 3 in integer waypoint messages. On ArduPilot downloads
only, normalize these to 5 and 6 respectively, preserving the altitude datum.

A mission holds up to 128 items. Each reads back exactly or fails. A stored item with a setting this
driver does not model, such as a clock-time delay, a landing heading or a throttle, is refused instead of
being simplified.

| Item | Command | ArduPilot | PX4 |
| --- | --- | --- | --- |
| Waypoint, takeoff, landing, timed hold, return | 16, 22, 21, 19, 20 | Yes | Yes |
| Delay, ground speed | 93, 178 | Yes | Yes |
| Jump back or ahead, 1 to 100 repeats | 177 | Yes, not to home | Yes |
| Point at a place, stop pointing | 195, 197 | Yes | Yes |
| Photo every so many metres, stop | 206 | Yes | Yes |
| One photo, or several at an interval | 2000 | Yes | Yes |
| Whole turns around a place, 1 to 255 m | 18 | Yes | No such item |
| Altitude above terrain | frame 11 | Yes | No such frame |

An upload is checked as a whole first. A jump must target another item of the same plan that is not itself
a jump, and endless repeats are refused. Items a firmware lacks are refused before anything is sent.
Both firmwares flew [a leg repeated by a jump](#both-firmwares-fly-an-uploaded-plan), and ArduCopter
flew [turns](#turns-around-a-place). For the photo, pointing and terrain items only storage was checked:
no simulator here has a camera, gimbal or terrain data. ArduPilot needs that data on board, or a terrain
leg fails in flight.

Hold and delay take whole seconds because ArduPilot stores a hold as an integer. Takeoff and landing leave
the heading to the autopilot, since ArduPilot does not keep one. ArduPilot also
[keeps home in the first item](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AP_Mission/AP_Mission.cpp#L824-L828),
so its driver refuses anything but a waypoint there.

Frames 5/6 mean GLOBAL_INT MSL or GLOBAL_RELATIVE_ALT_INT home-relative altitude; latitude/longitude use 1e7 scaled
integers. These frames are distinct from the owned controller's LOCAL_NED. Latitude, longitude,
altitude and waypoint parameters are bounded; yaw `null` encodes the standard NaN “use current yaw”.
Other NaNs/infinities, local frames, other commands and non-autocontinue items are unsupported.
A mission item is not a flight command: uploading one does not arm the simulator or start the mission.
This is a transport subset, not an airspace, terrain or mission safety validator.

Upload is COUNT, ordered REQUEST_INT/ITEM_INT, then accepted ACK only after all items were requested.
Repeated prior requests are served without advancing progress. The legacy REQUEST message is answered
with ITEM_INT. Download is REQUEST_LIST, stable bounded COUNT, sequential REQUEST_INT/ITEM_INT and
final ACK. A bounded completion record re-ACKs matching final-item/empty-COUNT retries for up to
10 seconds, including during a following resume request. New uploads/downloads clear it. Ahead-of-order items cannot advance progress; conflicting duplicates/count changes fail.
A zero-item transfer is supported. Uploading an empty list replaces the simulator plan with an empty
plan, so call it deliberately. Cancellation/failed transfer makes remote plan state uncertain.

### Turns around a place

**ArduCopter 4.7 ignores the direction of turns in a plan.** It stores and returns the direction, then
[starts the circle](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/ArduCopter/mode_auto.cpp#L586-L589)
with [the rate from its settings](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AC_WPNav/AC_Circle.h#L69).
The sign of `CIRCLE_RATE` therefore decides every turn: positive is clockwise. In CI a circle planned
counterclockwise was flown clockwise. From their source, 4.5 and 4.6 use the plan's direction, and so does the
development version after 4.7.

- On 4.7, `uploadMission` reads `CIRCLE_RATE` before it sends a plan with turns. It refuses turns that would go the
  wrong way, or never finish because the rate is zero, and names their items.
- To fly counterclockwise there, make `CIRCLE_RATE` negative first. One plan cannot hold both directions.
- `allowWrongTurns` sends the plan anyway. The setting can still change after the upload.
- `CIRCLE_RATE` also limits how fast the vehicle turns, in degrees per second. The plan's ground speed and the
  allowed acceleration can make it slower.

CI flies the same two circles in each direction (`--turns=clockwise`, `--turns=counterclockwise`) at a planned 2 m/s.
Each flight first has to refuse a plan with one circle the other way. The angle counts from within 1 m of the circle:

| Circle | `CIRCLE_RATE` 20 | `CIRCLE_RATE` -20 | Farthest from the circle | Fastest |
| --- | --- | --- | --- | --- |
| Two turns, 10 m radius | 706° clockwise | 705° counterclockwise | 0.77 m | 2.0 m/s, the plan's speed |
| One turn, 5 m radius | 340° clockwise | 339° counterclockwise | 0.93 m | 1.8 m/s, about 20° per second |

Both flights landed within 4 cm of home. There was no wind.

## Fences and rally points

`uploadFence`/`downloadFence` and `uploadRally`/`downloadRally` use the same bounded exchange with mission
types 1 and 2. The autopilot must advertise each plan type. Each plan has its own uncertainty key, so an
unknown fence outcome does not block the mission, and a message for one plan never advances another.

A fence is a list of regions to stay inside or outside: polygons of at least three vertices, or circles.
A MAVLink fence region has no height. A download rebuilds the regions and refuses a polygon that is cut
short or mixed with another.

The driver does not send fence return points, because neither vehicle would use one. [PX4 skips it](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/navigator/geofence.cpp#L258-L261) when it
loads a fence. In ArduPilot, [only ArduPlane returns to it](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/ArduPlane/fence.cpp#L169). Use a rally point instead. A stored
fence that has a return point is reported as unsupported and can still be replaced.

A rally point has an altitude above sea level or above
home. [ArduPilot stores it in whole metres](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AP_Rally/AP_Rally.h#L30),
so its driver refuses a fraction before sending.

An accepted upload shows that the plan was stored. It does not show that fence checking is enabled, what
the autopilot does at a boundary, or that a return will use a rally point. Those are autopilot settings
this driver does not change. An empty list removes the stored plan, so send one deliberately. The scripted
peers, pymavlink vectors and [both simulated firmwares](#driver-services-on-real-firmware) cover storage.

### A fence and a rally point in flight

A stored fence does nothing until the autopilot's own settings say so. CI flies one plan across
three fences on each pinned simulator, and only the fence action differs between the two flights of a pair:

- **Circle** (`--fence=report`, `--fence=return`): a closed circle of 6 m radius on one leg of the plan.
- **Notch** (`--fence=notch-report`, `--fence=notch-return`): a polygon to stay inside, with a 12 m wide notch cut into
  it. Every place in the plan is inside the polygon, and the same leg crosses the notch.
- **Block** (`--fence=block-report`, `--fence=block-return`): a closed 12 m square over the same stretch of the leg.

A seventh flight (`--fence=clear`) loads the circle and the notch at once, set to return, and reaches the same places by a detour
planned to stay 4 m from both. The [route check](#check-a-route-against-a-fence) has to block the straight route for
both regions and call the detour clear with a margin of 3 m.

| Result | ArduCopter 4.7.3 | PX4 1.18.0 |
| --- | --- | --- |
| Settings | `FENCE_ENABLE` 1, `FENCE_ACTION` 0 or 1 | `GF_ACTION` 1 or 3 |
| Report only, all three fences | Crossed it, finished the plan, landed at home | The same |
| Return: deepest past the edge of the circle | 2.1 m | 2.2 to 2.7 m |
| Return: deepest past the edge of the notch | 2.1 m | 2.4 to 2.5 m |
| Return: deepest past the edge of the block | 2.1 m | 2.3 to 2.7 m |
| Return: landing, all three fences | 0.02 m from the rally point | 1.0 m from the rally point |
| Detour: closest to either shape | 4.0 m | 3.8 m |
| Detour: outcome | Finished the plan, landed at home | The same |

What this showed:

- **The plan was accepted.** Both firmwares check the places in a plan and not the path between them, so an
  accepted upload does not mean that the route stays clear of a fence. [Check the route](#check-a-route-against-a-fence)
  first. Before each flight that crosses, that check has to name the two legs that do.
- **The vehicle does go in.** It reacts after it has crossed the edge. These flights were at 2 m/s without wind,
  and a faster vehicle goes further. Leave room around anything that must not be reached.
- **PX4 waits first.** It holds for 5 seconds before it returns.
- **PX4 is back in mission mode after landing.** Its return ends when it disarms, and then the plan is selected
  again. Mission mode starts the plan on the next arming, so choose another mode first. ArduCopter stays in its
  return mode.
- **A rally point is not always used.** PX4 needs it more than 10 m from home and at least 2 m closer than home.
  ArduCopter goes home when that is closer, or when the nearest point is further than `RALLY_LIMIT_KM`, 0.3 km
  by default. With `RALLY_INCL_HOME` at 0 it ignores that home is closer. These rules come from the pinned
  sources. The flights only cover a rally point that is closer than home.

A straight leg between two places inside a circle cannot leave it, so a circle to stay inside needs a plan with
[a place outside it](#a-place-outside-the-fence).

### A place outside the fence

Both firmwares check the places in a plan, but not at the same moment. CI loads a circle of 14 m radius to stay inside and a
closed circle beside the route, then sends a plan with one place 10.7 m outside the first circle
(`--fence=area-report`, `--fence=area-return`). [The route check](#check-a-route-against-a-fence) names both legs to
that place, and only for the first circle.

| Result | ArduCopter 4.7.3 | PX4 1.18.0 |
| --- | --- | --- |
| Upload | Accepted | Accepted, then reported `Geofence violation for waypoint 4` |
| Start | Started | Refused mission mode, with either fence action |
| Report only | Left the circle, finished the plan, landed at home | Not flown |
| Return | Turned back at the edge, reached 2.0 m outside, landed 0.03 m from the rally point | Not flown |
| Circle widened to 40 m | Not flown | Finished the plan, landed at home |

- **PX4 checks a stored plan again when a new fence arrives.** Only the wider circle was sent, and the plan that it had
  refused then started. [A height limit](#a-height-limit-in-flight) is a setting, and there the plan has to be sent again.
- **The closed circle changed nothing.** With several regions loaded, both pinned sources require the vehicle to be inside
  every region to stay inside and outside every closed one. The next flight shows an exception in each firmware.

### Two areas to stay inside

CI loads two overlapping 14 m circles to stay inside (`--fence=overlap`). Home is inside the first and outside the
second. Every place in the plan is inside at least one of them.

> **PX4 ignores an area to stay inside that does not contain home.** The upload is accepted and a download returns the
> area, but it limits nothing. The only sign is the vehicle message `Geofence invalid, doesn't contain Home position`.
> `uploadFence` therefore reads home first and refuses such a fence on PX4 before anything is sent.

| Result | ArduCopter 4.7.3 | PX4 1.18.0 |
| --- | --- | --- |
| Both circles | Refused to arm: `Vehicle breaching Polygon fence` | Dropped the second circle, then refused the plan for the place outside the first |
| Either circle accepted (`FENCE_OPTIONS` 2) | Finished the plan at least 3.1 m inside one of them, landed at home | No such setting |
| Only the second circle | Not flown | Armed outside it, flew up to 12.5 m outside it, finished the plan, landed at home |

- **The refusal covers home at the time of the upload.** It cannot see a home that moves later. PX4 without a home keeps
  every area, so the driver sends the fence then. CI passes `allowIgnoredRegions` to show what PX4 does without the check.
- **The fence action was to return in every case.** PX4 did not react, because no area was left to leave.
- **[PX4's source](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/navigator/geofence.cpp#L334-L371) drops areas in two more cases:** a closed area that contains home, and an area that the
  current position would violate when a fence arrives while the vehicle is off the ground and the fence action is not
  none. Neither was flown.
- **[The route check](#check-a-route-against-a-fence) named both circles.** It asks for every area, so it is stricter than
  PX4 here, and than ArduCopter with that option.

### A height limit in flight

A height limit is a setting, not a stored region: `FENCE_ALT_MAX` with bit 0 of `FENCE_TYPE` on ArduCopter, and
`GF_MAX_VER_DIST` on PX4. CI sets it to 15 m above home and sends a plan with one place at 18 m
(`--fence=height-report`, `--fence=height-return`). The two firmwares treat that plan differently:

| Result | ArduCopter 4.7.3 | PX4 1.18.0 |
| --- | --- | --- |
| Upload | Accepted | Accepted, then reported `Geofence violation for waypoint 4` |
| Start | Started | Refused mission mode, with either fence action |
| Report only | Climbed through the limit, finished the plan, landed at home | Not flown |
| Return | Turned back 0.24 m above the limit, landed on the rally point | Not flown |
| Limit raised to 25 m | Not flown | Finished the plan, landed at home |

- **An accepted upload is not a plan that PX4 will fly.** The refusal comes as a vehicle message and when mission mode
  is selected. PX4 counts items from 1 in that message.
- **PX4 does not check a stored plan again when only a setting changes.** After raising the limit, remove the plan and
  send it again. Its source also skips the check when a limit is lowered, until mission mode is selected. That was not flown.
- **Wait more than a second between changing the limit and sending the plan to PX4.** Its navigator picks up changed
  settings at most once a second. One CI run sent the plan about half a second later and PX4 judged it by the old limit.
- **ArduCopter lowers its return height** to stay below the limit, less `FENCE_MARGIN`.

`checkHeightLimit(items, { driver, limitM, marginM, homeAltitudeM })` finds such a place before the upload. It sends
nothing, and an upload does not run it or depend on it.

- **`limitM`** is above home. Both firmwares measure from there by default, and both count reaching the limit as
  breaking it. It does not apply when `FENCE_ALT_MAX_TP` gives ArduCopter another reference.
- **`marginM`** has to cover how far the vehicle rises above a planned height. It has no default. Set it to at least
  `FENCE_MARGIN` on ArduCopter.
- **`blocked`** names each item that comes too close, with its height and what is left below the limit.
- **`unchecked`** names what it cannot judge: a return, a height above terrain, or one above sea level without
  `homeAltitudeM`. `clear` is `false` when there is one.

Before the simulated flights on both firmwares it named the place at 18 m, and nothing once the limit was 25 m.
[The route check](#check-a-route-against-a-fence) does not look at height, so a plan needs both.

### Check a route against a fence

`checkRouteAgainstFence(items, regions, { driver, start, marginM })` checks the straight legs of a plan before it is
uploaded. It sends nothing, and an upload does not run it or depend on it.

- **`start`** is where the vehicle takes off. ArduCopter
  [climbs where it stands](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/ArduCopter/mode_auto.cpp#L420-L423)
  and ignores the position of a takeoff item. PX4 flies to it.
- **`marginM`** is the distance that each leg must keep from every edge. It has to cover position error, wind and
  rounded corners. It has no default, because this driver cannot know them.
- **`blocked`** names each leg that comes too close, with its region and the distance it does keep. That is zero when
  any of the leg is on the wrong side.
- **`unchecked`** names each leg it cannot judge: a return, whole turns, or a leg over 2 km. `clear` is `false` when
  there is one.

A jump adds its leg back to the target. A leg has to satisfy every region, which is what both firmwares do by default.
ArduPilot can be set to accept any one of several stay-inside areas. This check stays stricter than that.

It does not know the height, the fence settings, a detour the vehicle makes, or the way to a rally point. A clear
result is not permission to fly. The simulated flights confirm the legs it blocks and one route it calls clear, at
2 m/s without wind.

## Resume

`resumeMission(index)` requires a successful upload/download in the current session and an in-range
index. It never arms and does not prove motion. The mission engine must reconcile what happens next.

* **ArduPilot.** Command 224 selects the item. After its ACK and a matching `MISSION_CURRENT`, command 193
  continues the plan. It does not change the flight mode.
* **PX4.** It has neither command, and its `MISSION_START` also arms. The driver sends
  `MISSION_SET_CURRENT`, waits for a matching `MISSION_CURRENT`, then selects Mission mode. It refuses while
  the vehicle is disarmed, because Mission mode would start the plan on the next arming.

`snapshot().plan` records the plan this session transferred. PX4 1.18.0 gives each plan an ID, returns it
with a transfer and streams it in `MISSION_CURRENT`. When the streamed ID differs, `changed` becomes `true`
and `resumeMission` refuses until the plan is transferred again, including between its two commands.
A report sent just before the vehicle adopts the plan can carry the old ID. That blocks a resume only until
the first report with the new one.
ArduPilot Copter 4.7.3 sends no plan ID, so `id` and `changed` are `null` there.

`checkPlan()` works on both. It reads the stored plan back and compares it with the one this session
transferred. An edit sets `changed` and blocks `resumeMission` in the same way. A match records
`checkedAtMs`, which proves the plan at that moment and no later. The comparison ignores what a firmware
rounds or does not keep: centimetres of altitude, some waypoint details, and ArduPilot's home item. Call it
right before resuming on ArduPilot. None of this locks the plan, so keep one client in charge of it.

### Mission progress

`snapshot().missionProgress` holds the latest report: current item, item count, state and the last reached
item. It is `null` until the first report and again when an upload starts. Ask for it with
`setMessageRate(42, 5)`. The values are what the autopilot says. They do not prove the aircraft's position.
ArduPilot leaves its home item out of the count.

### Both firmwares fly an uploaded plan

CI uploads one plan to each pinned simulator with `--mission`, interrupts it and lets it finish. It repeats
this on every driver change. Recorded flights: [ArduCopter 4.7.3](https://github.com/stacksjs/drone/blob/main/docs/arducopter-sitl-mission.json),
[PX4 1.18.0](https://github.com/stacksjs/drone/blob/main/docs/px4-sitl-mission.json).

| Step | ArduCopter | PX4 |
| --- | --- | --- |
| Take off, change speed, waypoints, hold, delay, land | Flown in order | Flown in order |
| Jump back to the first waypoint once | Those places flown twice | Those places flown twice |
| Closest approach to each point | 0.03 to 0.68 m | 0.12 to 1.20 m |
| 24 m leg at the uploaded 2 m/s | 13.6 s | 16.9 s |
| Drift during a 10 s pause | 0.15 m | 0.47 m. Four runs gave 0.34 to 1.0 m in the simulator's ground truth |
| State during the pause | `paused` | `paused` |
| `resumeMission` | Accepted, plan finished | Accepted, plan finished |
| Landing | 3 cm from home, disarmed itself | 0.4 m from home, disarmed itself |
| State after disarming | `active` at item 1 | `complete` |

ArduCopter rewinds its plan when it disarms and says `active` on the ground. Check `armed` before reading
that as a flight. PX4 starts a timed hold within `NAV_ACC_RAD`, 10 m by default, so it can leave before it
arrives. Use a waypoint with `holdSeconds` and `acceptanceRadiusM` there. These were simulated flights
without wind, a camera or a radio link.

## What the vehicle says

Both autopilots explain themselves in short texts, such as `PreArm: Compass not calibrated`.
`protocol.messages(after)` returns them, oldest first. It needs no request, so it also works on a
receive-only link, and the texts stay readable after the session ends.

- Each has a severity from `emergency` to `debug`, receipt times and a count. A repeat raises the count
  and its `sequence`. Pass the last `sequence` you saw to get only what is new.
- Long texts arrive in pieces and are joined. If a piece is lost, `complete` is false after 2 s and
  the text says `[missing]` in its place.
- At most 64 are kept. The least urgent go first, so routine notices cannot push out an emergency.
- Only the selected autopilot is heard, after its first matching heartbeat. Control characters are replaced.

The text is for people. Either firmware can reword it, so the driver never acts on it. On an unsigned
link it is no more trustworthy than other telemetry.

`./buddy telemetry:receive` prints each new text as a `vehicle-message-v1` line. The serial `--summary`
receipt leaves them out, because ArduPilot prints board serial numbers this way.

### PX4 events

PX4 also sends each notice as a numbered event. `protocol.events(after)` returns the event ID, severity,
vehicle boot time and raw arguments. Pass the last `arrival` you saw to get only what is new.

The wording is in a file on the vehicle, built with that exact firmware. `readEventCatalog(protocol)` reads it
with the same checks as [parameter descriptions](#limits-and-units-from-the-vehicle), and
`describeVehicleEvent(catalog, event)` returns the name, group, sentence and longer explanation. An event the
file does not list returns null. Notes meant for PX4 developers are left out. A receive-only link cannot
request the file, so it still reports numbers. `px4EventId('commander_armed_by')` gives the ID for a name in the
PX4 source.

Events are counted by the vehicle, so a lost one is noticed. In simulation the driver asks for it again,
up to three times. A receive-only link sends nothing and counts it as lost after 2 s. `eventCounts()`
separates events still waited for, lost, and dropped here to make room. At most 128 are kept, and reports
meant for software go first.

`telemetry:receive` prints each one as a `vehicle-event-v1` line, without those software reports.

## Logs and clock offset

`listLogs()` lists up to 1024 logs and asks again only from the first missing entry. `readLog(id, offset, length)`
returns up to 256 KiB of a log listed in this session. Lost packets are requested again by offset, and a log
that ends before its listed size is refused. `downloadVehicleLog` copies a whole log in those pieces and can
continue from the last byte written. Its SHA-256 covers the bytes received, because neither firmware sends a
checksum of the file. When a read fails or is cancelled, the vehicle is told to stop sending. The driver
cannot erase logs.

[ArduPilot ignores log requests while armed](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AP_Logger/AP_Logger_MAVLinkLogTransfer.cpp) and ignores a new request while it still answers another, so
one request is open at a time. [PX4 needs a listing first](https://github.com/PX4/PX4-Autopilot/blob/ddcaad6601be20453ec6acd0f08e567af3a7e1bb/src/modules/mavlink/mavlink_log_handler.cpp) and sends nothing when it has no logs. An
unanswered request is therefore a timeout, not an empty list. None of these reads leaves anything uncertain.

`measureClockOffset()` compares the autopilot's boot clock with this process's monotonic clock over eight
`TIMESYNC` round trips and keeps the fastest. The true offset at that moment is within half that round trip,
even if one direction was slower. Drift afterwards is not covered, so measure again for a long comparison. It
does not set a clock or provide the date.

`readDate()` returns the vehicle's own UTC date, or null while it has none. `setDate(Date.now())` gives a
disarmed vehicle the date and reads it back, because neither firmware answers the message:

- **Only forward:** neither firmware moves its clock back for this message. On ArduPilot a date also moves the
  time that guards signed packets, and that is stored. After a wrong future date it can refuse new signed
  clients that have the right time, so pass only a time you trust.
- **Already close:** a date within one minute is left alone.
- **Kept its own:** the call fails when the vehicle ignores the date. By default ArduPilot takes it from GPS
  only, and `BRD_RTC_TYPES` changes that.

## Files on the vehicle

These read the vehicle's files over MAVLink FTP. The driver cannot write, create, rename or delete one.

- `listFiles(directory)` returns up to 1024 names with their sizes, without the `.` and `..` that ArduPilot adds.
- `readFile(path, offset, length)` returns up to 64 KiB. `ended` means the vehicle had no more bytes.
- `readFileChecksum(path)` asks the vehicle to calculate the CRC32 of its own copy.
- `downloadVehicleFile(protocol, path, write)` copies a file of up to 16 MiB and compares that checksum.
  Each piece comes with a point to continue from. Bytes are confirmed only when the copy returns, so
  keep a partial copy apart from finished files.

ArduPilot builds paths such as `@PARAM/param.pck` while they are read, so two reads can differ. Those are
copied in one read of at most 64 KiB and returned with `verified: false`.

[ArduPilot](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/GCS_MAVLink/GCS_FTP.cpp) and
[PX4](https://github.com/PX4/PX4-Autopilot/blob/ddcaad6601be20453ec6acd0f08e567af3a7e1bb/src/modules/mavlink/mavlink_ftp.cpp)
repeat their last answer when they see its sequence number again. The driver repeats the same packet after
a loss, starts at a random number and resets its file session before each open. An answer for another client,
request or offset is never accepted as file bytes. These reads leave nothing uncertain.

CRC32 finds transfer errors and most edits. It does not prove who wrote a file.
[Both simulated firmwares](#driver-services-on-real-firmware) return the exact bytes.

## Correction data for the GNSS receiver

A base station or correction service sends RTCM 3 messages that help a receiver find a more exact position.
`createCorrectionReader()` finds them in a byte stream and checks each one. `relayCorrection()` passes one on:

```ts
const reader = createCorrectionReader()
for (const { bytes } of reader.push(chunk)) driver.protocol.relayCorrection(bytes, performance.now())
```

- **No confirmation:** MAVLink never acknowledges corrections. The result says how many packets were sent, not
  that they arrived or helped. Watch the vehicle's reported fix instead.
- **Size:** a message of up to 720 bytes fits. Longer ones are refused, because neither firmware can put them
  back together. Set the source to a shorter message type, such as MSM4 instead of MSM7.
- **Age:** a message received more than 5 s ago is refused, so a stalled source is not replayed late.
- **Exact multiples:** a message of 180, 360 or 540 bytes needs an extra empty packet to end it. The driver adds it.

This is SITL-only. The driver does not fetch corrections from a network or read a base station's port.

## Signing and replay boundaries

Optional `signing: { key, linkId, timestamp }` requires a 32-byte key, byte link ID and callback returning
48-bit 10-microsecond ticks since 2015-01-01 UTC. The key is copied and never included in snapshots.
When configured, both directions use signed MAVLink 2 and unsigned input is refused. Without a
verifier, signed input remains refused, preserving the original behavior.

The verifier checks CRC, SHA-256's six-byte keyed signature and constant-time digest comparison.
Per source-system/component/link timestamps must strictly increase. A packet more than 60 s behind the
local clock is refused, and so is one more than a day ahead, which would move the recorded floors for good.
Outgoing timestamps follow the latest one received, as the specification requires. A vehicle refuses a new
sender more than 60 s behind its own time, and ArduPilot adds a minute at every start.
Until discovery, a signed simulator session sends `TIMESYNC` requests, because a restarted PX4 only
catches up when it hears a signed packet. A receive-only link sends nothing, so it cannot read a signed PX4
until another station with that key has done this.
At most 16 inbound streams are retained. Clock reversal fails closed. Wire sequence wrap does not
reset the signing watermark. Independent pymavlink vectors verify both signing and verification.

Without a store, watermarks stay in memory and restart from nothing. Use a signing store when a key
outlives one process:

```sh
./buddy drivers:signing create /private/path/link-key
./buddy drivers:signing status /private/path/link-key
./buddy drivers:signing rotate /private/path/link-key
./buddy drivers:signing export /private/path/link-key --output /private/path/key.hex
./buddy drivers:signing retire /private/path/link-key
```

```ts
const store = openSigningStore('/private/path/link-key')
const link = store.link(3)
const driver = await createPx4Driver({ transport: 'tcp', kind: 'sitl', port: 5760, signing: link })
// Close in the opposite order.
driver.close(); link.close(); store.close()
```

- One process holds the store, because two writers with one key and link would repeat timestamps.
- The store directory is 0700 and its database 0600. The key is not encrypted, so protect the account and disk.
- Timestamps are reserved on disk before use, 10 s ahead for sending and 2 s for receiving. After a crash,
  the link refuses to send or accept anything until the clock passes the reserved time. A clean close returns it.
- Senders choose their own link ID, so every local link shares one replay history.
- Opening refuses a wall clock behind the last recorded use. A step backwards, or more than 60 s forwards
  during a session, ends it.
- Rotation creates a new key with fresh timestamps and permanently refuses the old one. Retirement erases it.
- A failed write to the store closes the signed session.

These commands never contact a vehicle. In a simulator session, `protocol.provisionSigning(link)` gives a
disarmed vehicle its key. Neither firmware acknowledges that message, so it resolves only when the session
can no longer read the vehicle. Open a new session with the key to confirm it. To replace a key, call it
from a session that still has the old one. A physical session never sends a key: set it over a wired,
trusted path with your ground station. ArduPilot always trusts its first port, meant for USB, without a
signature, so a radio must not use that port.

The tests kill a real process with SIGKILL and replay its packets after reopening. Both pinned firmwares
ran [signed sessions, replays and key changes](#restarted-firmware-and-signing). None of this covers power loss, a
trusted clock source or a deployed autopilot. Unsigned loopback mode is not
source authentication or cryptographic replay protection. Wire sequence numbers alone cannot
supply those guarantees, and a sequence wrap must not discard fresh responses. Never route the conformance peer or its public key to hardware.

## Remaining issue #7 gates

| Sub-capability | Status |
| --- | --- |
| Full ArduPilot and PX4 firmware SITL round trips | ArduCopter disarmed TCP, one Guided lane and 12 Guided pairs above. PX4 disarmed UDP transfer and preparation above. [Two uploaded PX4 missions](mapping.md#replay-the-uploaded-px4-survey) completed in SIH. [One uploaded plan](#both-firmwares-fly-an-uploaded-plan) flew on both with a pause and an accepted resume. |
| Physical write capability and HIL | Disabled; requires independent authority, link, hardware and vehicle evidence |
| `COMMAND_INT` location commands | Setting home and a disarmed reposition request ran on [both simulated firmwares](#driver-services-on-real-firmware). Pointing a servo gimbal at a location ran on simulated ArduCopter, and has scripted peers only for PX4. |
| Remote command cancellation | Not offered. `COMMAND_CANCEL` is unfinished in MAVLink and absent from both pinned firmwares. |
| Command-specific state checks | [Arming, modes and takeoff](#commands-that-check-the-vehicle-state) check the vehicle first and are confirmed by its own reports. Home and message interval are read back. Other commands end at their ACK. |
| TCP stream framing, bounded output and explicit fresh-session reconnection | Scripted peers cover reconnection and backpressure. ArduCopter TCP also covers live firmware traffic and heartbeat expiry. |
| Automatic reconnection | Scripted TCP and UDP peers cover loss, backoff, identity change and signed replay. Both pinned firmwares were killed and restarted under it, unsigned and signed. |
| Serial transport | Receive-only on the Pi. A writable serial adapter is not offered. |
| Signing key lifecycle and persistent replay state | Implemented with process-kill tests. Both pinned firmwares took, enforced and replaced keys in simulation. Physical provisioning, trusted time and power-loss evidence remain under #7/#9. |
| Plan IDs and external edits | Detected on PX4 before and during resume. Reading the plan back found a second client's edit on both simulated firmwares. |
| Fence and rally plans | Transfer, readback and clearing on both simulated firmwares. Both flew [closed and stay-inside areas and a rally point](#a-fence-and-a-rally-point-in-flight), [a height limit](#a-height-limit-in-flight) and [two overlapping areas](#two-areas-to-stay-inside). The driver refuses a fence region that PX4 would ignore. Neither vehicle uses fence return points. |
| Mission commands | [All listed items](#missions) read back exactly on the simulated firmwares that have them, and a jump was flown on both. [Turns](#turns-around-a-place) were flown on ArduCopter, whose 4.7 release ignores their direction, so the driver refuses the wrong one. Camera, pointing and terrain items were stored, not flown. |
| Exclusive mission ownership | Not offered. Neither MAVLink nor either firmware can lock a plan, so edits are detected instead. |
| Partial mission transfers | Not offered. PX4 has no partial upload, and a partly replaced plan is unsafe if it is interrupted. |
| Parameter list | Full tables from both simulated firmwares. Indexed repair has scripted peers only. |
| Parameter persistence | A changed value survived killing and restarting both simulated firmwares. Real storage is untested. |
| Parameter descriptions | [Limits, units and flags](#limits-and-units-from-the-vehicle) read from the vehicle, on simulated PX4. ArduPilot stores none. |
| Extended parameters (`PARAM_EXT`) | Deferred under #7. Cameras and other components use them. Neither pinned firmware offers its own settings that way, so this needs a real or simulated camera. |
| Log listing and download | Whole logs from both simulated firmwares. Lost packets have scripted peers only. Erasing is not offered. |
| Reading files (MAVLink FTP) | Listing and checksummed copies on both simulated firmwares. Lost packets have scripted peers only. Writing is not offered. |
| Clock offset | `TIMESYNC` round trips with a stated uncertainty on both simulated firmwares |
| Vehicle messages (`STATUSTEXT`) | Received on every transport, including receive-only. [Pieces are joined](#what-the-vehicle-says). |
| PX4 events | Received on every transport, with [gaps counted](#px4-events). A whole simulated PX4 flight lost none. Asking again for a lost event has scripted peers only. [Sentences](#px4-events) come from the vehicle's own file. In that flight they matched the plain text PX4 sent for arming and disarming. |
| RTCM corrections | [Relayed whole](#correction-data-for-the-gnss-receiver) to simulated vehicles. No real receiver or base station was involved. |
| Vehicle date | [Read, set and read back](#logs-and-clock-offset) on simulated vehicles. A real board's clock is untested. |
| Gimbal | Aiming and reading back on simulated ArduCopter, whose servo mount reports the angles it asked for and measures nothing. On PX4, [control is claimed first](#discovery-commands-and-timing) and the servo output is read back. Real gimbals are deferred under #7/#8/#26. |
| Other payload protocols | Deferred under #7/#8/#26 |
| DDS/ROS 2, CAN/DroneCAN/Cyphal routing/gateways | Deferred under #7/#8 |

Sources: [MAVLink command protocol](https://mavlink.io/en/services/command.html),
[mission protocol](https://mavlink.io/en/services/mission.html),
[parameter protocol and implementation differences](https://mavlink.io/en/services/parameter.html),
[common message definitions](https://mavlink.io/en/messages/common.html) and
[signing specification](https://mavlink.io/en/guide/message_signing.html).
Stream layout follows [MAVLink packet serialization](https://mavlink.io/en/guide/serialization.html);
write acceptance and drain semantics follow the [Node socket contract](https://nodejs.org/api/net.html#socketwritebuffer-encoding-callback), exercised on the pinned Bun runtime.
Protocol logic is original TypeScript. The optional development fixture generator uses pymavlink
2.4.50 to retain independent wire vectors; no vendor Python package is a runtime dependency.
