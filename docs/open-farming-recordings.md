# Send flight recordings to Open Farming

[Open Farming](https://openfarm.ing) plays a flight back on the map with the pictures the
onboard camera took. These commands record a flight on the companion computer and send it
once there is a connection. They read telemetry and camera, send the vehicle nothing and
fly nothing.

## Connect the drone once

```sh
./buddy openfarming:connect ~/openfarming.key --serial SN-000123 --model "Survey quad" --payload multispectral --battery 80
```

The first run makes a private key for this drone in the file you name and prints a setup
code of eight characters. Enter the code under **Drone** in the dashboard, then repeat the
command with `--code` and the same code. It prints `Connected` and exits 0. Until then it
exits 2. Pass `--code` on the first run when a code is already printed on the drone.

Whoever has the key file can speak as this drone. Keep it on the drone. The command
reports the drone as in maintenance, so Open Farming never hands it a flight.

## Record a flight

```sh
./buddy openfarming:record 1234 ~/recordings --serial /dev/serial/by-id/YOUR_CONTROLLER --origin=48.137,11.575
```

`1234` is the number of the flight in Open Farming. `--origin` is the latitude and
longitude where the controller's local position is zero. Use `--port` instead of
`--serial` when a local router owns the port, `--driver ardupilot` for ArduPilot and
`--no-camera` to record the track alone. The camera is the
[Pi AI Camera](camera-tracking.md).

Recording starts when the vehicle is armed and ends when it is disarmed, when telemetry
is silent for a minute, or on Ctrl+C. It keeps:

- one position a second, with height above the origin and battery
- a picture every five seconds, from 1.5 m above the origin up. On a flight longer than
  about 20 minutes it keeps every second picture and doubles the interval, so that at most
  240 pictures cover the whole flight

Everything is written as it happens, readable by your account only. Each position is pushed to
the disk itself, so after a power cut the recording holds the track up to about the last second. A camera that fails costs the pictures
and not the track, and the command then exits 2.

Positions are the ones the controller reported. The receive-only link does not qualify
them, so use a recording to look back at a flight, not as a measurement.

## Send what is waiting

```sh
./buddy openfarming:send ~/openfarming.key ~/recordings
```

Run it whenever the drone may have a connection, for example from a timer. It sends the
oldest flight first and deletes each one after it arrived. A lost connection stops it and
the next run continues with the next picture. The output is one JSON record:

| Field | Meaning |
|---|---|
| `sent` | Flights that arrived and were deleted here |
| `waiting` | Flights kept for the next run, including one still being recorded |
| `dropped` | Flights Open Farming refused, or did not know for seven days |
| `pictures` | Pictures that arrived in this run |
| `stopped` | Why it ended early, or `null` |

It exits 0 when nothing is left, 2 when something waits and 1 when it could not start. At
most 20 flights wait. A new recording then replaces the oldest.

Pictures can show people. Open Farming deletes them after 60 days, and the farmer can
delete those of a flight earlier.

## What has been checked

The tests record from a loopback MAVLink link and send to a local HTTP server that fails
in each of the ways above. A recording was also sent to a local copy of Open Farming and
played back there. No physical flight has been recorded with it yet.
