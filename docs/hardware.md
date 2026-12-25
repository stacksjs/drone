# Hardware shopping list

Designed for the owner's **Raspberry Pi 5, 8 GB**, with no accessories yet, outdoor follow development,
and a **US$900-1,400 budget**. Research date: October 17, 2026, America/Los_Angeles.
Country is not confirmed; radio variants and regulatory purchases must match the country of use.
Do not buy a second Pi. These are off-the-shelf hardware parts assembled at home with your own application software.

## Contents

- [Start with the owned-runtime bench](#start-with-the-owned-runtime-bench)
- [Recommended base: Holybro X500 v2 development kit](#recommended-base-holybro-x500-v2-development-kit)
- [Price one development aircraft](#price-one-development-aircraft)
- [Camera choice](#camera-choice)
- [Power is the critical Pi 5 detail](#power-is-the-critical-pi-5-detail)
- [Regional items](#regional-items)
- [Buying order](#buying-order)
- [Farm trial equipment prices](#farm-trial-equipment-prices)
- [Confirm both Pixhawk 6C motion sensors](#confirm-both-pixhawk-6c-motion-sensors)
- [Check the external M10 compass](#check-the-external-m10-compass)
- [Check the propeller revision](#check-the-propeller-revision)
- [Review the PM02 V3 battery readings](#review-the-pm02-v3-battery-readings)
- [Verify the X500 power path](#verify-the-x500-power-path)
- [Assemble one X500 from available parts](#assemble-one-x500-from-available-parts)
- [Price and battery cross-check](#price-and-battery-cross-check)

## Start with the owned-runtime bench

For your own runtime, start with the Pi accessories and AI Camera below, then this separate
Pico 2 bench kit. The firmware currently produces neutral diagnostic outputs. The
[runtime guide](runtime.md) defines its wiring and measurements; add the
[sensor profile](sensors.md) as a later bench stage. No airframe or external autopilot firmware
is needed to begin that work.

Bench prices checked October 20, 2026. These are additional to the airframe table, before tax,
shipping and tools you do not already own. Listed prices come from the linked suppliers;
allowances are estimates. Confirm stock before ordering.

| Qty | Bench part | USD | Purpose |
| --- | --- | --- | --- |
| 1 | [Raspberry Pi Pico 2](https://www.raspberrypi.com/products/raspberry-pi-pico-2/), non-wireless model | $5 listed | Matches the implemented `pico2` firmware target |
| 1 | [Adafruit CP2102N Friend, product 5335](https://www.adafruit.com/product/5335) | $5.95 listed | USB-UART with 3.3 V signals; its 5 V power pin is a separate rail |
| 1 | [SparkFun TOL-18627 logic analyser](https://www.sparkfun.com/usb-logic-analyzer-24mhz-8-channel.html) | $26.95 listed | 8 channels, up to 24 MHz, PulseView support; initial UART and tick/reset pulse inspection |
| 1 set | USB data cables for both boards, headers, jumper leads and 10 kOhm pulldown | $15-25 allowance | Assembly and the neutral test-pin pulldown specified in the runtime guide |

Allow roughly **$55-70** for this basic bench kit. The analyser's supplier warns that the pin
beside input 6 may not be ground; use its documented ground connection. This entry-level analyser
is not evidence of adequate 8 MHz SPI waveform characterization. An oscilloscope, debug probe,
soldering equipment and sensor boards are additional costs if needed. Borrow instruments when
possible to preserve the aircraft budget.

For the later sensor stage, the implemented profile requires an **ICM-42688-P SPI breakout**,
**BMP280 at I2C address 0x76**, and **u-blox M10-class UART NAV-PVT**. Match the exact part,
exposed signals and voltage to the [sensor bench guide](sensors.md). The
[Adafruit BMP280, product 2651](https://www.adafruit.com/product/2651) lists at $9.95.
Use its [pinout guide](https://learn.adafruit.com/adafruit-bmp280-barometric-pressure-plus-temperature-sensor-breakout/pinouts)
for breakout connections. [Bosch's datasheet, section 5.2](https://www.bosch-sensortec.com/media/boschsensortec/downloads/datasheets/bst-bmp280-ds001.pdf#page=28)
specifies SDO tied to ground for address 0x76. BME280 and BMP390 are different chips and are
not accepted by this profile. The
[SparkFun MAX-M10S, GPS-18037](https://www.sparkfun.com/sparkfun-gnss-receiver-breakout-max-m10s-qwiic.html)
lists at $45.95, requires a separate compatible SMA antenna and uses 3.3 V power/signals. Its
[UART defaults](https://docs.sparkfun.com/SparkFun_u-blox_MAX-M10S/hardware_overview/) are 38400 baud;
configure it externally for this profile's 115200 baud and NAV-PVT at 1-5 Hz before use. Its page
shows mixed stock/backorder labels, so availability is unconfirmed. No specific IMU breakout or
complete sensor assembly has been physically qualified here. Keep sensor procurement separate
from the basic bench subtotal and the existing aircraft estimate.

### Pico 2 bench IMU shortlist

The [TDK QCIoT-ICM42688P manual](https://invensense.tdk.com/wp-content/uploads/2024/10/AN-000493-QCIoT-ICM42688P-Evaluation-Board-Manual-v1.0.pdf#page=6)
identifies the required chip and exposes CS, MOSI, MISO and SCK on Pmod
Type 2A. Check the Type 2A jumper positions and connector orientation,
then confirm the board supply and 3.3 V logic against the schematic before
connecting it. Require a measured [SPI bench run](sensors.md) including
identity, timing and sensor failure handling before accepting this board.

On 21 December 2026 the indexed [Mouser US listing](https://www.mouser.com/en/ProductDetail/TDK-InvenSense/QCIOT-ICM42688P?qs=%2BXxaIXUDbq0VEyK5Yf%2FVJg%3D%3D)
showed $47.53 for one. Confirm price and stock at checkout. The smaller
[I42688-A](https://lectronz.com/products/i42688-a-icm-42688-p-6-axis-imu-breakout-10-5-mm)
listed at $9.53 but was out of stock. Budget for one shared test board
only. Neither option establishes which IMUs ship inside the Pixhawk 6C.

## Recommended base: Holybro X500 v2 development kit

Shortlist the **Pixhawk 6C + M10 GPS** bundle. Hold the aircraft purchase until
the supplier [confirms both motion sensors](#confirm-both-pixhawk-6c-motion-sensors),
[identifies the propeller limits](#check-the-propeller-revision) and
[resolves the power question](#verify-the-x500-power-path).
Use the [supplier request](x500-supplier-request.md) for the boxed kit
or a separate parts quote.
If the direct kit is sold out, [compare the available X500 parts](#assemble-one-x500-from-available-parts)
before paying a dealer premium.
The [manufacturer listing](https://holybro.com/products/px4-development-kit-x500-v2) showed **$609**
for that variant when researched. It includes frame, landing gear, four 2216 KV920 motors, four
20 A ESCs, power distribution, power module, GPS and telemetry radios. Avoid buying those parts twice.
This project implements separate ArduPilot and PX4 drivers. Their command paths currently target
local quadcopter SITL; physical telemetry is receive-only and physical flight commands remain disabled.
Choose flight-controller firmware independently of the owned mission and camera logic. No firmware
flash or physical-flight qualification follows from this shopping list.

The separate [owned board runtime](runtime.md) uses a Pico 2 for bench development. Pixhawk 6C flight
firmware, physical control and measured aircraft validation remain separate roadmap work. Keep the
Pi 5 for Stacks mission and camera logic.

The X500 is the recommended first **development** aircraft for this repository. The Drone
application targets Raspberry Pi OS Lite on the companion, while the Pixhawk runs its own supported
flight-controller firmware and has the independent RC link. Use the [Pi bring-up guide](raspberry-pi.md)
for software installation and receive-only telemetry. The [PX4 airframe guide](https://docs.px4.io/v1.17/en/frames_multicopter/holybro_x500v2_pixhawk6c)
documents the development kit and companion mounting space. Assembly, loaded endurance, on-device
camera evidence and field operation still require qualification.

### Check the Pi 5 mounting pattern before buying

The X500 v2 platform has two nominal matches for the
[Pi 5 drawing](https://datasheets.raspberrypi.com/rpi5/raspberry-pi-5-mechanical-drawing.pdf).
The S500 model has a near match above the landing gear tubes. Ask the seller
to verify the actual plate revision and price a secure mount before treating
the S500 as cheaper. Both CAD files describe reference geometry. Neither
proves that the shipped kit fits a cooled Pi 5 with the camera connected.

Download [S500-C1_ASM.step](https://docs.holybro.com/drone-development-kit/s500-frame-kit)
and the [X500 v2 frame CAD file](https://holybro.com/products/x500-v2-kits).
Run the offline comparison with the two local paths in this order.

```sh
bun scripts/check-pi-mounts.ts S500-C1_ASM.step x500v2-frame.step
```

The script checks both file digests before using revision-specific STEP
identifiers. If either model changes, review the assembly and transforms
again. It searches each shell independently at arbitrary rotation for
a 58 by 49 mm rectangle of cylinder centres, using a 0.01 mm numerical
threshold. This includes curved edges and slot ends. The threshold is for
matching nominal geometry only. It says nothing about manufacturing tolerance.

| Model and local shell | Cylindrical faces | Matching sets | What to verify |
| --- | ---: | ---: | --- |
| S500 bottom 178 | 138 | 0 | Inspect the four 5 mm openings and tube clearance |
| S500 top 20823 | 97 | 0 | Confirm flight controller and GPS positions |
| S500 battery board 92925 | 24 | 0 | Preserve battery restraint and removal space |
| X500 platform 69799 | 53 | 2 | Check spacer placement and cable clearance in both orientations |

**S500.** The four bottom openings at local X ±24 and Z ±29.5 mm have
48 by 59 mm spacing. With the Pi hole pattern centred, each screw axis
is offset by about 0.71 mm. A 2.5 mm shank could pass through the nominal
5 mm opening. That calculation cannot establish fastener retention.
In the assembly, placements 55 and 59 put two 10 mm diameter tubes at
Y = -15 and Z = ±29.5 mm. They run along X under the openings. The plate
underside is at Y = -2 mm, leaving 8 mm to each tube crown and 49 mm
between the tubes. The board is 56 mm wide. An unobstructed location
between the tubes at their centre height cannot be assumed. Other mounts
and heights need their own clearance check.

**X500.** Faces 67934 through 67941 give 2.6 mm diameter openings at
local X ±24.5 mm. Use Z pairs (-40, 18) and (-18, 40) mm for inspection.
A nominal 2.5 mm shank has only 0.05 mm radial clearance. Check all four
locations together without forcing the board. Inspect the supplied spacers,
electrical insulation, underside components, cooler, plug access, camera
ribbon, vibration and balance. Record the actual fitted mass and loaded
endurance separately under [#112](https://github.com/stacksjs/drone/issues/112).

### Select for the complete payload and software target

Use the X500 as the lower-cost development candidate for the Pi and a small fixed sensor. Holybro
lists 1.5 kg without the battery at 70% throttle, and about 18 minutes of hover with a 5,000 mAh
battery and no additional payload. Its payload and endurance figures describe different conditions.
The [Holybro technical guide](https://docs.holybro.com/drone-development-kit/px4-development-kit-x500v2)
also quotes about 1 kg with a 4S 5,000 mAh pack at 70% throttle. Neither figure
establishes usable mission time with an installed Pi, camera or liquid load.
Use measurements of the mounted build to establish what load it can carry for the required mission.

Compare the [Holybro X650 Pixhawk 6C/M10 kit](https://holybro.com/products/x650-development-kit)
for a larger sensor package or cargo study. The November 28, 2026 listing showed $1,139 before
battery and shipping. Holybro lists 3.1 kg additional payload with a 1.2 kg, 10,000 mAh 6S battery at
its stated 70%-throttle takeoff weight limit. The same battery's 30-minute hover figure is for no
additional payload. Verify Pi 5 mounting clearance, final mass, centre of gravity and time with
battery reserve in the proposed configuration. The X650 battery specification differs from the X500.

Record the payload's purpose, mass and dimensions before buying. Include the Pi, sensor or cargo,
mount, power supply, wiring and any mechanism as installed. Set the required duration, reserve and
operating conditions before selecting a candidate. A delivery or release also requires separate
mechanical and flight qualification under [cargo issue #25](https://github.com/stacksjs/drone/issues/25).

The Pi 5 boots its own [Linux OS image](https://www.raspberrypi.com/documentation/computers/getting-started.html)
and runs the Stacks app. The Pixhawk 6C supports [PX4 built from source](https://docs.px4.io/main/en/flight_controller/pixhawk6c)
and [ArduPilot firmware](https://ardupilot.org/copter/docs/common-holybro-pixhawk6C.html). Drone's
physical integration remains receive-only. Its [owned controller runtime](adr/0002-bench-runtime.md)
currently targets a separate neutral-output Pico 2 bench board. The DJI options below use stock
flight firmware. Supported models expose [vendor SDK interfaces](https://developer.dji.com/mobile-sdk/)
for companion applications.

### How much does the camera assembly weigh?

For the proposed 4 GB repeat build, these published weights give a first
size estimate. Two are gross shipping weights. Weigh the assembled module
before using any value in an aircraft calculation.

| Part | Published mass | Basis |
| --- | ---: | --- |
| [Pi 5, 4 GB](https://www.gotronic.fr/art-carte-raspberry-pi-5-4-gb-38176.htm) | 46 g | Board |
| [Active Cooler SC1148](https://www.tme.com/us/en-us/details/sc1148/raspberry-pi-acessories/raspberry-pi/raspberry-pi-active-cooler/) | 29.01 g | Gross |
| [AI Camera SC1174](https://www.tme.com/sg/en/details/sc1174/raspberry-pi-acessories/raspberry-pi/raspberry-pi-ai-camera/) | 17.6 g | Gross |
| [Pololu 2851](https://www.pololu.com/product/2851/specs) | 3 g | Regulator |

The mixed subtotal is roughly **96 g**. This makes the X500 worth
evaluating for fixed RGB scouting. It gives no usable cargo allowance.
Weigh the actual board variant, storage, cooler, camera, ribbon, regulator,
wiring, connectors, protection, enclosure and mounts together. Record
the aircraft mass with its flight battery before and after installation
to cross-check the increase. Check balance and [power limits](#verify-the-x500-power-path)
before evaluating endurance. Keep water and pest treatment simulated.

### Cross-check the installed mass

Use three static weighings on the same unpowered setup. Keep the battery
disconnected and propellers removed throughout. These are bench masses.
They do not establish takeoff mass. This comparison assumes an additive
installation. If components are removed, put them back for both aircraft
weighings or leave them out of both. Never infer their mass from a catalogue.

1. Weigh the aircraft with its disconnected pack and all unchanged equipment
   for `before`. Keep that exact pack and configuration throughout.
2. Weigh the complete removable assembly for `module`, including all added
   fasteners, brackets, power hardware and cables.
3. Weigh the same aircraft with that assembly fitted for `installed`.
   Check that nothing is resting off the scale or hanging from an external support.

Start with the [synthetic worksheet](../tests/fixtures/installed-mass.csv).
For a real worksheet use `installed-mass-v1,bench` on line one. Keep the
column header. Enter positive integer milligrams for both the reading and
its absolute error bound. Multiply grams by 1,000. Use documented bounds
for the actual scale, load and conditions, including rounding. Display
resolution alone cannot establish this bound. If unknown, leave the review
open. Record the build, scale and battery identities privately alongside
the worksheet. Never combine builds. Use one or more readings for each
configuration, at most 96 rows total, with both numbers below 1,000,000,000
and the bound smaller than its reading.

```sh
./buddy payloads:inspect-mass tests/fixtures/installed-mass.csv
```

Each reading defines a closed interval from reading minus bound to reading
plus bound. Repeats for the same configuration must overlap jointly.
The smallest possible increase subtracts the largest before mass from
the smallest installed mass. The largest increase uses the opposite ends.
`common` is the overlap with the module interval. `residual` subtracts
the module interval from the increase. The example has an increase of
159 to 162 g and a separate module of 150.5 to 151.5 g. At least 7.5 g
and at most 11.5 g remain unexplained. Check for missing hardware, a
different pack, tare changes or an incorrect error bound before proceeding.

Exit 2 flags conflicting repeats, an increase that could be zero or
negative, or a mismatch in either direction. Exit 1 means missing or
invalid input. Exit 0 indicates arithmetic consistency only. The source
label is self-declared. No result verifies the scale, balance, aircraft
limits, loaded endurance or flight readiness.

### What fits on the Pixhawk 6C

The [PX4 v1.18.0 release](https://github.com/PX4/PX4-Autopilot/releases/tag/v1.18.0)
includes `px4_fmu-v6c_default.px4`. The downloaded package matched the
published SHA-256 `540af208d5ef19f0cd3531a79ec4ee2bf6eb1b2dd570a46ae3fd1fdf7069f0fa`.
The [6C target](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6c/firmware.prototype)
and package both identify board 56. The decompressed image contains
the [4019_x500_v2 profile name](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/ROMFS/px4fmu_common/init.d/airframes/4019_x500_v2).
It occupies 1,920,208 of 1,966,080 bytes, leaving 45,872 bytes under the
image limit. This measures firmware size only. Keep Linux, Bun, imagery
and the Stacks app on the companion.

The package's decompressed `parameter_xml` lists `SYS_USB_AUTO=2` and
`USB_MAV_MODE=2`. This revision's [USB startup policy](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/drivers/cdcacm_autostart/cdcacm_autostart.cpp#L697-L702)
starts MAVLink without waiting for a host message in that configuration.
Auto-detect (1) waits for host bytes. Our receiver sends none. The
[onboard stream targets](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/mavlink/mavlink_main.cpp#L1743-L1800)
include LOCAL_POSITION_NED at 30 Hz and SYS_STATUS at 5 Hz, with a
[1 Hz heartbeat](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/mavlink/mavlink_main.cpp#L2578).
These are software defaults. Check the installed version and measure actual
arrivals, including any gaps or missing estimates.

The package metadata starts with system/component 1/1, `SYS_AUTOSTART=0`
and generic `MAV_TYPE=0`. The X500 v2 profile loads
[multicopter defaults](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/ROMFS/px4fmu_common/init.d/rc.mc_defaults#L10-L11)
with quadrotor type 2. A bare controller can therefore be audible yet
fail identification. Check the [serial input counters](raspberry-pi.md#when-the-heartbeat-count-is-zero)
before drawing conclusions about a cable or board.

The [disarmed transfer test](driver-protocols.md#disarmed-px4-survey-transfer)
used a Linux simulator built from the same source revision. Its generic
quadrotor model differs from the X500. No board was flashed. A real
installation still needs a board identity check, boot, Pi serial timing,
power measurements and independent RC checks under [#112](https://github.com/stacksjs/drone/issues/112).

### Compare the 6C and 6X packages

Save `px4_fmu-v6c_default.px4` and `px4_fmu-v6x_default.px4` from the
[v1.18.0 release](https://github.com/PX4/PX4-Autopilot/releases/tag/v1.18.0)
together and run `bun scripts/qualify-farm-px4.ts /path/to/packages`.
The [offline check](../scripts/qualify-farm-px4.ts) verifies pinned SHA-256 hashes before
unpacking, board IDs, image limits, airframe markers and parameter defaults. Both contain
4015 (Holybro S500) and 4019 (Holybro X500 V2). Confirm the exact frame revision before use.

The verifier also formats the package defaults as in-memory parameter
exports for the [Pi bench review](raspberry-pi.md#review-a-saved-px4-pilot-source).
The 6C has 1,953 rows and the 6X has 1,818. Both match the USB startup
and onboard mode reference. Both still require review of the airframe,
manual source and generic vehicle type. These defaults precede airframe
selection. Only a fresh controller export can describe the saved settings.

The verifier follows the USB string descriptor branches in both pinned
application images. The 6C reports `3185:0038` and the 6X `3185:0035`.
Both select the same literal serial string `0`. The NuttX
[descriptor code](https://github.com/PX4/NuttX/blob/3cc0c49601597d4a0c4df43b134b0dbc633dd04c/drivers/usbdev/cdcacm_desc.c#L150-L156)
can use a board callback or the [fixed value](https://github.com/PX4/NuttX/blob/3cc0c49601597d4a0c4df43b134b0dbc633dd04c/include/nuttx/usb/cdcacm.h#L223-L224).
These package results cover neither bootloaders nor the firmware delivered
on a particular board. [Verify the physical association](raspberry-pi.md#check-the-controller-before-opening-the-port)
before attributing telemetry to an aircraft.

The [6X target](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6x/firmware.prototype)
is board 53. Its image uses 1,948,136 bytes, leaving 17,944 bytes. Recheck any custom build.

The [X500 6X kit](https://holybro.com/products/px4-development-kit-x500-v2?variant=43018371629245)
shipping note specifies a digital PM02D-HV and INA228 setup. Its parts list says PM02D.
Confirm the delivered module. The [6X startup script](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6x/init/rc.board_sensors)
also has automatic detection. Verify voltage and current against independent measurements
with propellers removed. The 6C uses an analog PM02 V3.

### Receiver compatibility

The RP1 normally outputs CRSF. In PX4 v1.18.0 the [6X build](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6x/default.px4board)
includes the dedicated [CRSF driver](https://docs.px4.io/v1.18/en/telemetry/crsf_telemetry).
Both RC_CRSF_PRT_CFG and RC_CRSF_TEL_EN default to zero. The
[6C build](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6c/default.px4board)
lacks that module and both parameter definitions. A name in a startup script alone
cannot establish driver support.

For stock 6C, price a confirmed SBUS receiver for the [RC input](https://docs.holybro.com/autopilot/pixhawk-6c/pixhawk-6c-ports).
[ExpressLRS serial options](https://www.expresslrs.org/software/serial-protocols/)
vary by hardware and firmware. Verify exact RP1 output mode, polarity, supply and connector
before counting it as compatible. Do not assume SBUS provides return telemetry.
For either board, check channel mapping, RC loss behavior and pilot authority with
propellers removed and the Pi disconnected, then repeat with it connected.

The [RadioMaster ER6](https://radiomasterrc.com/products/er6-2-4ghz-elrs-pwm-receiver)
is a candidate for the Pocket ELRS and the [6C SBUS input](https://docs.px4.io/v1.18/en/assembly/quick_start_pixhawk6c).
RadioMaster lists SBUS output and an included SBUS lead for HP0157.RX-ER6.
The December 17 price of $24.99 adds $6 to the RP1 allowance below.
Verify the shipped firmware, power, polarity and connector before connection.
Record whether [receiver loss](https://www.expresslrs.org/3.0/quick-start/transmitters/lua-howto/)
stops output or sends the last channel values with a failsafe flag.
The [Pi commissioning check](raspberry-pi.md#review-a-saved-px4-pilot-source) reviews
manual source selection separately. Both pinned releases default to keeping the first valid source.

### Radio and battery selection

Choose a legal telemetry frequency locally. The manufacturer offers 433 and 915 MHz; its regional
labels are a starting point, not permission to use that band in every country. RC control is a separate link.
The kit supports 4S batteries. Manufacturer guidance is **4S 3,000-5,000 mAh, 20C or higher, XT60**.
Do not substitute a 6S pack with these stock ESCs.

## Price one development aircraft

Observed prices are marked **listed**. Everything else is a planning allowance, not a current quote.
The links identify the product or specification to shop for.

| Qty | Part | USD allowance | Compatibility and purpose |
| --- | --- | --- | --- |
| 1 | [X500 v2 development kit, Pixhawk 6C/M10](https://holybro.com/products/px4-development-kit-x500-v2) | $609 listed | Full airframe and autopilot bundle above |
| 1 | [Raspberry Pi AI Camera](https://www.pishop.us/product/raspberry-pi-ai-camera/) | $74.95 listed | IMX500 on-camera inference; recommended for later visual tracking experiments |
| 1 | [Official camera cable, Standard-Mini, 200 mm](https://www.raspberrypi.com/products/camera-cable/) if not included | $0 included, $3-6 spare | 15-pin camera to 22-pin Pi 5 connector; check the camera box first |
| 1 | [Pi 5 Active Cooler](https://www.raspberrypi.com/products/active-cooler/) | $5-8 | Cooling during sustained inference |
| 1 | 64 GB A2 microSD from a reputable seller | $12-20 | Raspberry Pi OS Lite 64-bit and development logs |
| 1 | [Official Pi 27 W USB-C supply](https://www.raspberrypi.com/products/27w-power-supply/) | $12-15 | Bench supply, not an airborne AC supply |
| 1 | [RadioMaster Pocket, ELRS 2.4 GHz, Mode 2](https://radiomasterrc.com/products/pocket-radio-controller-m2) | $71.50 listed | Choose local FCC/LBT variant; avoid the incompatible CC2500 version |
| 2 | Quality flat-top unprotected 18650 cells for the Pocket | $10-16 total | Match RadioMaster's cell specification; cells are often not included |
| 1 | [RadioMaster RP1 V2 ELRS receiver](https://www.radiomasterrc.com/products/rp1-expresslrs-2-4ghz-nano-receiver) | $18.99 listed | Conditional allowance. [Check protocol compatibility](#receiver-compatibility) before ordering |
| 1-2 | 4S 4,000-5,000 mAh conventional LiPo, >=20C, XT60, JST-XH balance lead | $45-60 each | Start with one; check dimensions, weight and tray fit. Shop reputable Gens Ace/Tattu or equivalent packs by this specification |
| 1 | [ISDT 608AC AC/DC balance charger](https://www.isdt.co/hobby/ac-dc-charger?lang=en) | $65-90 | AC supply included, 4S supported; confirm XT60 charging lead, JST-XH balance connection and local mains cord |
| 1 | [Pololu D24V50F5 5 V/5 A regulator](https://www.pololu.com/product/2851) | $32.95 listed | Dedicated Pi rail from 4S pack; validate temperature, cable drop and actual available current |
| 1 set | Fused Pi power harness, rated connector, switch, 18-20 AWG power wire, heatshrink, insulating mount | $20-35 | Includes proper termination; do not use breadboard jumper wires for Pi power |
| 1 | Short USB-A to Pixhawk USB data cable | $5-10 | Check the exact controller's USB socket; preserve separate power rails and avoid VBUS backfeeding |
| 1 set | Pi/camera mounting plate, M2.5 standoffs, locking hardware, strain relief and straps | $20-35 | Validate cooler clearance, centre of gravity, GPS clearance, and camera view outside the propeller arcs |
| 1 set | Extra matching 1045 CW/CCW props, multimeter, smoke stopper, LiPo storage bag | $35-60 | Kit has some spare props; a soldering iron/crimper adds cost if you do not already own one |

With one battery the airframe table totals roughly **$1,036.39-1,156.39** with the existing Pi and included camera cable, excluding tax/shipping,
regional compliance gear, the separate runtime bench and additional tools. Including the basic
$55-70 runtime bench allowance gives **$1,091.39-1,226.39**, before those exclusions and later
sensor purchases. A second battery adds $45-60. Reserve the rest of the budget for connectors,
tools and Remote ID if required; check the complete cart against your budget before ordering.
Do not order expensive gimbals, RTK receivers or depth cameras for the first build.

### Price the companion for each additional aircraft

PiShop US listed these board-only prices on December 21, 2026 UTC. Stock
is the retailer's page status at that check. Prices exclude tax and
delivery. The reference build uses the $710.96 X500 core, upper accessory
allowance with ER6 and a second $60 pack from the
[parts comparison](#assemble-one-x500-from-available-parts).

| Pi 5 board | USD | Stock | Repeat build | Saving per four boards vs 4 GB |
| --- | ---: | --- | ---: | ---: |
| [1 GB](https://www.pishop.us/product/raspberry-pi-5-1gb/) | $45.00 | In stock | $1,369.35 | $260 |
| [2 GB](https://www.pishop.us/product/raspberry-pi-5-2gb/) | $77.50 | Stock unconfirmed | $1,401.85 | $130 |
| [4 GB](https://www.pishop.us/product/raspberry-pi-5-4gb/) | $110.00 | In stock | $1,434.35 | $0 |

The 1 GB and 2 GB listings each specify a one-unit maximum. The four-board
savings illustrate the price difference only. Obtain a volume quote with
delivery and tax before budgeting for a fleet.

Each repeat estimate includes a separate charger, radio and tool allowance.
Assign shared equipment once in a fleet comparison. These are planning
totals and do not confirm the airframe, power path or receiver.

Use the existing Pi first. If buying a development board, budget for 4 GB.
Test 2 GB for the fleet when available. Hold the 1 GB option until the
[constrained mapping workload](farm-companion.md#how-much-memory-does-repeat-scouting-need)
and concurrent camera and serial checks pass on the actual board. The
revised Linux ARM64 application finished three runs at 512 MiB with
memory pressure in every run. At 640 MiB all three finished without
reaching the limit. Measure the memory left by the
OS, camera and other services, power, temperature and missed deadlines
before counting the board saving.

## Camera choice

**Start with the [AI Camera](https://www.raspberrypi.com/products/ai-camera/) for IMX500 experiments.** Its IMX500 runs compatible neural networks on the camera,
keeping more Pi CPU available for your custom logic. It has manual/mechanical focus and about
78-degree field of view. It is not an autofocus Camera Module 3. Models must be converted for its
accelerator; this repo now implements an acquisition/tracking pipeline, with on-device validation still pending.

**Future cost comparison only: [Camera Module 3 Wide](https://www.raspberrypi.com/products/camera-module-3/),
allow roughly $35-40.** It offers autofocus and a 120-degree diagonal field of view, useful for keeping
nearby subjects in frame, but inference runs elsewhere and the wider view gives fewer pixels on distant
subjects. Get the normal IR-filtered version for daylight, not NoIR. Skip it for this installer. The
[still worker](../resources/functions/drone/camera/imx500_worker.py)
selects an IMX500 and the [capture protocol](../resources/functions/drone/payloads/process.ts)
requires that model for hardware. The [Wide mapping example](open-farming.md)
uses simulated optics. A separate acquisition mode and calibration would
be needed before counting a saving.

Neither camera supplies depth, collision avoidance, stable gimbal footage, or reliable target identity.
Visual following requires an explicitly selected subject, tracking across frames, loss handling and an
appropriate position/range source. Keep a paired GPS target as the first outdoor-follow milestone.

## Power is the critical Pi 5 detail

The [Pi documentation](https://www.raspberrypi.com/documentation/computers/raspberry-pi.html)
specifies a quality 5 V supply; full peripheral power needs a suitable 5 A supply. USB-C PD negotiation
matters. A random buck converter plus a USB-C pigtail is not a verified 5 A PD supply.

The Pololu module is a candidate **regulated 5 V GPIO rail**, not a USB-C PD adapter. If using that
route, use correctly fused, protected, rated wiring to the Pi's documented 5 V/GND inputs and have
someone comfortable with power electronics inspect it. It bypasses USB-C negotiation and some input
protection. Do not simultaneously attach the bench supply. Test under full camera/CPU load for brownouts
and thermal derating. A nominal 5 A rating is not proof of 5 A at the board in flight.
For USB-C instead, buy an explicitly Pi 5-compatible vehicle supply with the right PD profile and rerun
those tests. Never feed raw 4S voltage into the Pi, or draw Pi power from a Pixhawk telemetry port.

### Compare the cost of a Pi 5 supply

Keep the official 27 W supply for the first bench session. The
[Pi 5 power delivery guide](https://pip-assets.raspberrypi.com/categories/685-app-notes-guides-whitepapers/documents/RP-009856-WP-1-USB%20Power%20delivery%20on%20Raspberry%20Pi%205.pdf)
explains why the specific 5 V at 5 A profile matters. A higher wattage
rating alone tells us little about that profile. The default USB peripheral
budget drops from 1.6 A to 600 mA without a detected 5 A supply.
In a version 3 bench receipt, compare `piHealth.bootPower.usbPd.advertised5VMa`
and `reportedMaxMa`. A 5 A offer at a higher voltage does not meet the
5 V reference. Check the cable and supply combination before paying for
additional units.
Run the [boot and workload checks](farm-companion.md#record-raspberry-pi-5-health-during-the-farm-bench)
with the bench reference and repeat for each candidate. Keep firmware
overrides out of the comparison.

US dollar listings checked December 18, 2026. These are component prices
before delivery and tax. Keep the existing fleet estimate until the complete
installed cost, mass and performance have been measured.

| Candidate for bench evaluation | Listed price | Difference from the budgeted regulator |
| --- | ---: | ---: |
| [Pololu D24V50F5](https://www.pololu.com/product/2851) | $32.95 | Baseline. Fixed output with 4% accuracy and a thermal limit dependent on installation. |
| [52Pi EP-0225](https://52pi.com/products/52pi-pd-power-extension-adapter-board-for-raspberry-pi-5) | $22.94 | $10.01 less. [52Pi](https://wiki-md.52pi.com/docs/EP-0225) lists a 9 to 24 V DC input and 5.15 V at 5 A PD output. |
| [Geekworm Pi5-5V5APD, terminal version 100169](https://geekworm.com/products/rpi5-5v5a-pd) | $16.50 | $16.45 less. [Geekworm](https://wiki.geekworm.com/Pi5-5V5APD) lists a 9 to 24 V input, fan and USB-C PD output. |

Before paying for either PD board, confirm the exact hardware revision,
connector retention, cable rating and loss, input protection, and space
for cooling. Geekworm documents different voltage adjustment behaviour
across revisions. Its published load table used a bench supply. Neither
board has demonstrated tolerance to the aircraft's electrical transients.
Include the cable, protection, mount and assembly time in any savings claim.

## Regional items

If flying in the US, budget for a **broadcast Remote ID module with a current FAA-accepted declaration**
unless the flight qualifies for an applicable exception. Check the [FAA database](https://uasdoc.faa.gov/)
for the exact model and serial format before buying. A $20 developer board is not automatically an
approved DIY retrofit: [Holybro explicitly warns](https://holybro.com/products/remote-id) that its
Standard Remote ID product requires the integrator's own approval process.

The [Holy Stone HSRID02 listing](https://store.holystone.com/products/hsrid02) showed $42.99 but also
reported sold-out status during research. Treat it as a candidate only after checking its exact current
FAA declaration, stock and serial requirements. Allow **$50-150** for an available accepted module.
Do not confuse the older HSRID01 declaration with approval for HSRID02.

US recreational flight also involves registration for this weight class, TRUST, visual line of sight,
authorized airspace and the applicable altitude rules. Follow-me does not remove pilot duties.
Commercial/non-recreational work can require Part 107. See the [FAA recreational guidance](https://www.faa.gov/uas/recreational_flyers)
and [Remote ID guidance](https://www.faa.gov/uas/getting_started/remote_id). Outside the US use the local aviation authority.

## Buying order

1. Pi bench accessories and camera, then the Pico 2 bench kit for the owned runtime. Run the simulator and camera examples; collect the separate runtime measurements before adding sensors.
2. RC transmitter and receiver when preparing the airframe.
3. Full kit, one 4S battery and charger, then assemble with props removed.
4. Dedicated Pi power and mounting after bench current and weight measurements.
5. Regional compliance gear before outdoor flights; a second battery once the build works.

Manufacturer hover-time figures do not predict endurance with your Pi, camera, regulator and battery.
Measure the complete aircraft mass and thrust margin, then obtain endurance from cautious validation.

## Farm trial equipment prices

US Black Friday listings checked November 28, 2026. Holybro kit and controller stock
rechecked December 13, 2026. The X500, S500, X650 and Pixhawk 6C feeds were checked again December 17. The purchase country and exact operating requirements
determine the regional kit and delivered cost.

| Equipment | Listed price | Role |
| --- | --- | --- |
| [Holybro X500 v2, Pixhawk 6C/M10](https://holybro.com/products/px4-development-kit-x500-v2) | $609 kit | First choice for Pi companion development. Holybro listed both Pixhawk 6C radio variants as sold out at both checks. |
| [Holybro X500 v2 ARF, SKU 30125](https://holybro.com/products/x500-v2-kits) | $329 airframe | Sold out at the December check. Includes motors, ESCs, propellers and power distribution. A complete build also needs a Pixhawk 6C, PM02 power module, M10 GPS and regional telemetry radios. Price the complete cart to compare with the development bundle. |
| [Holybro S500 v2, Pixhawk 6C/M10](https://holybro.com/products/s500-v2-development-kit) | $549 kit | Lower-cost complete kit with the same flight controller. The [915 MHz kit](https://holybro.com/products/s500-v2-development-kit?variant=43018359832765) showed conflicting availability. The [product feed](https://holybro.com/products/s500-v2-development-kit.js) showed both variants unavailable at the latest check. Qualify Pi mounting and loaded endurance on the S500 airframe before choosing it for this deployment. |
| [Holybro X650, Pixhawk 6C/M10](https://holybro.com/products/x650-development-kit?variant=43004805415101) | $1,139 kit | Larger payload development candidate. Both 6C variants were sold out at the December check. The simulated water trial requires no aircraft. |
| [DJI Mini 4K](https://www.bhphotovideo.com/c/product/1852395-REG/dji_cp_ma_00000787_02_mini_4k_drone_gl.html) | $299 | Low-cost RGB visual scouting with DJI flight software. Drone has no driver for this model. |
| [DJI Mini 3 with DJI RC](https://www.bestbuy.com/product/dji-mini-3-dji-rc-gl-gray/6524511/instore) | $465.99 Black Friday listing | RGB visual scouting with a screen-equipped remote. Drone has no driver for this model. |
| [DJI Mavic 3M](https://www.bhphotovideo.com/c/product/1818346-REG/dji_cp_en_00000444_01_mavic_3m_multispectral_drone.html) | $5,729 | Candidate for collecting RGB and red/NIR reference data with [DJI's camera system](https://ag.dji.com/mavic-3-m). The Drone application still needs a qualified import path for these real captures. |

The [X650 Pixhawk 6X/M10 kit](https://holybro.com/products/x650-development-kit)
was listed at $1,289 with only the 915 MHz option (30183) available in the
[manufacturer feed](https://holybro.com/products/x650-development-kit.js).
[PX4 documents a 6X build target](https://docs.px4.io/main/en/flight_controller/pixhawk6x).
At $680 more than the X500 6C kit before batteries, it needs a demonstrated
payload requirement to justify its cost. At the December 17 follow-up, both the
[X500 inventory](https://holybro.com/products/px4-development-kit-x500-v2.js)
and the [collection feed](https://holybro.com/collections/multicopter-kit/products/px4-development-kit-x500-v2.js)
showed all four variants unavailable, including 6X SKU 30200.
The December 20, 2026 recheck still showed all four X500 variants,
both $549 S500 variants and the $329 X500 ARF unavailable direct.
The [HobbyGOAT variant feed](https://hobbygoat.com/products/holybro-px4-development-kit-x500-v2.js)
showed both 6C variants available at $849. Confirm stock before paying.

[HobbyGOAT](https://hobbygoat.com/products/holybro-px4-development-kit-x500-v2)
listed the 6C/M10 with [433 MHz](https://hobbygoat.com/products/holybro-px4-development-kit-x500-v2?variant=42933220245557)
and [915 MHz](https://hobbygoat.com/products/holybro-px4-development-kit-x500-v2?variant=42933220278325)
radios available at $849. With one battery, an existing Pi and the $6 ER6
receiver adjustment, the same build costs $1,042.39 to $1,162.39 at
Holybro list or $1,282.39 to $1,402.39 at the dealer before shipping, tax
and bench costs. Waiting for direct stock saves $240 per kit if prices hold.
Verify the receiver and regional radio eligibility before buying.
Holybro describes
Pi 4 mounting holes. Check Pi 5 cooler clearance, camera ribbon routing and restraint.
No current Black Friday discount was
verified for these bundles. Confirm the exact SKU, radio and delivered price
before committing funds.

The X500 one-battery table totals $1,036.39 to $1,156.39 using the existing
Pi and excluding tax, shipping and the separate bench. Each additional
aircraft needs its own computer. Include that cost and the appropriate
sensors when [comparing seasonal farm costs](open-farming.md#compare-seasonal-farm-costs).
The RGB kit alone cannot provide radiometric canopy temperatures.

The boxed S500 saves $60 at list prices before extra mounting or qualification costs. Confirm the
operating country and measure one complete installation before ordering a fleet.

On December 19, 2026 the Holybro feeds still listed both 6C/M10 kits sold out in both bands.
The four S500 components below were available at **$589.97** combined. The dealer X500
6C/M10 listing remained $849 in either band. The [Pi mounting check](#check-the-pi-5-mounting-pattern-before-buying)
matters most when comparing the S500 parts with the $609 direct X500 price.
The S500 build totals $1,017.36 to $1,137.36 with the earlier RP1 allowances.
Use the [current ER6 comparison](#compare-the-s500-and-x500-with-the-same-electronics)
for a consistent first and repeat build estimate.
Its $19.03 advantage over waiting for the X500 6C can disappear with a custom mount,
cable or extra assembly work.

| Component | USD |
| --- | ---: |
| [S500 v2 ARF 30062 with propulsion and power distribution](https://holybro.com/products/s500-v2-kit?variant=42675892191421) | $259.00 |
| [Aluminum 6C with PM02, 11055+15010](https://holybro.com/products/pixhawk-6c?variant=42420293533885) | $227.99 |
| [M10 Standard 10-pin 12040](https://holybro.com/products/m10-gps?variant=42991226192061) | $43.99 |
| [One regional SiK set, 17012 or 17013](https://holybro.com/products/sik-telemetry-radio-v3) | $58.99 |

The controller set lists a PM02 V3 and cables. The M10 includes a fixed carbon
mount, and the 100 mW SiK option includes two radios with antennas and the
six-pin flight controller lead. Check fit and the delivered revisions before
buying duplicates. The [boxed S500](https://holybro.com/products/s500-v2-development-kit)
uses a lighter plastic controller. Record the actual assembled mass.
Include [destination charges](https://holybro.com/policies/shipping-policy)
in the [four-farm comparison](open-farming.md#can-four-farms-share-one-mapping-aircraft).

Holybro's S500 figure of 18 minutes
hovering with a 5,000 mAh pack excludes additional payload. Its separate 1,500 g figure
at 70% throttle excludes the battery. Neither establishes mission endurance with a Pi.
Keep the watering and pest treatment demos simulated. No liquid system is included.

Holybro listed the separate X500 6C parts at **$649.97 before tax and shipping**. That adds a
$217.99 Pixhawk 6C with PM02, a $43.99 M10 Standard GPS and a $58.99 SiK radio set to the
$329 ARF kit. Both the ARF kit and plastic controller with power module were sold out in December.
[ARF kit](https://holybro.com/products/x500-v2-kits?variant=42541212041405),
[Pixhawk and PM02](https://holybro.com/products/pixhawk-6c?variant=45417175580861),
[GPS](https://holybro.com/products/m10-gps?variant=42991226192061),
[regional radio options](https://holybro.com/products/sik-telemetry-radio-v3).

For a USB bench only, first try to borrow a Pixhawk 6C. The
[aluminum controller alone](https://holybro.com/products/pixhawk-6c?variant=42783569903805)
was listed available at $209 (11055), or [$227.99 with PM02](https://holybro.com/products/pixhawk-6c?variant=42420293533885).
Buying the $209 board and then the complete kit would spend $818 before
accessories and duplicate the controller. The aluminum case adds
[24.7 g](https://docs.holybro.com/autopilot/pixhawk-6c/technical-specification)
compared with plastic. The $135 frame kit lacks the ARF electronics.
Holybro's [X500 spare parts](https://holybro.com/products/spare-parts-x500-v2-kit)
showed the matching ESC (520081) and distribution board (18069A) unavailable
on that page. The [separate listings](#price-a-frame-build-against-the-arf)
change the sourcing options. Do not budget the bare frame as a complete aircraft.

For the first multispectral benchmark, compare a shared aircraft or a local operator quote with
purchase. As a price reference, [one Minnesota rental supplier](https://www.maverickdrone.com/products/dji-mavic-3-multispectral-rental)
lists $159 per day with a three-day minimum ($477), a refundable deposit and additional terms.
The Mavic 3M bands are optical. The irrigation trial's radiometric temperature has a separate
sensor and ground-reference requirement. See [grower trial acceptance](open-farming.md#first-grower-trials)
before pricing a fleet for all tasks.

## Confirm both Pixhawk 6C motion sensors

Ask for **ICM-42688-P plus BMI088** on the full-size 6C in the first X500.
[Holybro lists two sensor pairs](https://docs.holybro.com/autopilot/pixhawk-6c/technical-specification).
Its [firmware support page](https://docs.holybro.com/autopilot/pixhawk-6c/supported-firmware)
covers the board family. A model name, board ID 56 or a USB heartbeat alone
cannot establish which pair is fitted or whether both are healthy.

> Please confirm the hardware revision and both accelerometer/gyro part
> numbers on the unit you would ship, including any bundled controller.
> Can you guarantee that combination without substitution? Please supply
> the firmware target and release, a disarmed diagnostic showing both
> sensors detected and healthy, and return terms if the revision differs.
> Please omit serial numbers and location data.

Record the response in [#125](https://github.com/stacksjs/drone/issues/125).
Apply this to each new lot before buying fleet quantities. Keep the revised
Mini A and the separate Pico breakout checks independent.

### Firmware evidence for the full-size 6C

Checked December 21, 2026 UTC. These are build checks only.

| Firmware | ICM-42688-P and BMI088 | DSK320X and BMI423 |
| --- | --- | --- |
| [PX4 v1.18.0](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6c/init/rc.board_sensors#L7-L22) | Startup selects the Bosch part by hardware type and probes ICM42688P. | The [ST driver recognizes LSM6DSK320X](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/drivers/imu/st/lsm6dsv/LSM6DSV.cpp#L183-L188). No BMI423 startup selection found. |
| [ArduCopter 4.7.3 Pixhawk6C](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AP_HAL_ChibiOS/hwdef/Pixhawk6C/hwdef.dat#L230-L244) | The target selects BMI088 and Invensensev3. Its [driver accepts ICM42688-P](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AP_InertialSensor/AP_InertialSensor_Invensensev3.cpp#L1005-L1016). | No BMI423 probe in the target. The [ST identity check](https://github.com/ArduPilot/ardupilot/blob/d9c5097c3d8333435712ffed86bca8ce00c4bb46/libraries/AP_InertialSensor/AP_InertialSensor_LSM6DSV.cpp#L370-L382) accepts only LSM6DSV16X. |

The [DSK320X backport](https://github.com/ArduPilot/ardupilot/pull/34484)
postdates the [source revision packaged for 4.7.3](https://firmware.ardupilot.org/Copter/stable-4.7.3/Pixhawk6C/git-version.txt).
A newer driver on a development branch does not establish support in a shipped
image. Keep a substituted sensor pair on hold pending evidence for both parts.

For reproducibility, the published [Pixhawk6C files](https://firmware.ardupilot.org/Copter/stable-4.7.3/Pixhawk6C/)
gave the following SHA-256 values. The APJ reports board 56 and revision
`d9c5097c`. Its decoded image matched the ELF's allocated file-backed
sections placed at their load addresses relative to `0x08020000`
(1,591,088 bytes plus 12 bytes of `0xff` alignment fill). The ELF contains
probe symbols for Invensensev3, LSM6DSV, BMI055 and BMI088.

| File | SHA-256 |
| --- | --- |
| arducopter.apj | `25015ca2a2e21205adf768da3525ab5a00b3b7ad7b2c576d648482b8eb7f1c6e` |
| arducopter.elf | `ca54a1887e6729581e888d6b2cc7ff3786d3ab933f7a18ccc5ccdfe1b1b0f1a4` |
| Decoded APJ image | `79032d8075f071703e4abde7d678fdb182a778a9ee6de46740e96f2c50b3e428` |

### Review a supplier's PX4 motion sensor export

Use an existing disarmed bench recording for the proposed lot. For this check request
the `sensors_status_imu` CSV in the [supplier checklist](x500-supplier-request.md).
The log owner can extract this one topic locally with
[pyulog](https://github.com/PX4/pyulog/blob/07efc5ba91eea280fa48b6f8a061c9512c7b5c2b/pyulog/ulog2csv.py).
Keep recordings and supplier files outside the checkout. No controller
connection is used.

```sh
ulog2csv -m sensors_status_imu /private/bench.ulg
./buddy telemetry:inspect-imu /private/bench_sensors_status_imu_0.csv
# A standalone build that includes this command also accepts the same file.
./drone telemetry:inspect-imu /private/bench_sensors_status_imu_0.csv
```

This compares a narrow PX4 v1.18.0 FMUv6C profile. The
[board SPI table](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6c/src/spi.cpp#L62-L66)
places both parts on SPI1. The [driver types](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/drivers/drv_sensor.h),
[device layout](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/lib/drivers/device/Device.hpp#L146-L172)
and [SPI addressing](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/lib/drivers/device/nuttx/SPI.cpp#L62-L67)
give ICM42688P ID 2490378 for both channels, BMI088 accelerometer 6946826
and gyroscope 6684682. These IDs describe drivers and buses. They are
shared across boards and cannot identify a unit.

- Exit 0 means every recorded row matches. Each expected ID occurs once
  per channel, paired by slot with positive priority and a healthy flag.
  Primary IDs must be present. Slot assignments and primary IDs must stay
  stable throughout the export.
- Exit 2 requests review. Inspect each concern's first data row (one-based)
  and affected row count. Compare `uniqueRows` and `healthyRows` for each
  channel. A later recovery cannot erase a missing or unhealthy sample.
  A different device or a primary change warrants checking the build and
  recording with the supplier. A mismatch alone cannot diagnose a defect.
- Exit 1 means the export could not be checked. Use a complete, unedited
  comma-delimited topic export with its original header, up to 1 MiB and
  10,000 records, with strictly increasing microsecond timestamps.

The [PX4 voter](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/sensors/voted_sensors_update.cpp#L436-L463)
publishes enabled channels. Its flags cover the recorded instants only.
Check `spanUs` and `maxGapUs` separately. One row has no measurable gap.
No minimum duration, continuity or calibration quality is established.
The file digest ties a review to the bytes received. The file cannot prove
its origin, board revision, firmware, disarmed state or flight readiness.
Keep the purchase on hold until the lot and power questions are resolved.

Try `./buddy telemetry:inspect-imu tests/fixtures/px4-imu.csv` for a
synthetic three-row match. As a negative control, pyulog 1.4.0 extracted
157 rows from the [public PX4 events example](https://github.com/PX4/pyulog/blob/07efc5ba91eea280fa48b6f8a061c9512c7b5c2b/test/sample_px4_events.ulg).
It reports one simulated device with healthy flags. Buddy and the compiled
Mac CLI both returned exit 2 with zero matching rows.

## Check the external M10 compass

On December 21, 2026 UTC Holybro listed both ten-pin M10 versions at
$43.99. Ask for [12040 with IST8310](https://holybro.com/products/m10-gps?variant=42991226192061)
for the first full-size 6C. Treat [12093 with IST8308](https://holybro.com/products/m10-gps?variant=46575268724925)
as a separate proposal. The [PX4 v1.18.0 board startup](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6c/init/rc.board_sensors#L27-L35)
explicitly starts IST8310 on bus 1 with rotation 10. Both drivers are in
the [common selection](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/drivers/magnetometer/Kconfig#L12-L13).
The [general probe](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/ROMFS/px4fmu_common/init.d/rc.sensors#L247-L255)
for IST8308 depends on `SENS_EXT_I2C_PRB`. Confirm detection and orientation
on the delivered combination. The [release image](#what-fits-on-the-pixhawk-6c)
contains reset and transfer error strings for both drivers. That is build
evidence only. No configuration changes are made here.

For an existing disarmed bench recording, have the log owner export just
[sensor_mag](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/msg/SensorMag.msg)
locally. Keep all files private. Check each instance against the **quoted**
SKU. The file suffix gives the instance index, which can differ between boots.

```sh
ulog2csv -m sensor_mag /private/bench.ulg
./buddy telemetry:inspect-compass /private/bench_sensor_mag_0.csv 12040
./buddy telemetry:inspect-compass /private/bench_sensor_mag_1.csv 12040
```

Use the [I2C device layout](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/lib/drivers/device/nuttx/I2C.cpp#L59-L73)
and [driver types](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/drivers/drv_sensor.h#L58-L64)
to distinguish these profiles.

| Recorded ID | FMUv6C reference | Interpretation |
| ---: | --- | --- |
| 396809 | I2C1, [IST8310 at 0x0E](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/drivers/magnetometer/isentek/ist8310/iSentek_IST8310_registers.hpp#L58) | Expected for 12040 |
| 723977 | I2C1, [IST8308 at 0x0C](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/drivers/magnetometer/isentek/ist8308/iSentek_IST8308_registers.hpp) | Expected for 12093 |
| 396321 or 466977 | [I2C4 on the controller](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6c/src/i2c.cpp#L64-L85) | Internal IST8310 or RM3100. Look for the external unit separately. |

Exit 0 means the recorded IDs agree and no row concerns were found.
Exit 2 calls for review of an unexpected ID, changed device, stalled or
missing sample time, nonzero driver error count, unusable field vector or
invalid temperature. An unavailable temperature (`nan`) is allowed.
Exit 1 rejects malformed input, a different schema or unknown SKU.
Preserve the original exports. Never strip extra columns to obtain a match.

The SHA-256 covers the input CSV. A single matching row cannot show
continuity. The largest publication gap describes the log and can include
[logger subsampling](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/src/modules/logger/logged_topics.cpp#L225).
The same driver ID can occur on other devices. Verify the actual part,
disarmed state, mounting, calibration, selected heading source, interference
and GPS operation independently. No flight or heading approval is issued.

## Check the propeller revision

The [ARF](https://holybro.com/products/x500-v2-kits) and
[spare 530084](https://holybro.com/products/spare-parts-x500-v2-kit)
say 1045. The [16 V AIR2216II chart](https://cdn.shopify.com/s/files/1/0604/5905/7341/files/X500MotorSpec.png?v=1678791632)
specifies T1045II and gives a thrust limitation of 1.2 kg per propeller.
The two highest static measurements exceed that figure. The chart calls
6,000 to 7,000 rpm optimal and gives no explicit maximum speed.

| Static row | Thrust per propeller | Above 1,200 g | Four times single motor current | Above 60 A lead burst rating |
| --- | ---: | ---: | ---: | ---: |
| 95% | 1,289 g | 89 g | 4 × 15.68 A = 62.72 A | 2.72 A |
| 100% | 1,332 g | 132 g | 4 × 16.37 A = 65.48 A | 5.48 A |

These are reference comparisons before accessories. Exclude both rows
from payload estimates. A lower row alone cannot establish a safe load
either. The chart's 80 °C observation concerns the motor surface after
ten minutes. It provides no temperature evidence for the connectors or
the installed harness. Request the actual part revision and written limits
for the kit and replacement propellers before committing to either.
Track this alongside the electrical checks in [#126](https://github.com/stacksjs/drone/issues/126).

## Review the PM02 V3 battery readings

For the full-size Pixhawk 6C and analog PM02 V3, compare a fresh saved
export with the [Pi bench check](raspberry-pi.md#compare-the-analog-power-settings).
The comparison assumes the proposed 4S 5,000 mAh pack. It has three
distinct sources of information.

| Source | Voltage divider | Amperes per volt |
| --- | ---: | ---: |
| [PX4 v1.18.0 v6c package](#compare-the-6c-and-6x-packages), parameter XML before board startup | -1 | -1 |
| [6C board startup defaults](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/boards/px4/fmu-v6c/init/rc.board_defaults#L7-L11) | 18.1 | 36.367515152 |
| [Holybro PM02 V3 specifications](https://holybro.com/products/pm02-v3-12s-power-module) | 18.182 | 36.364 |

The XML uses -1 for board defaults. It also lists unknown cell count
and unspecified capacity. The startup values can differ from saved
values. A difference from the component specification alone cannot
establish measurement error. Follow the [PX4 calibration guidance](https://docs.px4.io/main/en/config/battery)
with independent reference instruments for each installed module.
Record what the current sensor actually covers, especially if the
companion has a separate power branch. A nominal battery capacity
cannot establish remaining energy, lead limits or loaded endurance.

## Verify the X500 power path

Before ordering a kit or separate parts, ask for written evidence covering the
exact battery connection, power module, leads, distribution board and ESCs.
Track the response and measured evidence in [#126](https://github.com/stacksjs/drone/issues/126).

The [X500 ARF](https://holybro.com/products/x500-v2-kits) lists 1045 props.
Its [motor chart](https://cdn.shopify.com/s/files/1/0604/5905/7341/files/X500MotorSpec.png?v=1678791632)
uses T1045II at 16 V. Four motors at the same static test point would draw
4 × 7.92 A = **31.68 A** at 70% and 4 × 16.37 A = **65.48 A** at 100%,
excluding accessories. Confirm the prop revision and actual load duration.
These percentages describe bench tests. They establish neither an in-flight
overload nor a safe throttle or payload limit.

| Candidate | What still needs checking |
| --- | --- |
| [PM02 V3](https://holybro.com/products/pm02-v3-12s-power-module) | The board is rated for 60 A continuous. Holybro rates the supplied XT60 and wire at 30 A continuous and 60 A for under 60 seconds. |
| [PM06 V2](https://holybro.com/products/micro-power-module-pm06-v2) or [PM07](https://holybro.com/products/pixhawk-4-power-module-pm07) | Both carry the same lead limits and integrate distribution. A higher board rating alone leaves the question open. |
| [PM08-CAN](https://holybro.com/products/dronecan-pm08-power-module-14s-200a) | The XT90 version differs from the ARF's XT60 input. Verify the complete electrical path, mounting, mass and DroneCAN support before pricing a redesign. |

Holybro's [connector table](https://docs.holybro.com/power-module-and-pdb/power-module/connector-and-wire-rating)
describes a four-hour continuous test with a temperature rise below 60 °C.
This rise is relative to the starting temperature. Keep the module's
stricter sub-minute burst duration and obtain installed thermal limits.

The [18069A distribution board](https://holybro.com/products/power-distribution-board-pdb?variant=41590962716861)
has its own 60 A rating and 120 A maximum for less than 60 seconds.
At the 65.48 A static comparison point, the distribution board would already
be above its rated current and the PM02 V3 supplied leads would be
**5.48 A above their burst rating**. At 31.68 A the leads would be
**1.68 A above their continuous rating**. The board's burst rating cannot be
applied to the whole assembly. Confirm the supplied board revision with the seller.

Ask for separate photos of the battery and module leads, the distribution
board to ESC connection, and the ESC to motor connection on the actual lot.
The [development kit](https://holybro.com/products/px4-development-kit-x500-v2)
lists XT60 at the board input, XT30 at the ESC power input and MR30 on the
motor. The [ARF listing](https://holybro.com/products/x500-v2-kits) and
[kit documentation](https://docs.holybro.com/drone-development-kit/px4-development-kit-x500v2)
say XT30 on the motor. A photo of the distribution board alone cannot resolve
the motor connection. Check both mating ends before pricing replacements.

On December 21, 2026 UTC the German [520081 replacement ESC listing](https://www.premium-modellbau.de/holybro-blheli-s-esc-20a-fuer-x500-v2-mit-fertig-verloeteten-kabeln-520081)
explicitly identified XT30 for power and MR30 for the motor. This supports
the development kit description for that spare. It cannot identify the ESC
or motor connectors shipped in a particular 30125 ARF. Ask the seller to
match the spare against the shipped lot and identify both ends in the
photos. The listed €21.90 each including VAT (€87.60 for four before
shipping) was marked sold out despite a two-week estimate. Exclude this
lower price from available options.

Require qualified measurements of current, duration and temperature against
the limits of every installed component before accepting a loaded mission.

### Review recorded current from the first power module

For an existing PX4 log of the proposed 4S configuration, export one
`battery_status` instance with `ulog2csv -m battery_status`. Keep logs
and original exports private. Select the file for battery ID 1, power
module source 0 and priority 0. Check the wiring and configuration
separately. These fields cannot identify the installed module.

```sh
./buddy telemetry:inspect-current tests/fixtures/px4-current.csv 200000
```

The last argument is the largest accepted gap in microseconds between
adjacent publications. Choose it from the evidence required for the
review. The fictional example uses 200 ms and returns status 2. The peak
of 65.48 A appears on data row 3. Row 4 has no discharge reading.
The [PX4 message](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/msg/versioned/BatteryStatus.msg)
uses -1 for unavailable current. The review never substitutes average
current or zero. A missing peak means there were no usable readings.

The report compares individual samples to the supplied lead ratings.
It counts values above 30 A and above 60 A separately. A span starts
at the first sample above 30 A and ends at the last consecutive such
sample. A gap over budget, a different battery profile, disconnection,
invalid voltage or missing discharge reading breaks the span. A span of
60 seconds or longer raises an additional concern. A sample gap cannot
establish that the circuit cooled down or that the load was interrupted.

Exit 1 means invalid input, including reordered or repeated timestamps.
Exit 2 means review the listed concerns, including battery alerts.
Exit 0 means no recorded concerns under this comparison. Samples can
miss transients and exclude separate branches. No result establishes
continuous exposure, calibrated current, thermal margin or flight approval.

### Read the sampled energy estimate

`sampledLoad` integrates adjacent voltage times current readings and
discharge current separately using trapezoids and the actual time between
samples. Read `coveredUs` and `omittedUs` before using Wh, mAh or mean W.
Only the covered intervals contribute. With no usable pair, `estimate`
is null. Alerts, invalid power readings, unexpected pack profiles and
decreases in the discharge counter exclude both adjacent intervals.
Long gaps exclude the gap itself. Individual power peaks and minimum
voltage can still include alerts. A complete span covers the CSV only.

Keep the optional [PX4 battery fields](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/msg/versioned/BatteryStatus.msg).
With a complete span and valid `discharged_mah` throughout, `differenceMah`
is the counter increase minus integrated mAh. Both can use the same
current sensor. The temperature maximum describes the battery alone.
Check the [current override](raspberry-pi.md#compare-the-analog-power-settings)
and account separately for equipment outside the measured branch.

The synthetic seven-site plan holds back 30% of 74 Wh, leaving 51.8 Wh.
Its longest 713 second flight uses 51.296 Wh at 259 W total. Just 0.504 Wh
remains before reaching reserve, equivalent to 2.54 W extra on average.
At 273 W total it uses 54.069 Wh. Both constant 14 V traces (18.5 A and
19.5 A) pass the lead comparison. Only the first fits the model.
Count the Pi and camera once in the total. Neither trace measures the
X500, proves usable pack capacity or qualifies the proposed payload.

### Compare a logged interval with the seven-site energy budget

Use the original private CSV and the actual monitored scope. Declare
`whole-pack` only when every load on the pack, including the camera and
computer, passed through that sensor. Use `branch` for partial coverage
or `unknown` when wiring is unclear. The command cannot verify the declaration.

```sh
./buddy telemetry:inspect-current "$csv" 200000 --survey whole-pack
```

The optional comparison uses the partner demo's longest seven-site
flight, rounded up to 713 seconds. It finds the **highest estimated
energy in any continuous 713 seconds** of the supplied recording.
Time offsets are microseconds from the first publication. The recorded
watts are interpolated linearly between consecutive samples. As the
window moves, its energy changes at the difference between power at its
end and start. The calculation checks both sample boundaries and any
interior peak where that difference changes sign.

Read `surveyEnergy.marginWh` as the synthetic 51.8 Wh allowance minus
that window's estimated energy. Within one millionth of a Wh the
comparison reports `at-budget` to avoid resolving numerical noise.
This tolerance says nothing about sensor accuracy. A 273 W plateau
lasting 713 seconds uses 54.069 Wh even if 50 seconds of idle time on
either side bring the recording's average below 259 W.

The command withholds the window and margin for incomplete or short
recordings and for branch or unknown scope. It never scales a short
recording up or joins separated segments. It exits 2 for those cases,
for energy at or above budget, or for any existing current concern.
A brief lead overload can coexist with energy below budget. Invalid
inputs exit 1. Without the option the original current review is unchanged.

Use the interval to locate a load for investigation. Even a complete
recording can miss peaks, contain a current override or describe an
unrelated workload. Neither a low-energy interval nor exit 0 validates
the route, battery reserve, payload or airworthiness.

### Compare seven and twelve sites on the same current recording

Use the same scope rules as above. Run the first command to compare
both loaded 10 ha layouts and the second to test a smaller available
capacity for the existing pack. The capacity is in Wh **before** reserve.
Do not enter mAh, or reduce the capacity a second time for the reserve.

```sh
./buddy telemetry:inspect-current "$csv" 200000 --survey whole-pack --sites both
./buddy telemetry:inspect-current "$csv" 200000 --survey whole-pack --sites 12 --capacity-wh 73.5
```

With `--sites 7` (default) or `--sites 12`, read `surveyEnergy`. With
`--sites both`, read `surveyLayouts` in seven then twelve order. Both
options require `--survey`. Each comparison finds its own highest-energy
interval. A complete 697-second recording is too short for the seven-site
case. The two-layout command still reports the twelve-site result and
returns 2. Any current concern or any requested result other than
`below-budget` returns 2. Invalid arguments return 1.

The capacity sensitivity accepts a positive decimal up to 74 Wh with
at most three decimal places. It keeps the same pack model and 30%
reserve. The default uses the nominal 74 Wh. The command cannot measure
pack health or account for changing mass, voltage sag or temperature.
`atBudgetCapacityWh` is the capacity at which the worst observed window
exactly uses the allowance. It is null without a usable interval.
`model.atBudgetMeanWatts` divides the allowance by the modeled duration
in hours. Equality leaves no margin above reserve.

At a synthetic constant 14 V and 19 A, both layouts see 266 W. A change
of just 0.5 Wh in the assumed capacity changes the twelve-site result.

| Sites | Photos | Packs | Longest flight | Energy at 266 W | Capacity at budget | Margin at 74 Wh | Margin at 73.5 Wh |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 7 | 560 | 28 | 713 s | 52.683 Wh | 75.261 Wh | -0.883 Wh | -1.233 Wh |
| 12 | 480 | 24 | 697 s | 51.501 Wh | 73.572 Wh | +0.299 Wh | -0.051 Wh |

The two durations and counts come from the same seeded layouts used
for [pricing](#refresh-x500-prices-against-the-four-farm-budget). A
single trace cannot represent 24 or 28 different packs. Keep the
individual recordings and any uncertainty separate. The comparison
does not change the price checker's duration assumption or qualify an
aircraft, a flight schedule or a battery purchase.

## Assemble one X500 from available parts

Apply the [propeller](#check-the-propeller-revision) and
[power](#verify-the-x500-power-path) checks to every option below.
For the GPS, confirm 12040 with its safety switch and buzzer. The ten-pin
12086 M10 V2 [omits both features](https://docs.holybro.com/gps-and-rtk-system/m8n-m9n-m10-gps/standard-m10-m9n-m8n-gps/overview).

On December 21, 2026 UTC the [manufacturer feed](https://holybro.com/products/px4-development-kit-x500-v2.js)
listed the $609 direct kit as unavailable in either band. The $379.99
NewBeeDrone ARF and Holybro aluminum controller, GPS and radio options
still showed available, for a $710.96 core. The [S500 ARF](https://holybro.com/products/s500-v2-kit)
with the same electronics came to $589.97. These checks cover only those
parts. No current Black Friday discount was verified on them.

On December 19, 2026 the $609 direct kit was unavailable in either band.
The following individual variants showed available in the sellers' product
feeds. Prices are USD before delivery. NewBeeDrone's product barcodes match
the Holybro part numbers below. Confirm the shipped revisions, cables,
mounts, destination and total at checkout. No order was placed.

Start with the [NewBeeDrone X500 v2 ARF](https://newbeedrone.com/products/holybro-x500-v2-kits?variant=41459695583315)
at **$379.99** (06AF03, Holybro 30125). The cheaper 30120 option on the same
page is frame only. [Holybro's ARF contents](https://holybro.com/products/x500-v2-kits)
include four motors, four ESCs, six propellers and the distribution board.
Add one controller with its power module, one standard GPS and one regional
telemetry pair. The independent RC link is extra.

| Component | Holybro | NewBeeDrone |
| --- | ---: | ---: |
| Aluminum Pixhawk 6C and analog PM02 V3, 11055 + 15010 | [$227.99](https://holybro.com/products/pixhawk-6c?variant=42420293533885) | |
| Plastic Pixhawk 6C, 11054 | | [$240.99](https://newbeedrone.com/products/holybro-pixhawk-6c-flight-controller?variant=52192452444528) |
| Analog PM02 V3, 15010, for the plastic board above | | [$19.99](https://newbeedrone.com/products/holybro-pm02-v3-power-module-12s?variant=41966384939091) |
| M10 Standard 10-pin, 12040 | [$43.99](https://holybro.com/products/m10-gps?variant=42991226192061) | [$58.99](https://newbeedrone.com/products/holybro-m10-gps?variant=41205699608659) |
| SiK V3 100 mW pair, 17012 (433 MHz) or 17013 (915 MHz) | [$58.99](https://holybro.com/products/sik-telemetry-radio-v3) | [$69.99](https://newbeedrone.com/products/holybro-sik-telemetry-radio-v3) |

The [boxed 6C kit](https://holybro.com/products/px4-development-kit-x500-v2)
uses the plastic board. The aluminum choice adds 24.7 g and includes the
power module in its price. Do not add the $19.99 module twice. No radio
band has been selected. Confirm the country of operation before ordering.

| Sourcing choice | Core parts | First aircraft with existing Pi and one pack | Repeat aircraft with new 4 GB Pi and two packs |
| --- | ---: | ---: | ---: |
| ARF from NewBeeDrone, aluminum set, GPS and radios from Holybro | $710.96 | $1,264.35 | $1,434.35 |
| ARF, plastic board and PM02 from NewBeeDrone, GPS and radios from Holybro | $743.95 | $1,297.34 | $1,467.34 |
| All five plastic build items from NewBeeDrone | $769.95 | $1,323.34 | $1,493.34 |
| [HobbyGOAT kit](https://hobbygoat.com/products/holybro-px4-development-kit-x500-v2) | $849.00 | $1,402.39 | $1,572.39 |

These estimates use the upper $553.39 one-pack accessory allowance with
the ER6 candidate. A repeat build adds $60 and $110. The separate runtime
bench, taxes, freight, duties, extra integration and compliance are excluded.
The two plastic parts options differ by only $26. Compare the extra
[international delivery costs](https://holybro.com/policies/shipping-policy)
before splitting that order. No active [Black Friday offer](https://newbeedrone.com/pages/black-friday-sale)
was confirmed for these variants.

On December 20, 2026 the [revised 6C Mini A with PM02 V3](https://holybro.com/products/pixhawk-6c-mini?variant=44511517343933)
(11088 + 15010) listed for $197.99. Substituting it for the aluminum set
in the first row gives **$680.96 core, $1,234.35 first and $1,404.35 repeat**.
The PM06 option adds $2 and retains the lead limits above. Treat the Mini
as a custom assembly. Verify [the revised ports](https://docs.holybro.com/autopilot/pixhawk-6c-mini/pixhawk-6c-mini-ports),
mount, cable reach, sensor recognition and independent receiver behavior.
Just $30 of extra parts or 75 minutes at $24 per hour erases the saving.

### Price a frame build against the ARF

December 20, 2026 listing check for one X500 V2. Compare just the airframe
and propulsion parts here. Keep the same controller, Pi, camera, batteries,
radio equipment and other accessories on both sides.

| Item | Quantity | Extended price |
| --- | ---: | ---: |
| [30120 frame](https://holybro.com/products/x500-v2-kits) | 1 | $135.00 |
| [520085 and 520086 motors](https://holybro.com/products/spare-parts-x500-v2-kit) | 2 of each at $19.99 | $79.96 |
| [18069A distribution board with XT30](https://holybro.com/products/power-distribution-board-pdb?variant=41590962716861) | 1 | $8.59 |
| [530084 propellers](https://holybro.com/products/spare-parts-x500-v2-kit) | 2 packs of two pairs at $11.59 | $23.18 |
| [520081 ESC from MYBOTSHOP](https://www.mybotshop.de/Holybro-X500-V2-BLHeli-S-20A-ESC_1) | 4 at €24.95 including German VAT | €99.80 |

Holybro's [standalone board feed](https://holybro.com/products/power-distribution-board-pdb.js)
listed 18069A as available while the [spare parts feed](https://holybro.com/products/spare-parts-x500-v2-kit.js)
listed it as unavailable. Confirm quantities, including four matching ESCs.
The seller lists 520081 and also mentions X599 in its description. Verify
the [connector and power checks](#verify-the-x500-power-path), motor mounting
hardware and propeller retainers in writing. Two propeller packs provide
eight propellers compared with six in the ARF.
Do not assume the retainers are included.

**Decision for a first build.** Keep the $379.99 NewBeeDrone ARF as the
comparison quote. The USD parts total $246.73 before ESCs. That leaves
$133.26 for all four ESCs converted to USD, missing hardware, extra freight,
tax differences, assembly and inspection above the ARF cost. With one extra
hour at $24, the remaining allowance is $109.26. Use actual delivered quotes
and avoid counting VAT twice. At the $329 Holybro ARF price the original
allowance drops to $82.27, before labour. That ARF was sold out at this check.
No saving is established. Never add these loose parts to the ARF budget.

### Confirm the revised Mini A before counting the saving

For 11088, request a photo of the label and ports, the included cable
list and written confirmation of the installed IMUs, PWM signal levels
and rail limits. The [current A specification](https://docs.holybro.com/autopilot/pixhawk-6c-mini/technical-specification)
gives 54.3 × 39 × 17.5 mm and 42.4 g. Check mount and cable clearance
with that envelope. The legacy A is smaller. The controller runs FMUv6C
firmware. The Pi runs the farm application. Our owned bench firmware has
no qualified flight port for this board.

| Planned connection | Check before purchase |
| --- | --- |
| PM02 V3 at POWER1 | Confirm analog lead, connector and independent power behavior. The [main current path](#verify-the-x500-power-path) remains unresolved. |
| 12040 Standard at GPS1 | Verify the [10-pin M10 with switch and buzzer](https://docs.holybro.com/gps-and-rtk-system/m8n-m9n-m10-gps/standard-m10-m9n-m8n-gps/overview) and cable. The published GPS load is below 200 mA at 5 V. |
| Regional 100 mW SiK at TELEM1 | [Radio specifications](https://docs.holybro.com/radio/sik-telemetry-radio-v3) give 100 mA transmit at 20 dBm. Check regional permissions and the supplied harness. |
| ER6 candidate at RC IN | Check SBUS mode, pin order, signal voltage and failsafe against the [current RC IN diagram](https://docs.holybro.com/autopilot/pixhawk-6c-mini/pixhawk-6c-mini-ports). Require independent pilot input without the Pi. |
| Separately powered Pi 5 over USB | Confirm the physical socket and USB power behavior. PX4 lists USB as a fallback power source. Check for unintended continued power during fault tests. The app only receives telemetry. |

The [PX4 v1.18.0 Mini guide](https://github.com/PX4/PX4-Autopilot/blob/935addf1d6bec6e955b155494a52e7eb4b750eb3/docs/en/flight_controller/pixhawk6c_mini.md)
lists 1 A for TELEM1 and 1 A combined elsewhere. Holybro groups TELEM1
with GPS2 at 1.5 A and gives the other ports 1.5 A combined. The guide
also maps TELEM3 to no physical connector. Leave TELEM2 spare. Ask which
rail groups and continuous ratings apply to the shipped revision. Neither
current limiter establishes an operating budget. Include startup and
simultaneous loads in measured checks. Never power the Pi from these ports.

### Compare complete X500 quotes

Run the [four-farm forecast](open-farming.md#can-four-farms-share-one-mapping-aircraft)
with these repeat costs from the repository root.

```sh
./buddy farming:costs examples/farming-x500-costs.csv
```

The `frame-example` row replaces the $379.99 ARF in `split-aluminum`
with $246.73 of loose parts, a hypothetical $110 for the ESCs and all other
extra costs, and one extra $24 assembly hour. The $110 is a trial input,
independent of the euro listing. This gives $1,435.09 upfront, **$0.74 more**
than the ARF build, and $822.77 per season. To test a real quote, replace
`143509` in that row with `130109` plus the quoted USD cents for the four
ESCs, other incremental costs and extra assembly labour.

The service assumption is $832 per season. Matching it over four seasons
allows $1,472 for the purchase. The Mini build leaves $67.65 once or $16.91 per season, with
$1,868.35 due in the first season including operations. Another $30 of
installation expense reduces its advantage to the aluminum build's level.
The aluminum build leaves $37.65 and the
split plastic build leaves $4.66. In a copy of the ledger, set
`sharedCents` on `split-aluminum` to `3800` for $38 of one-time delivery
charges. Its seasonal estimate rises from $822.59 to $832.09. Do not count
these charges again in `eachCents`. No 10 ha plan qualified in the
[camera comparison](open-farming.md#compare-camera-and-storage-limits).
Use this example to compare quotes only.

### Refresh X500 prices against the four-farm budget

Run this read-only developer check from a connected checkout. It needs no
credentials. It leaves the offline farm application and example ledger unchanged.

```sh
bun scripts/check-farm-prices.ts
```

The checker reads Holybro, NewBeeDrone and HobbyGOAT using the
[Shopify product and currency fields](https://shopify.dev/docs/api/ajax/reference/product).
It requests the currency without sending a customer session. It stops on a
non-USD response, missing feed or changed variant identity. Review the exact
seller links in `listings` before relying on a price. The two radio bands
are separate options. No band is selected. A missing stock flag fails the
check. An unavailable item leaves the option's list subtotal visible with
a null estimate. There is no checkout, reservation or automatic substitution.

All amounts are integer US cents. `firstCents` assumes an existing Pi and one
pack. `repeatCents` includes a new Pi and two packs. Only core prices refresh.
Use [a pack quote](#how-much-can-a-cheaper-battery-save) to replace the
battery allowance. The other accessory allowances stay fixed. Both margins compare **repeat**
costs against the same split-aluminum operating assumptions and service
alternative in `examples/farming-x500-costs.csv`. This holds labour and
performance constant across builds for comparison. Neither is measured.

On December 21, 2026 both direct kits were unavailable. At $1,434.35 for
the split aluminum repeat build, `firstSeasonMarginCents` was −106635.
That means $1,066.35 more cash than the service in year one. Over four
seasons `marginCents` was 3765, leaving just $37.65 **once** for all extra
upfront costs before the forecast reaches parity. Freight, duty, taxes,
assembly, a different mount or repeated field visits can reverse that
result. Check delivered quotes and rerun the ledger with actual operating
costs. A listing cannot resolve the [sensor](#confirm-both-pixhawk-6c-motion-sensors)
or [power](#verify-the-x500-power-path) questions.

The December 21 refresh uses listed prices only. No applicable Black Friday
offer was verified. Holybro's [volume discount table for Pixhawk 4, 5X and X650](https://holybro.com/pages/volume-discount-exclusions)
starts at ten units for the named products. It does not establish a discount
for these 6C builds. Request written prices by SKU before budgeting a fleet.

#### What does the same aircraft cost on the demo routes?

Use `surveyForecast` for the [10 ha layout exercise](open-farming.md#check-the-mapping-workload).
The $37.65 margin above assumes much shorter visits. The route comparison
uses the least expensive available X500 propulsion kit with matched aluminum
electronics in each band. A missing component leaves that band's layouts
empty. The offline demo retains its $1,332.39 boxed build for reproducibility.

On December 21, 2026 the split build cost $1,434.35 with two packs in either
band. Each additional pack costs an assumed $60 once. The example allows
545 field minutes and 32 charged packs per visit, three minutes per move
and 100 other paid minutes (40 travel, 15 setup, 45 processing). Four farms
and one rejected map require five full visits each season.

| Layout | Packs | Crew minutes per visit | Purchase | First season | Four-season average | Above $832 service per season |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 7 shared sites at 259 W | 28 | 532 | $2,994.35 | $4,306.35 | $2,060.59 | $1,228.59 |
| 12 shared sites at 259 W | 24 | 481 | $2,754.35 | $3,964.35 | $1,898.59 | $1,066.59 |
| 6 shared sites | 24 | 474 | $2,754.35 | $3,950.35 | $1,884.59 | $1,052.59 |
| 16 sites | 32 | 632 | $3,234.35 | $4,746.35 | $2,320.59 | $1,488.59 |
| 30 sites | 30 | 645 | $3,114.35 | $4,652.35 | $2,316.59 | $1,484.59 |

The default `surveyForecast.inputs.packSeconds` is 777 usable seconds after
reserve. Try `bun scripts/check-farm-prices.ts --pack-seconds 737` to
screen both bands against a lower assumed limit. Check `surveyForecast.limits`
even when no bid fits. Each fixed route needs its longest flight to fit.
At 737 seconds the 16-site route fits exactly, the six-site route needs
725 seconds and the 30-site route exceeds the limit by five seconds.
At 720 seconds the seven and [twelve-site alternatives](mapping.md#compare-twelve-narrower-survey-strips)
fit. At 697 seconds only twelve sites fit. The checker includes
all five access scenarios, while the demo requires separate opt-ins.
The seven and twelve-site routes use 259 W for 720 seconds. The other
three retain the original 240 W partition. Lowering the input screens
fixed flights. This comparison cannot validate loaded endurance.

Sharing six launch sites saves $436 per season against 16 sites. Eight
fewer packs save $120 per season over four seasons. The other $316 comes
from saving 158 paid minutes on each of five visits. Operating costs alone
still exceed service by $364 per season, even with free hardware.
Obtain a comparable local quote before purchasing. These are synthetic
forecasts. None of the five layouts passed simulation. Charging labour, delivery and
field performance are unverified. Do not transfer these X500 schedules to
another airframe without a separate energy and coverage check.

### Can a spare pack save a return trip?

```sh
bun scripts/check-farm-prices.ts --pack-seconds 720 --repeat-flight 16 --review-seconds 60 --repeat-stock 25 --repeat-window 545
```

`repeatForecast` compares four farms with one rejected map in the
[twelve-site simulation](mapping.md#repeat-one-missed-flight-at-the-same-launch-site).
Each ordinary trip includes 405 field minutes rounded up once and 100
other paid minutes. Both options pay for every landing check, including
the failed attempt. Repeating immediately adds 16 paid minutes to one
trip, keeps the $3 repeat expense and avoids a second journey. The
example uses the $1,434.35 two-pack bid and $60 per extra pack.

| Forecast | Trips | Packs | Paid minutes | First season | Per season over four seasons |
| --- | ---: | ---: | ---: | ---: | ---: |
| Return for a complete survey | 5 | 24 | 2,525 | $4,012.35 | $1,946.59 |
| Repeat immediately | 4 | 25 | 2,036 | $3,861.75 | $1,750.99 |

The $195.60 seasonal saving compares schedules with identical review
rules. The earlier $1,898.59 return estimate excludes the checks.
Immediate recovery still costs $918.99 more per season than the $832
service example. Pricing assumes the cause is resolved during review.
Add actual repair, marker and handover work before using this forecast.

A 420-minute net window falls short by 25 seconds. With 24 packs or
that shorter window, only the full return qualifies. Below 697 seconds
of usable endurance neither option qualifies. A missing bid produces no
prices. Simulator blockers still apply even when the numbers fit.

### How much can a cheaper battery save?

Supply one price in whole USD cents per pack, including the share of
delivery and tax you expect to pay for each battery. Use 1 to 999999.
Omitting the option retains the $60 assumption. The output identifies
the assumption or operator input in `packPriceSource`. The checker does
not source, qualify or verify the pack. Run separate comparisons if a
quantity discount applies to only one inventory size.

```sh
bun scripts/check-farm-prices.ts --pack-cents 4500
```

Every pack uses that price, including one in the first build and two
in the repeat build. Site layouts, marker work, the charging bay and
repeat flights each price their own inventory once. Changing price
leaves the endurance, charger, battery lifetime and labour assumptions
unchanged. Confirm those separately for a different pack.

Using the December 21, 2026 split X500 listing above and the same
four-farm recovery example, the aircraft and equipment before batteries
cost $1,314.35. All three pack prices are scenarios. The 25-pack option
assumes the cause of the lost set is resolved at the launch site.

| Per pack | Purchase with 24 packs | Purchase with 25 packs | Same-site first season | Same-site per season over four seasons |
| ---: | ---: | ---: | ---: | ---: |
| $45 | $2,394.35 | $2,439.35 | $3,486.75 | $1,657.24 |
| $60 | $2,754.35 | $2,814.35 | $3,861.75 | $1,750.99 |
| $75 | $3,114.35 | $3,189.35 | $4,236.75 | $1,844.74 |

Even before buying the aircraft or batteries, this recovery plan
requires 2,036 paid minutes at $24/hour ($814.40), $150 fixed costs,
$60 travel and $23 incidentals. Its $1,047.40 operating cost exceeds
the $832 service example by $215.40. At the same hourly rate this
requires saving at least 539 paid minutes per season just to cover
operations. Measure crew time and obtain a local service quote before
negotiating fleet quantities. Neither the $45 case nor the $75 case
is a verified supplier offer.

### Does charging during a visit save money?

The December 21, 2026 price refresh still gave $1,434.35 for the
two-pack split X500 in both bands. The following sensitivity uses one
stationary charging bay at the entrance. Run the check from the checkout.

```sh
bun scripts/check-farm-prices.ts --bay-stock 28 --bay-window 545 --bay-walk-minutes 3 --pack-seconds 720
```

Read `rechargeForecast` separately from the direct route and marker
scenarios. The three bay arguments apply only to this comparison.
The example covers seven sites with four 713-second flights each and
27 three-minute swaps. Include a three-minute walk from the entrance
and back at the end even with 28 packs. This adds six minutes compared
with the direct route above. Assume storage and access permit carrying
the required inventory. For reuse, return to the bay after each site
and depart only when the next four packs are ready. The timeline
starts after setup. Count waiting and walking separately from swaps.

The [pack example](https://github.com/stacksjs/drone/blob/main/examples/survey-packs.json) assumes 15 minutes
of preparation that may overlap, then 60 minutes per reused pack in
one queue. These are hypothetical timings. They do not specify charging
settings, staffing safety or equipment compatibility. Pay an independent
supervisor the same $24 hourly rate as the operator throughout travel,
setup and field work whenever the bay runs on site. Both people share
the trip. Only the operator bills the 45 minutes of processing.
The four farms pay for five visits including a repeat.

| Charged packs | Field recharges | Waiting | Field minutes | Purchase | Average per season | With pre-visit labour |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 21 | 7 | 107 min 20 s | 564 | Excluded | Excluded | Excluded |
| 22 | 6 | 47 min 20 s | 504 | $2,634.35 | $3,232.59 | $5,902.59 |
| 23 | 5 | 0 | 456 | $2,694.35 | $3,055.59 | $5,845.59 |
| 28 | 0 | 0 | 438 | $2,994.35 | $2,072.59 | $5,462.59 |

The last column adds a separate case where every starting pack needs
one fully paid bay cycle before every trip. The queue spans 23 h 15 min
for 23 packs and 28 h 15 min for 28. These totals are labour across
shifts. Check that enough staff, time and power are available between
appointments. The field window alone says nothing about that turnaround.

Going from 28 to 23 packs saves $300 once but adds $1,022 in field
supervision per season. Even including pre-visit labour, the 23-pack
forecast costs $383 more per season. Both exceed the $832 service
example. This compares one fixed policy. It excludes charging equipment
upgrades, electricity, degradation and marker work. Confirm transport,
actual cycle times, site access, staffing and the quote before deciding.
The simulated flight blockers still apply.

Inspect `alternatives` for unmet time, inventory and endurance limits.
`minimumTimeline` shows the fewest starting packs that satisfy those
three limits, independently of cost. If no schedule fits, the timeline
is null and each band's price list is empty. A missing aircraft offer
also leaves that band unpriced.

### Include ground markers in the seven-site estimate

```sh
bun scripts/check-farm-prices.ts --pack-seconds 720 --mark-seconds 5 --position-seconds 60 --outside-markers
```

Check `surveyForecast.bands[].markerScenarios` separately from the basic
flight layouts. Filter by `sites` for seven or twelve. A missing matched
build or infeasible base schedule excludes its rows. Both scenarios reuse the listed hardware and price
all five visits including the retry. The default is five seconds per image
observation and zero per ground position, which omits placement. Remove
`--outside-markers` unless you want to model access beyond the field.
The flag cannot establish permission.

With the twelve-site schedule, 381 field minutes leave 164 for placement.
At 60 seconds per position the field-only case overruns by 444 minutes
and the extended case by 424. With no placement time but five seconds
per observation they cost $2,694.59 and $2,554.59 per season respectively.
The separate stationary charging comparison still describes seven sites only.

With the December 21 split build above and the illustrative times in the
command, one crew on the seven-site schedule spends 432 minutes flying, swapping packs and moving
between sites. That leaves 113 minutes out of 545 to place and survey
markers. Either layout allows at most 11 whole seconds per position.
The following scenarios exceed the window. Their costs show the effect
of the extra work even when the schedule fails.

| Layout | Ground positions | Photo observations | Field minutes | Minutes over | Crew minutes per visit | Average per season |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Field only | 608 | 5,774 | 1,040 | 495 | 1,622 | $4,240.59 |
| Extended | 588 including 136 outside | 4,592 | 1,020 | 475 | 1,503 | $4,002.59 |

The model charges photo review off site. It rounds combined marker work
up to a whole paid minute once per visit. Exclude this work from the other
setup and processing allowances. On a trial, time placement, surveying,
review and corrections separately. Record access refusals and missing
coverage. The offline tour keeps its fixed aircraft price and uses the
same time calculation. These synthetic counts do not establish map accuracy.

### Compare the S500 and X500 with the same electronics

On December 21, 2026 UTC the [S500 30062](https://holybro.com/products/s500-v2-kit?variant=42675892191421)
and [X500 30125](https://newbeedrone.com/products/holybro-x500-v2-kits?variant=41459695583315)
propulsion kits were listed as available. Both comparisons use the same
aluminum Pixhawk 6C with PM02, 12040 GPS and one regional SiK set.
Both [boxed S500 variants](https://holybro.com/products/s500-v2-development-kit)
were unavailable at $549. I found no applicable current
[Black Friday offer](https://newbeedrone.com/pages/black-friday-sale).

| USD before delivery and custom integration | S500 | X500 |
| --- | ---: | ---: |
| Frame with propulsion and distribution | $259.00 | $379.99 |
| Above with matched electronics | $589.97 | $710.96 |
| First build with existing Pi and one pack | $1,143.36 | $1,264.35 |
| Repeat build with new 4 GB Pi and two packs | $1,313.36 | $1,434.35 |
| Repeat build above service cost in year one | $945.36 | $1,066.35 |

Read `airframeComparisons` in the price check. For each band it compares
the S500 with the cheapest available X500 propulsion kit among the
tracked sellers. It excludes boxed kits, Mini boards and plastic controllers
from this comparison. A null saving means one side lacks a listed component.
A negative saving favours the X500. The checker does not choose a radio band.

**The S500 saves $120.99 once.** Spend that much more on its mount,
shipping and assembly and the two builds tie. Alternatively, the forecast
assumes four seasons with five attempts each, including the repeat visit.
At $24 per crew hour an extra 15 minutes on each attempt costs $120,
leaving $0.99. At 16 minutes the S500 costs $7.01 more. These are two
ways to spend the same saving. Deduct one-time expenses before allowing
extra labour. `extraWholeMinutesPerAttempt` assumes no such expenses and
is null for a missing comparison, negative savings or zero labour rate.
The [10 ha workload remains unproven](https://github.com/stacksjs/drone/issues/124).
Neither price establishes the cost of delivering an accepted map.

Keep the X500 as the first integration candidate because of its
[Pi mounting pattern](#check-the-pi-5-mounting-pattern-before-buying).
Request the [S500 comparison quote](x500-supplier-request.md#optional-s500-comparison)
before selecting a fleet airframe. Its [60 A continuous distribution board](https://holybro.com/products/s500-v2-kit)
does not raise the [PM02 supplied lead rating](https://holybro.com/products/pm02-v3-12s-power-module).
Require evidence for the complete S500 power path and propulsion set
independently of the X500. Neither build has measured loaded endurance.

### Compare installed aircraft and repeated labour

Use the same four-farm ledger for both airframes. The example below
uses a new Pi and two packs per aircraft. It compares costs over four
seasons, including five attempts per season. This is a forecast for one
aircraft. It assumes the same accepted work and base operating costs.
It cannot establish 10 ha coverage, airworthiness or a viable service rate.

```sh
./buddy farming:costs examples/farming-x500-costs.csv --airframes examples/farming-airframes.csv
bun scripts/check-farm-prices.ts --airframes examples/farming-airframes.csv
```

The first command runs offline. In the installed companion, replace
`./buddy` with `./drone`. The second command checks both named options
against current listings. A missing component, changed repeat price or
wrong band for available stock stops the check. It compares the **sum**
with the worksheet. Inspect the itemized prices too. Offsetting changes
can leave that sum unchanged. Neither command checks seller promises.

Copy the [worksheet](../examples/farming-airframes.csv) for each quote pair.
Keep the header and column order. Set one radio band per file. The example's
915 value identifies a price variant only. The last header field is the
SHA-256 of the exact ledger bytes, printed as `sourceSha256` by the first
command without the worksheet. Recheck the workload before changing it.

1. Enter `split-aluminum` or `direct-aluminum` first, then `s500-aluminum`.
   Use the same full-size controller, GPS, power module and regional radio.
   Enter the full repeat price in US cents before the following charges.
2. Add freight across all sellers, tax and duty, and extra mounting parts
   once per aircraft. [Holybro's shipping policy](https://holybro.com/policies/shipping-policy)
   describes delivery at place. Get destination charges separately.
   Enter explicit zeros only for known zero charges or labeled scenarios.
   Leave unknowns blank to prevent a result.
3. Enter one-time assembly minutes and additional crew minutes per attempt
   beyond the base ledger. Count each expense only once. Each time input
   accepts 0 to 1440 whole minutes. Do not include the assembly again on
   every trip. The optional crew audit still describes the original ledger.

**Worked example with fictional charges.** The December 21 price check
matched both repeat prices. Both builds assume $25 freight and zero tax
and duty. The X500 takes one hour to assemble. The S500 adds a $40 mount,
a second assembly hour and eight extra minutes on each attempt at $24/hour.

| One repeat aircraft | X500 | S500 |
| --- | ---: | ---: |
| Installed | $1,483.35 | $1,426.36 |
| First season including purchase | $1,947.35 | $1,906.36 |
| Four seasons including purchase | $3,339.35 | $3,346.36 |
| Extra cost over the $3,328 service forecast | $11.35 | $18.36 |

Read `airframes` separately from the unchanged base report. Eight minutes
cost $64 across all attempts and leave `s500SavingsCents` at -701.
Change only the last field to 7 and the S500 saves $0.99. The remaining
whole minutes are zero. A null allowance means the S500 already costs
more or labour is free. The comparison uses exact fractional labour costs
before rounding displayed cents. A tie gives a null `lowerCostAirframe`.
This ranking excludes service, which costs less in both examples.

## Price and battery cross-check

On December 21, 2026 UTC the [Holybro variant feed](https://holybro.com/products/px4-development-kit-x500-v2.js)
marked both $609 6C kits (30188 and 30189) and both $769 6X kits
(30199 and 30200) unavailable. [Premium-Modellbau in Germany](https://www.premium-modellbau.de/holybro-px4-development-kit-x500-v2-433mhz-m10-gps-pixhawk-6c-30188)
quoted about two weeks and €1,149.90 including VAT, down from €1,199.90.
The title specifies 30188 (433 MHz, 6C/M10), but the description lists
three ICM-45686 sensors. Holybro associates that combination with
[6X Rev 8](https://docs.holybro.com/autopilot/pixhawk-6x/technical-specification).
Neither [6C sensor pair](https://docs.holybro.com/autopilot/pixhawk-6c/technical-specification)
matches it. Exclude this offer from confirmed configurations until the seller
identifies the actual board, IMUs and power module in writing.

On December 14, 2026 Pacific time [Baltic Drones](https://balticdrones.lt/products/fpv-kit-holybro-x500-v2-kit-pixhawk-6c-pm02-m10-gps-433mhz-radio)
had checkout disabled. [RC Innovations](https://rc-innovations.es/shop/30188-holybro-kit-de-desarrollo-px4-x500-v2-6c-m10-433mhz-20426)
displayed €767.99 for 30188 with conflicting variant information. Neither
is confirmed shippable. [NewBeeDrone](https://newbeedrone.com/products/holybro-x500-v2-full-kit-pixhawk-6c915mhz-telemetry-radio)
showed $999.99 for the 915 MHz version with conflicting stock text. Confirm local
radio requirements, delivered cost and exact stock before buying. No Black Friday
offer was verified on the recommended kit. Wait for affordable stock unless the
development timetable justifies the premium.

A [conventional 4S 5,000 mAh LiPo example](https://amewi.com/LiPo-Akku-4S-148V-5000mAh-XT60)
lists 14.8 V nominal, 74 Wh, 434 g and 140 by 45 by 35 mm. This illustrates
the energy and mass calculation only. Tray fit and actual usable energy are untested.
The 150 Wh crosshatch example exceeds the nominal energy of this single pack.
Use the [pack comparison](farm-companion.md#compare-pack-inventory) before
estimating fleet economics. Start with one aircraft and one pack for measurement.
The planning examples do not justify a bulk battery purchase.
