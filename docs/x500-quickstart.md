# Holybro X500 v2 + Raspberry Pi 5 Quick Start

Get your **Holybro X500 v2 (Pixhawk 6C or 6X + M10 GPS)**, **Raspberry Pi 5 (8 GB)**, and **Pi AI Camera (IMX500)** working together in minutes.

**Safety boundary:** Keep propellers removed for every step on this page. Physical telemetry in Drone is strictly receive-only; no command here arms motors, changes flight modes, flashes firmware or sends flight commands.

## 1. One-command Raspberry Pi 5 setup

Boot your Pi 5 on **Raspberry Pi OS Lite 64-bit** with the official 27 W USB-C supply and Active Cooler installed, clone this repository as a regular (non-root) user, and run:

```sh
./scripts/setup-pi5.sh
```

What this does automatically:

1. Installs `ca-certificates`, `git`, `curl`, `unzip`, `usbutils`, `imx500-all`, `python3-picamera2` and `python3-opencv`.
2. Adds your user to `dialout` (Pixhawk USB serial) and `video` (`vcgencmd` power/thermal checks and camera).
3. Installs Bun 1.4.4 (pinned in `package.json`, verified against embedded SHA-256 digests if missing or mismatched) and runs `bun install --frozen-lockfile`.
4. Installs `/etc/udev/rules.d/99-drone-pixhawk.rules` from `./buddy x500:setup --print-udev` so Linux `ModemManager` never probes or locks your Pixhawk `/dev/ttyACM*` port.
5. Creates `.env` with `0600` permissions, generates `APP_KEY` and a 64-character `DRONE_CAMERA_TOKEN`, and runs the hardware readiness doctor.

Reboot once after the first install so IMX500 firmware and your new `dialout`/`video` groups take effect:

```sh
sudo reboot
```

Preview without changing your system using `./scripts/setup-pi5.sh --dry-run`. Optional flags: `--skip-apt`, `--no-udev`, `--disable-modemmanager` and `--install-service` (opt-in user systemd unit). On a macOS or Linux development laptop, run `./buddy x500:setup` instead.

## 2. Verify Pi 5 power, thermals, camera and USB

Run one command anytime to verify everything on your Pi 5:

```sh
./buddy x500:doctor
```

`x500:doctor` checks:

- Bun runtime version and non-root user status
- `.env` keys (`APP_KEY`, `DRONE_CAMERA_TOKEN`) and `0600` private permissions
- Pi 5 model, available RAM and CMA memory
- Pi 5 boot power delivery (5 V / 5 A USB-C PD vs 3 A or 5 V GPIO regulator rail)
- Live `EXT5V_V` rail voltage, SoC temperature and throttling flags via `vcgencmd`
- Pi AI Camera OS packages, IMX500 SSD MobileNet model SHA-256 and `rpicam-hello --list-cameras`
- `dialout` group, `ModemManager` conflicts, and connected Pixhawk 6C (`3185:0038`) or 6X (`3185:0035`) USB serial devices

Pass `--json` for machine-readable output.

## 3. Configure Pixhawk 6C or 6X in QGroundControl

With propellers removed, connect Pixhawk to QGroundControl and print the exact parameter reference:

```sh
./buddy x500:check --params-reference --pm02
# For Pixhawk 6X:
./buddy x500:check --params-reference --controller pixhawk-6x
```

Key parameters required for receive-only Pi 5 telemetry and independent RC authority:

| Parameter | Value | Why |
| --- | ---: | --- |
| `SYS_AUTOSTART` | `4019` | Holybro X500 v2 quadrotor airframe defaults |
| `MAV_SYS_ID` / `MAV_COMP_ID` | `1` / `1` | Expected autopilot identity |
| `MAV_TYPE` | `2` | Quadrotor (Drone rejects generic type 0) |
| `SYS_USB_AUTO` | `2` | Start MAVLink on USB immediately without waiting for host bytes |
| `USB_MAV_MODE` | `2` | Onboard stream profile (`LOCAL_POSITION_NED`, `SYS_STATUS`, `HEARTBEAT`) |
| `COM_RC_IN_MODE` | `0` | Independent RC-only pilot authority |
| `COM_RC_LOSS_T` | `0.5` | RC link loss detection time (s) |
| `COM_FAIL_ACT_T` | `5.0` | Failsafe action delay reference (s) |
| `COM_RCL_EXCEPT` | `0` | No silent RC-loss mode exceptions |
| `NAV_RCL_ACT` | `2` | Return on RC loss (verify for your field site) |

**Pixhawk 6C vs 6X receiver note:**

- **Pixhawk 6C (FMUv6C, USB `3185:0038`):** Stock PX4 v1.18.0 omits the CRSF driver. Use an **SBUS** receiver on `RC IN` (for example RadioMaster ER6 set to SBUS output). Power module is analog **PM02 V3** on `POWER1` with a **4S** LiPo (never 6S on stock 20 A ESCs).
- **Pixhawk 6X (FMUv6X, USB `3185:0035`):** Includes the CRSF driver (`RC_CRSF_PRT_CFG`, `RC_CRSF_TEL_EN`) and supports SBUS on `RC IN`. Confirm whether your kit shipped PM02D or PM02D-HV.

After saving parameters and rebooting Pixhawk, export `vehicle.params` from QGroundControl and verify it in one step:

```sh
./buddy x500:check /path/to/vehicle.params --pm02
```

