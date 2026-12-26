import type { SerialTelemetryReader } from '../serial'
import type { Telemetry } from '../types'

export type LiveStatus = ReturnType<SerialTelemetryReader['liveStatus']>

export function formatTelemetryLine(sample: Telemetry, nowMs: number, live?: LiveStatus): string {
  const armed = sample.armed ? 'ARMED' : 'DISARMED'
  const battery = sample.batteryPercent >= 0 ? `${sample.batteryPercent}%` : 'n/a'
  const pos = `N=${sample.position.north.toFixed(2)}m E=${sample.position.east.toFixed(2)}m D=${sample.position.down.toFixed(2)}m`
  const speed = Math.hypot(sample.velocity.north, sample.velocity.east, sample.velocity.down).toFixed(2)

  if (live) {
    if (live.heartbeats === 0) {
      if (live.genericVehicleHeartbeats > 0) return `[MISMATCH] generic vehicle type 0 (${live.genericVehicleHeartbeats}x) | set SYS_AUTOSTART=4019 in QGC and reboot`
      if (live.otherVehicleHeartbeats > 0) return `[MISMATCH] non-quadrotor MAV_TYPE (${live.otherVehicleHeartbeats}x) | set MAV_TYPE=2 / SYS_AUTOSTART=4019 in QGC`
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

export function explainOpenError(error: unknown): string {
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
