export interface SerialReceiptReview {
  readonly kind: 'x500-serial-receipt-review-v1'
  readonly verdict: 'healthy' | 'degraded' | 'no-telemetry' | 'failed'
  readonly driver: string
  readonly baud: number | null
  readonly reason: string
  readonly durationSeconds: number
  readonly settingsRestored: boolean | null
  readonly ratesHz: {
    readonly heartbeat: number | null
    readonly sysStatus: number | null
    readonly knownBattery: number | null
    readonly localPositionNed: number | null
  }
  readonly counts: {
    readonly bytes: number
    readonly decodedFrames: number
    readonly heartbeats: number
    readonly knownBatteries: number
    readonly unknownBatteries: number
    readonly positions: number
  }
  readonly freshness: {
    readonly overallPercent: number
    readonly afterStartupPercent: number | null
    readonly recoveredGaps: number
    readonly longestGapMs: number
    readonly maxLagGrowthMs: number | null
  }
  readonly findings: readonly { readonly severity: 'ok' | 'warn' | 'fail', readonly message: string, readonly action?: string }[]
  readonly physicalFlightEnabled: false
}

function asRecord(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new TypeError('Expected serial-receipt-v1 JSON object')
  return value as Record<string, unknown>
}

function nonNegNum(value: unknown, fallback = 0): number {
  if (value === undefined || value === null) return fallback
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new TypeError('Expected non-negative finite number in serial receipt')
  return value
}

function nullableNonNegNum(value: unknown): number | null {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw new TypeError('Expected non-negative finite number in serial receipt')
  return value
}

function nullableNum(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

/** Extract the final serial-receipt-v1 JSON object from raw JSON or JSONL output (e.g. telemetry:receive --summary). */
export function parseSerialReceiptText(text: string): Record<string, unknown> {
  if (typeof text !== 'string' || text.length > 2 * 1024 * 1024) throw new RangeError('Serial receipt exceeds 2 MiB')
  const normalized = text.startsWith('\uFEFF') ? text.slice(1) : text
  const lines = normalized.trim().split(/\r?\n/).map(l => l.trim()).filter(Boolean)
  for (let i = lines.length - 1; i >= 0; i--) {
    try {
      const parsed = JSON.parse(lines[i]!) as unknown
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && (parsed as Record<string, unknown>).kind === 'serial-receipt-v1') {
        return parsed as Record<string, unknown>
      }
    }
    catch { /* continue scanning lines */ }
  }
  const whole = asRecord(JSON.parse(normalized))
  if (whole.kind !== 'serial-receipt-v1') throw new TypeError('Expected kind "serial-receipt-v1"')
  return whole
}

