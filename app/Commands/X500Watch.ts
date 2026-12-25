import { setTimeout as delay } from 'node:timers/promises'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import type { AutopilotDriverId } from '../../resources/functions/drone/drivers/profiles'
import type { SerialTelemetryReader } from '../../resources/functions/drone/serial'
import { openSerialTelemetry } from '../../resources/functions/drone/serial'
import type { Telemetry } from '../../resources/functions/drone/types'
import type { AutopilotAdapter } from '../../resources/functions/drone/udp'
import { createUdpAdapter } from '../../resources/functions/drone/udp'
import { discoverSerialControllers } from '../../resources/functions/drone/x500/usb'

type LiveStatus = ReturnType<SerialTelemetryReader['liveStatus']>

function formatTelemetryLine(sample: Telemetry, nowMs: number, live?: LiveStatus): string {
  const armed = sample.armed ? 'ARMED' : 'DISARMED'
  const battery = sample.batteryPercent >= 0 ? `${sample.batteryPercent}%` : 'n/a'
  const pos = `N=${sample.position.north.toFixed(2)}m E=${sample.position.east.toFixed(2)}m D=${sample.position.down.toFixed(2)}m`
  const speed = Math.hypot(sample.velocity.north, sample.velocity.east, sample.velocity.down).toFixed(2)

  if (live) {
    if (live.heartbeats === 0) {
      if (live.genericVehicleHeartbeats > 0) return `[MISMATCH] generic vehicle type 0 (${live.genericVehicleHeartbeats}x) | set SYS_AUTOSTART=4019 in QGC and reboot`
      if (live.otherAutopilotHeartbeats > 0) return `[MISMATCH] other autopilot firmware (${live.otherAutopilotHeartbeats}x) | retry with --driver ardupilot or --driver px4`
      if (live.otherSourceHeartbeats > 0) return `[MISMATCH] other MAVLink sys/comp ID (${live.otherSourceHeartbeats}x) | expected MAV_SYS_ID=1, MAV_COMP_ID=1`
      if (live.bytes > 0 && live.decodedFrames === 0) return `[WAITING] ${live.bytes} bytes, 0 decoded frames | check --baud or disable ModemManager`
      return `[WAITING] ${live.bytes} bytes received, 0 heartbeats | check USB data cable and SYS_USB_AUTO=2`
    }
    const hbFresh = live.heartbeatAgeMs !== null && live.heartbeatAgeMs <= 1000
    const allFresh = Number.isFinite(sample.receivedAtMs) && nowMs - sample.receivedAtMs <= 1000
    const tag = allFresh ? 'LIVE' : hbFresh ? 'BENCH LIVE' : 'STALE'
    const posText = live.positions > 0 ? `${pos} v=${speed}m/s` : 'pos=waiting (indoors/no EKF lock)'
    const battText = live.knownBatteries > 0 ? battery : live.batteries > 0 ? 'n/a (USB/no pack)' : 'waiting'
    const hbAge = live.heartbeatAgeMs === null ? 'n/a' : `${live.heartbeatAgeMs}ms`
    return `[${tag}] ${armed} | mode=${sample.mode} | batt=${battText} | ${posText} | HB=${live.heartbeats} (${hbAge})`
  }

  const ageMs = Number.isFinite(sample.receivedAtMs) ? Math.max(0, Math.round(nowMs - sample.receivedAtMs)) : null
  const link = ageMs === null ? 'WAITING' : ageMs <= 1000 ? 'LIVE' : 'STALE'
  const ageText = ageMs === null ? 'no complete sample yet' : `age=${ageMs}ms`
  return `[${link}] ${armed} | mode=${sample.mode} | batt=${battery} | ${pos} | v=${speed}m/s | ${ageText}`
}