You can also pass a whole folder of exported bench files (`*.params`, `sensors_status_imu*.csv`, `sensor_mag*.csv`, `battery_status*.csv`, `vehicle_local_position*.csv`, `installed-mass*.csv`) to `./buddy x500:check /path/to/bench-folder --pm02` to run every X500 hardware check together with plain-English fixes. To extract all five CSV topics from a private `.ulg` flight or bench log in one step:

```sh
./scripts/extract-x500-ulog.sh /private/bench.ulg /tmp/bench-csvs --pm02
```

## 4. Test the Pi AI Camera, weight budget and bench snapshot

Before mounting or flying, verify the camera pipeline, weight/power budget, and record a private bench report:

```sh
./buddy x500:camera-test                         # verify packages, model SHA-256, sensor + replay pipeline
./buddy x500:camera-test --live --output /tmp/pi-still # optional: capture 1 live IMX500 still on Pi 5
./buddy x500:budget                              # check AUW, thrust margin, PM02 30 A lead & hover estimate
./buddy x500:check --init-mass-sheet /tmp/installed-mass.csv # create starter weighing worksheet
./buddy x500:bench --output /tmp/x500-bench-1    # save doctor + safety smoke + BENCH-REPORT.md
```

On the Pi 5 with Pixhawk connected over USB, add `--telemetry-seconds 15` to `x500:bench` to include a receive-only `serial-receipt.json` automatically.

If `./buddy x500:check vehicle.params --pm02` finds mismatched QGroundControl parameters, generate a minimal review patch (never auto-flashed):

```sh
./buddy x500:check vehicle.params --pm02 --print-fix-params
```

## 5. Watch live receive-only Pixhawk telemetry

Plug a USB data cable from Pixhawk into your Raspberry Pi 5 (only one Pixhawk connected at a time, propellers removed) and run:

```sh
./buddy x500:watch
```

`x500:watch` automatically finds your single connected Pixhawk 6C or 6X, refuses to guess if two boards share USB serial `0`, opens the port strictly read-only, and prints a live status line every second alongside PX4 vehicle messages (`STATUSTEXT`). On an indoor desk before GPS lock, it reports `BENCH LIVE` as soon as matching heartbeats arrive so you do not have to wait for EKF position. If zero heartbeats arrive, it tells you why (for example `SYS_USB_AUTO=1` waiting for host bytes or `MAV_TYPE=0`).

For strict JSON receipts with rate statistics, use `./buddy telemetry:receive px4 --serial /dev/serial/by-id/YOUR_CONTROLLER --summary`.

## 6. Open the `/setup` and `/camera` web workspaces

Start the Stacks workspace on your Pi 5:

```sh
./buddy dev
```

When running headless over SSH on Raspberry Pi OS Lite, forward both local ports from your laptop:

```sh
ssh -L 3000:127.0.0.1:3000 -L 3008:127.0.0.1:3008 pi@raspberrypi.local
```

Then open `http://localhost:3000/setup` and `http://localhost:3000/camera` on your laptop.

- Open `/setup` for live host readiness (served read-only from [`GET /api/x500/readiness`](api.md#read-only-http-api) with secrets, paths and serial IDs scrubbed), the interactive 5-step bring-up checklist, Pixhawk 6C/6X parameter tables, local browser `.params` + review-patch checker, weight/power/endurance estimator, serial receipt analyzer, wiring safety table, and US vs Germany/EU radio and compliance checklists (`./buddy x500:setup --region us` or `--region eu-de`).
- Open `/camera`, enter `DRONE_CAMERA_TOKEN` from your `.env` file, and test **Start replay** or **Start Pi AI Camera** for explicit person selection.

If you want Drone to start as an opt-in user service on the Pi 5, generate and review the systemd unit first:

```sh
./buddy x500:setup --print-service
```

## Common Pi 5 + X500 troubleshooting

| Symptom | Likely cause | Fix |
| --- | --- | --- |
| `0 bytes received` in `x500:watch` | `SYS_USB_AUTO=1` (PX4 waits for host bytes) or charge-only USB cable | Set `SYS_USB_AUTO=2` in QGroundControl, reboot Pixhawk, and use a USB data cable |
| `Permission denied` opening `/dev/ttyACM0` | User is not in `dialout` group | Run `sudo usermod -aG dialout $USER`, then log out and back in |
| Port busy or 10-second lag on plug-in | `ModemManager` probing CDC-ACM | Run `./scripts/setup-pi5.sh` or install the udev rule from `./buddy x500:setup --print-udev` |
| Generic vehicle type 0 warning | Airframe not applied after flashing PX4 | Select Holybro X500 v2 (`SYS_AUTOSTART=4019`) in QGroundControl and reboot |
| `x500:doctor` flags 3000 mA power | Using 3 A USB-C brick or 5 V GPIO Pololu regulator without PD | Use the official 27 W 5 V/5 A supply on the bench; on a 5 V GPIO regulator, measure `EXT5V_V` under full load |
| `vcgencmd` unavailable in `x500:doctor` | User is not in `video` group | Run `sudo usermod -aG video $USER`, then log out and back in |
| No IMX500 camera detected | Missing `imx500-all`, no reboot, or unseated 15-to-22-pin CSI cable | Power off Pi 5, reseat camera ribbon, run `sudo apt install -y imx500-all && sudo reboot` |
| Two Pixhawks plugged in at once | Both 6C/6X boards report USB serial `0` | Unplug the extra controller or pass an explicit verified `--serial` path |

For deeper bench qualification, power-path limits and hardware shopping notes, see [x500-buying-guide.md](x500-buying-guide.md) (US & Germany/EU shop links + Holybro partner inquiry), [hardware.md](hardware.md), [raspberry-pi.md](raspberry-pi.md) and [camera-tracking.md](camera-tracking.md).