/** Browser-safe plain-English analyzer for Drone serial-receipt-v1 summaries. */
export function reviewSerialReceipt(input: string | Record<string, unknown>): SerialReceiptReview {
  const raw = typeof input === 'string' ? parseSerialReceiptText(input) : asRecord(input)
  if (raw.kind !== 'serial-receipt-v1') throw new TypeError('Expected kind "serial-receipt-v1"')

  const driver = typeof raw.driver === 'string' ? raw.driver : 'unknown'
  const reason = typeof raw.reason === 'string' ? raw.reason : 'unknown'
  const baud = nullableNonNegNum(raw.baud)
  const durationMs = nonNegNum(raw.durationMs, 0)
  const settingsRestored = typeof raw.settingsRestored === 'boolean' ? raw.settingsRestored : null

  const inputObj = raw.input && typeof raw.input === 'object' ? raw.input as Record<string, unknown> : {}
  const hb = raw.heartbeat && typeof raw.heartbeat === 'object' ? raw.heartbeat as Record<string, unknown> : {}
  const sys = raw.sysStatus && typeof raw.sysStatus === 'object' ? raw.sysStatus as Record<string, unknown> : {}
  const knownBatt = raw.knownBattery && typeof raw.knownBattery === 'object' ? raw.knownBattery as Record<string, unknown> : {}
  const pos = raw.localPositionNed && typeof raw.localPositionNed === 'object' ? raw.localPositionNed as Record<string, unknown> : {}
  const jf = raw.jointFreshness && typeof raw.jointFreshness === 'object' ? raw.jointFreshness as Record<string, unknown> : {}
  const pt = raw.positionTiming && typeof raw.positionTiming === 'object' ? raw.positionTiming as Record<string, unknown> : {}
  const skippedObj = raw.skipped && typeof raw.skipped === 'object' ? raw.skipped as Record<string, unknown> : {}

  const bytes = nonNegNum(inputObj.bytes)
  const decodedFrames = nonNegNum(inputObj.decodedFrames)
  const heartbeats = nonNegNum(hb.count)
  const knownBatteries = nonNegNum(knownBatt.count)
  const unknownBatteries = nonNegNum(raw.unknownBatteryCount)
  const positions = nonNegNum(pos.count)

  const windowMs = nonNegNum(jf.windowMs, 1000)
  const freshMs = nonNegNum(jf.freshMs)
  const firstFreshMs = nullableNonNegNum(jf.firstFreshMs)
  const terminalGapMs = nullableNonNegNum(jf.terminalGapMs)
  const recoveredGaps = nonNegNum(jf.recoveredGaps)
  const longestGapMs = nonNegNum(jf.longestRecoveredGapMs)
  const maxLagGrowthMs = nullableNum(pt.maxLagGrowthMs)

  if (durationMs > 0 && (freshMs > durationMs + 1 || (firstFreshMs !== null && firstFreshMs > durationMs + 1))) {
    throw new Error('Serial receipt joint freshness timing exceeds session duration')
  }

  const clampPercent = (value: number) => Math.min(100, Math.max(0, Number(value.toFixed(1))))
  const overallPercent = durationMs > 0 ? clampPercent((freshMs / durationMs) * 100) : 0
  const postStartupMs = firstFreshMs !== null && durationMs > firstFreshMs ? durationMs - firstFreshMs : 0
  const afterStartupPercent = postStartupMs > 0 ? clampPercent((freshMs / postStartupMs) * 100) : null

  const findings: { severity: 'ok' | 'warn' | 'fail', message: string, action?: string }[] = []

  if (reason !== 'stopped') {
    findings.push({
      severity: 'fail',
      message: `Session terminated early with reason "${reason}".`,
      action: reason === 'heartbeat-expired'
        ? 'Heartbeat gap exceeded 1,500 ms. Check USB cable seating, baud rate, or controller power.'
        : reason === 'profile-changed'
          ? 'Vehicle type or autopilot ID changed mid-session. Keep one configured aircraft connected.'
          : 'Inspect cable connection, ModemManager status, and controller boot state before retrying.',
    })
  }
  if (settingsRestored === false) {
    findings.push({
      severity: 'warn',
      message: 'Original tty settings could not be read back after closing (common if USB was unplugged mid-session).',
    })
  }

  if (heartbeats === 0) {
    if (bytes === 0) {
      findings.push({
        severity: 'fail',
        message: 'Zero bytes received from the serial port.',
        action: 'Verify USB data cable (not charge-only), confirm Pixhawk is powered, and set SYS_USB_AUTO = 2 in QGroundControl.',
      })
    }
    else if (nonNegNum(inputObj.genericVehicleHeartbeats) > 0) {
      findings.push({
        severity: 'fail',
        message: `Received ${nonNegNum(inputObj.genericVehicleHeartbeats)} generic vehicle type (0) heartbeats.`,
        action: 'Apply Holybro X500 v2 airframe (SYS_AUTOSTART = 4019) in QGroundControl and reboot so MAV_TYPE reports 2 (quadrotor).',
      })
    }
    else if (nonNegNum(inputObj.otherVehicleHeartbeats) > 0) {
      findings.push({
        severity: 'fail',
        message: `Received ${nonNegNum(inputObj.otherVehicleHeartbeats)} heartbeats from a non-quadrotor MAV_TYPE.`,
        action: 'Apply Holybro X500 v2 airframe (SYS_AUTOSTART = 4019) in QGroundControl and reboot so MAV_TYPE reports 2 (quadrotor).',
      })
    }
    else if (nonNegNum(inputObj.otherAutopilotHeartbeats) > 0) {
      findings.push({
        severity: 'fail',
        message: `Received ${nonNegNum(inputObj.otherAutopilotHeartbeats)} heartbeats from a different autopilot stack.`,
        action: `Retry with --driver ${driver === 'px4' ? 'ardupilot' : 'px4'}.`,
      })
    }
    else if (nonNegNum(inputObj.otherSourceHeartbeats) > 0) {
      findings.push({
        severity: 'fail',
        message: `Received ${nonNegNum(inputObj.otherSourceHeartbeats)} heartbeats from another MAVLink system/component ID.`,
        action: 'Verify MAV_SYS_ID = 1 and MAV_COMP_ID = 1 in QGroundControl.',
      })
    }
    else if (decodedFrames === 0) {
      findings.push({
        severity: 'fail',
        message: `Received ${bytes} bytes but decoded 0 valid MAVLink frames.`,
        action: 'Verify --baud rate matches the port (try 115200 or 230400) and confirm ModemManager is disabled.',
      })
    }
    else {
      findings.push({
        severity: 'fail',
        message: `Decoded ${decodedFrames} frames but 0 matching quadrotor heartbeats.`,
        action: 'Check MAV_TYPE = 2 and SYS_AUTOSTART = 4019 in QGroundControl.',
      })
    }
  }
  else {
    findings.push({
      severity: 'ok',
      message: `Received ${heartbeats} matching ${driver.toUpperCase()} heartbeats over ${(durationMs / 1000).toFixed(1)} s.`,
    })
    if (knownBatteries === 0) {
      findings.push({
        severity: 'warn',
        message: unknownBatteries > 0
          ? `SYS_STATUS arrived (${unknownBatteries}x) but battery percentage was unknown (-1).`
          : 'No SYS_STATUS battery messages received.',
        action: 'Connect the PM02 V3 power module on POWER1 (bench power over USB alone reports unknown battery).',
      })
    }
    if (positions === 0) {
      findings.push({
        severity: 'warn',
        message: 'No LOCAL_POSITION_NED estimates received (expected indoors on a bench without GPS lock).',
        action: 'Verify USB_MAV_MODE = 2 (Onboard) in QGroundControl; outdoor GPS lock is needed for local position estimates.',
      })
    }
    if (recoveredGaps > 0) {
      findings.push({
        severity: 'warn',
        message: `${recoveredGaps} joint freshness gap(s) observed (longest ${Math.round(longestGapMs)} ms; ${afterStartupPercent ?? overallPercent}% fresh after startup).`,
        action: baud !== null && baud <= 115200
          ? 'On a UART link (TELEM2), 115200 baud can saturate on PX4 Onboard streams; test 230400 or 460800 baud.'
          : 'Check USB hub congestion, Pi CPU load, and PX4 stream rates.',
      })
    }
    if (knownBatteries > 0 && positions > 0 && (firstFreshMs === null || freshMs === 0)) {
      findings.push({
        severity: 'warn',
        message: 'Heartbeats, battery and local position arrived, but never overlapped inside the joint freshness window (0% jointly fresh).',
        action: 'Check PX4 stream rates (USB_MAV_MODE = 2) and serial link latency so all three messages stay within 1,000 ms of each other.',
      })
    }
    else if (knownBatteries > 0 && positions > 0 && firstFreshMs !== null && firstFreshMs > windowMs * 3 && overallPercent < 80) {
      findings.push({
        severity: 'warn',
        message: `Joint telemetry freshness took ${Math.round(firstFreshMs)} ms to establish (${overallPercent}% overall fresh).`,
        action: 'Check startup stream cadence and GPS/battery acquisition latency before relying on the link.',
      })
    }
    if (terminalGapMs !== null && terminalGapMs > windowMs) {
      findings.push({
        severity: 'warn',
        message: `Joint telemetry freshness dropped permanently for the final ${Math.round(terminalGapMs)} ms of the session.`,
        action: 'Inspect cable stability, power module continuity and EKF local position lock before flight.',
      })
    }
    else if (afterStartupPercent !== null && afterStartupPercent < 95 && recoveredGaps === 0) {
      findings.push({
        severity: 'warn',
        message: `Post-startup joint freshness was ${afterStartupPercent}% (below 95%).`,
        action: 'Verify serial throughput and PX4 telemetry rates.',
      })
    }
    const skippedFaults: string[] = []
    if (nonNegNum(skippedObj.nonFinitePositionOrVelocity) > 0) skippedFaults.push(`nonFinitePositionOrVelocity=${nonNegNum(skippedObj.nonFinitePositionOrVelocity)}`)
    if (nonNegNum(skippedObj.invalidBattery) > 0) skippedFaults.push(`invalidBattery=${nonNegNum(skippedObj.invalidBattery)}`)
    if (nonNegNum(skippedObj.regressedOrAmbiguousBootTime) > 0) skippedFaults.push(`regressedOrAmbiguousBootTime=${nonNegNum(skippedObj.regressedOrAmbiguousBootTime)}`)
    if (skippedFaults.length > 0) {
      findings.push({
        severity: 'warn',
        message: `Skipped malformed or regressed telemetry frames (${skippedFaults.join(', ')}).`,
        action: 'Inspect autopilot firmware logs, EKF health and USB serial integrity.',
      })
    }
    if (maxLagGrowthMs !== null && maxLagGrowthMs > 250) {
      findings.push({
        severity: 'warn',
        message: `Position packets showed ${Math.round(maxLagGrowthMs)} ms relative lag growth (possible buffering burst).`,
        action: 'Inspect serial throughput and keep the Pi 5 directly connected to Pixhawk without unpowered hubs.',
      })
    }
  }

  const hasFail = findings.some(f => f.severity === 'fail')
  const hasWarn = findings.some(f => f.severity === 'warn')
  const verdict: SerialReceiptReview['verdict'] = heartbeats === 0
    ? (reason !== 'stopped' ? 'failed' : 'no-telemetry')
    : hasFail
      ? 'failed'
      : hasWarn
        ? 'degraded'
        : 'healthy'

  return {
    kind: 'x500-serial-receipt-review-v1',
    verdict,
    driver,
    baud,
    reason,
    durationSeconds: Number((durationMs / 1000).toFixed(2)),
    settingsRestored,
    ratesHz: {
      heartbeat: nullableNum(hb.meanHz),
      sysStatus: nullableNum(sys.meanHz),
      knownBattery: nullableNum(knownBatt.meanHz),
      localPositionNed: nullableNum(pos.meanHz),
    },
    counts: {
      bytes,
      decodedFrames,
      heartbeats,
      knownBatteries,
      unknownBatteries,
      positions,
    },
    freshness: {
      overallPercent,
      afterStartupPercent,
      recoveredGaps,
      longestGapMs: Math.round(longestGapMs),
      maxLagGrowthMs: maxLagGrowthMs === null ? null : Math.round(maxLagGrowthMs),
    },
    findings,
    physicalFlightEnabled: false,
  }
}