function explainOpenError(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | undefined)?.code
  const message = error instanceof Error ? error.message : String(error)
  if (code === 'EACCES' || /permission denied/i.test(message)) {
    return `${message}\nFix: Add your user to the dialout group (sudo usermod -aG dialout $USER), then log out and back in.`
  }
  if (code === 'ENOENT') {
    return `${message}\nFix: Confirm the Pixhawk USB cable is plugged in and run ./buddy x500:doctor to see detected ports.`
  }
  if (code === 'EBUSY') {
    return `${message}\nFix: Close QGroundControl/MAVProxy or disable ModemManager on this port (./buddy x500:setup --print-udev).`
  }
  return message
}

export default defineCommand({
  name: 'x500:watch',
  description: 'Auto-detect a single Pixhawk USB controller (or use --serial/--port) and show live receive-only telemetry',
  options: {
    '--driver <name>': 'Autopilot driver: px4 or ardupilot (auto-selected from detected USB controller when omitted)',
    '--serial <device>': 'Explicit Linux serial device under /dev (required if multiple controllers are plugged in)',
    '--baud <rate>': { description: 'Serial baud rate (57600, 115200, 230400, 460800, 921600)', default: '115200' },
    '--port <port>': 'Listen on local loopback UDP port instead of serial (e.g. 14551)',
    '--json': 'Print raw JSON telemetry lines instead of the human-readable summary',
  },
  async handle(options) {
    const stop = new AbortController()
    let adapter: AutopilotAdapter | SerialTelemetryReader | undefined
    const interrupt = () => { stop.abort() }
    try {
      let driver: AutopilotDriverId | undefined = options.driver as AutopilotDriverId | undefined
      if (driver !== undefined && driver !== 'px4' && driver !== 'ardupilot') {
        throw new TypeError('Select --driver px4 or ardupilot')
      }
      if (options.serial !== undefined && options.port !== undefined) {
        throw new TypeError('Select either --serial or --port, not both')
      }

      let serialPath = options.serial
      let detectedLabel: string | null = null

      if (options.port === undefined && serialPath === undefined) {
        const discovery = discoverSerialControllers()
        if (!discovery.supported) {
          throw new Error('Direct USB serial telemetry requires Linux (run this on your Raspberry Pi 5, or pass --port 14551 for local loopback UDP).')
        }
        for (const warning of discovery.warnings) await printErrorAsyncSafe(`Warning: ${warning}`)
        if (discovery.ambiguous) {
          throw new Error('Multiple flight controllers detected. Unplug extra controllers or pass an explicit --serial /dev/... path after verifying the cable.')
        }
        if (!discovery.uniqueController) {
          throw new Error('No Pixhawk 6C/6X or ArduPilot USB controller found. Plug in your controller (props removed) and run ./buddy x500:doctor.')
        }
        if (!discovery.uniqueController.readable) {
          throw new Error(`Controller ${discovery.uniqueController.devPath} is not readable. Run: sudo usermod -aG dialout $USER (then log out and back in).`)
        }
        serialPath = discovery.uniqueController.preferredPath
        detectedLabel = discovery.uniqueController.recognized?.label ?? null
        driver ??= discovery.uniqueController.recognized?.suggestedDriver ?? 'px4'
      }

      driver ??= 'px4'
      const baud = Number(options.baud ?? '115200')
      if (options.port === undefined && (!/^\d{1,6}$/.test(String(options.baud ?? '115200')) || !Number.isSafeInteger(baud))) {
        throw new TypeError('Invalid serial baud rate')
      }
      if (options.port !== undefined && (!/^\d{1,5}$/.test(String(options.port)) || Number(options.port) > 65535)) {
        throw new TypeError('Invalid loopback UDP port')
      }

      process.once('SIGINT', interrupt)
      process.once('SIGTERM', interrupt)

      adapter = options.port !== undefined
        ? await createUdpAdapter({ kind: 'telemetry-only', driver, listenPort: Number(options.port) })
        : openSerialTelemetry({ device: serialPath!, driver, baud })

      if (stop.signal.aborted) return

      const source = 'device' in adapter ? `${adapter.device} @ ${baud} baud` : `127.0.0.1:${adapter.localPort} (UDP)`
      if (!options.json) {
        await printAsync(`Receive-only ${driver.toUpperCase()} telemetry${detectedLabel ? ` (${detectedLabel})` : ''} on ${source}`)
        await printAsync('No flight commands are ever transmitted. Press Ctrl+C to stop.')
      }

      const { messages, events } = 'device' in adapter ? adapter : adapter.protocol
      let heard = 0
      let noted = 0
      let secondsWaiting = 0
      let printedHint = false

      while (!stop.signal.aborted) {
        await delay(1000, undefined, { signal: stop.signal })
        const sample = adapter.read()
        for (const message of messages(heard)) {
          heard = message.sequence
          if (options.json) await printAsync(JSON.stringify({ kind: 'vehicle-message-v1', ...message }))
          else await printAsync(`  [VEHICLE ${message.severity}] ${message.text}`)
        }
        for (const event of events(noted)) {
          noted = event.arrival
          if (event.severity !== 'protocol') {
            if (options.json) await printAsync(JSON.stringify({ kind: 'vehicle-event-v1', ...event, arguments: event.arguments.toHex() }))
            else await printAsync(`  [EVENT ${event.severity}] id=${event.id}`)
          }
        }
        if (!sample) throw new Error('Telemetry link ended (device disconnected, heartbeat timed out, or vehicle profile changed).')
        if (options.json) {
          await printAsync(JSON.stringify(sample))
        }
        else {
          const live = 'liveStatus' in adapter ? adapter.liveStatus() : undefined
          await printAsync(formatTelemetryLine(sample, performance.now(), live))
          const noHeartbeatYet = live ? live.heartbeats === 0 : !Number.isFinite(sample.receivedAtMs)
          if (noHeartbeatYet) {
            secondsWaiting++
            if (secondsWaiting === 4 && !printedHint) {
              printedHint = true
              await printAsync('  Hint: Still waiting for matching quadrotor heartbeats. On PX4, verify SYS_USB_AUTO=2, USB_MAV_MODE=2 and SYS_AUTOSTART=4019 (./buddy x500:check --params-reference).')
            }
          }
        }
      }
    }
    catch (error) {
      if (stop.signal.aborted && error instanceof Error && error.name === 'AbortError') return
      process.exitCode = 1
      await printErrorAsyncSafe(explainOpenError(error))
    }
    finally {
      try { adapter?.close() }
      catch {
        process.exitCode = 1
        await printErrorAsyncSafe('Unable to restore serial port settings')
      }
      if (!options.json && adapter && 'device' in adapter) {
        try {
          const receipt = adapter.report()
          await printAsync(`Session ended (${receipt.reason}): ${receipt.heartbeat.count} heartbeats, ${receipt.knownBattery.count} battery reports, ${receipt.localPositionNed.count} local positions, ${receipt.input.bytes} bytes received.`)
          if (receipt.heartbeat.count === 0) {
            if (receipt.input.bytes === 0) {
              await printAsync('Diagnosis: 0 bytes received. Check USB data cable, controller power, and set SYS_USB_AUTO=2 in QGroundControl.')
            }
            else if (receipt.input.genericVehicleHeartbeats > 0) {
              await printAsync('Diagnosis: Generic vehicle type 0 received. Select Holybro X500 v2 (SYS_AUTOSTART=4019) in QGroundControl and reboot.')
            }
            else if (receipt.input.otherAutopilotHeartbeats > 0) {
              await printAsync('Diagnosis: Different autopilot firmware detected. Retry with --driver ardupilot or --driver px4.')
            }
            else if (receipt.input.decodedFrames === 0) {
              await printAsync('Diagnosis: Bytes arrived but no MAVLink frames decoded. Check --baud rate and disable ModemManager.')
            }
          }
        }
        catch { /* session never opened */ }
      }
      process.off('SIGINT', interrupt)
      process.off('SIGTERM', interrupt)
    }
  },
})
