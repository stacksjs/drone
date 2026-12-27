const manualSources = [
  'rc-only', 'mavlink-only', 'fallback', 'keep-first', 'disabled',
  'rc-priority-ascending', 'mavlink-priority-ascending', 'rc-priority-descending', 'mavlink-priority-descending',
] as const

export type Px4ManualSource = (typeof manualSources)[number]

export interface Px4Pm02BatteryReview {
  readonly reference: 'PM02 V3 / 4S / 5000 mAh'
  readonly source: number | null
  readonly voltageChannel: number | null
  readonly cells: number | null
  readonly capacityMah: number | null
  readonly voltageDivider: number | null
  readonly ampsPerVolt: number | null
  readonly currentOffsetV: number | null
  readonly idleCurrentOverrideA: number | null
  readonly calibrationVerified: false
  readonly usableEnergyVerified: false
  readonly powerPathVerified: false
}

import { utf8ByteLengthWithin } from '../shared/utf8'

export interface ParsedPx4ParamsReview {
  readonly version: string
  readonly airframe: number
  readonly mode: number
  readonly source: Px4ManualSource
  readonly lossTimeoutSeconds: number
  readonly actionDelaySeconds: number
  readonly lossExceptions: number
  readonly lossAction: number
  readonly concerns: string[]
  readonly usb: {
    readonly autoStart: number | null
    readonly mavlinkMode: number | null
    readonly vehicleType: number | null
    readonly telemetryVerified: false
  }
  readonly battery?: Px4Pm02BatteryReview
}

type Rows = Map<string, { value: string, type: number }>

// Snapshot comparison only. A measured calibration can legitimately differ.
function reviewPm02(rows: Rows, concerns: string[]): Px4Pm02BatteryReview {
  function read(name: string, type: 6 | 9, reference: number) {
    const row = rows.get(name)
    if (!row) {
      concerns.push('missing-' + name)
      return null
    }
    const raw = Number(row.value)
    const value = type === 6 ? raw : Math.fround(raw)
    // A nonzero decimal can underflow to zero before the REAL32 conversion.
    const invalid = type === 6
      ? !/^[+-]?\d{1,10}$/.test(row.value) || raw < -2147483648 || raw > 2147483647
      : !Number.isFinite(value) || (value === 0 && /[1-9]/.test(row.value.split(/[eE]/)[0]!))
    if (row.type !== type || invalid) throw new Error('Invalid PX4 battery parameter ' + name)
    if (value !== (type === 6 ? reference : Math.fround(reference))) concerns.push('review-' + name)
    return raw
  }
  return {
    reference: 'PM02 V3 / 4S / 5000 mAh',
    source: read('BAT1_SOURCE', 6, 0),
    voltageChannel: read('BAT1_V_CHANNEL', 6, -1),
    cells: read('BAT1_N_CELLS', 6, 4),
    capacityMah: read('BAT1_CAPACITY', 9, 5000),
    voltageDivider: read('BAT1_V_DIV', 9, 18.182),
    ampsPerVolt: read('BAT1_A_PER_V', 9, 36.364),
    currentOffsetV: read('BAT_V_OFFS_CURR', 9, 0),
    idleCurrentOverrideA: read('BAT1_I_OVERWRITE', 9, 0),
    calibrationVerified: false,
    usableEnergyVerified: false,
    powerPathVerified: false,
  }
}

/** Browser-safe QGroundControl 5-column PX4 .params parser and X500 v2 commissioning review. */
export function parsePx4ParamsText(text: string, options: { pm02?: boolean, maxBytes?: number } = {}): ParsedPx4ParamsReview {
  const maxBytes = options.maxBytes ?? 1024 * 1024
  if (typeof text !== 'string' || !utf8ByteLengthWithin(text, maxBytes)) throw new RangeError('PX4 parameter export exceeds 1 MiB')
  const rows: Rows = new Map()
  const headers = new Map<string, string>()
  for (const line of text.replace(/^\uFEFF/, '').split(/\r?\n/)) {
    if (!line) continue
    if (line.startsWith('#')) {
      const header = /^# (Stack: |Version: |Onboard parameters for Vehicle )(.*)$/.exec(line)
      if (header) {
        if (headers.has(header[1]!)) throw new Error('Duplicate parameter header')
        headers.set(header[1]!, header[2]!)
      }
      continue
    }
    const fields = line.split('\t')
    const [system, component, name, value, type] = fields
    if (fields.length !== 5 || system !== '1' || !component || !/^[1-9]\d{0,2}$/.test(component) || Number(component) > 255
      || !name || !/^[A-Za-z0-9_]{1,16}$/.test(name) || !value || !/^[+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(value)
      || !Number.isFinite(Number(value)) || !type || !/^(?:[1-9]|10)$/.test(type))
      throw new Error('Expected five tab-separated QGroundControl fields for vehicle 1')
    if (component !== '1') continue
    if (rows.has(name)) throw new Error('Duplicate autopilot parameter')
    rows.set(name, { value, type: Number(type) })
  }
  const version = headers.get('Version: ')?.trim()
  const versionTokens = version ? version.split(/\s+/) : []
  const validVersion = versionTokens.length > 0
    && /^v?\d+\.\d+\.\d+(?:-[A-Za-z0-9.-]+)?$/.test(versionTokens[0]!)
    && versionTokens.slice(1).every(token => /^[A-Za-z0-9.()_-]+$/.test(token))
  if (headers.get('Onboard parameters for Vehicle ') !== '1' || !/^PX4(?: Pro)?$/.test(headers.get('Stack: ') ?? '')
    || !version || !validVersion)
    throw new Error('Expected PX4 vehicle 1 export with firmware version')

  function integer(name: string) {
    const row = rows.get(name)
    if (row?.type !== 6 || !/^\+?\d{1,10}$/.test(row.value) || Number(row.value) > 2147483647)
      throw new Error('Missing or invalid nonnegative INT32 ' + name)
    return Number(row.value)
  }
  if (integer('MAV_SYS_ID') !== 1 || integer('MAV_COMP_ID') !== 1) throw new Error('Expected autopilot 1/1')
  const airframe = integer('SYS_AUTOSTART')
  const mode = integer('COM_RC_IN_MODE')
  const source = manualSources[mode]
  if (!source) throw new Error('Unknown manual source mode')
  function seconds(name: string, limit: number) {
    const row = rows.get(name)
    if (row?.type !== 9) throw new Error('Missing or invalid REAL32 ' + name)
    const raw = Number(row.value)
    const value = Math.fround(raw)
    if (!Number.isFinite(value) || value < 0 || value > Math.fround(limit) || (value === 0 && /[1-9]/.test(row.value.split(/[eE]/)[0]!)))
      throw new Error('Missing or invalid REAL32 ' + name)
    return raw
  }
  const lossTimeoutSeconds = seconds('COM_RC_LOSS_T', 35)
  const actionDelaySeconds = seconds('COM_FAIL_ACT_T', 25)
  const lossExceptions = integer('COM_RCL_EXCEPT')
  const lossAction = integer('NAV_RCL_ACT')
  // A partial export can still explain the pilot source. Never substitute
  // firmware defaults for missing evidence from the autopilot component.
  const optionalInteger = (name: string) => rows.has(name) ? integer(name) : null
  const usb = {
    autoStart: optionalInteger('SYS_USB_AUTO'),
    mavlinkMode: optionalInteger('USB_MAV_MODE'),
    vehicleType: optionalInteger('MAV_TYPE'),
    telemetryVerified: false as const,
  }
  const concerns: string[] = []
  if (!/^v?1\.18\.0(?: Stable)?$/.test(version)) concerns.push('review-firmware-version')
  if (airframe !== 4019) concerns.push('review-airframe')
  if (source !== 'rc-only') concerns.push('manual-source-is-not-rc-only')
  if (Math.fround(lossTimeoutSeconds) !== Math.fround(0.5)) concerns.push('review-loss-timeout')
  if (Math.fround(actionDelaySeconds) !== Math.fround(5)) concerns.push('review-action-delay')
  if (lossExceptions !== 0) concerns.push('review-loss-exceptions')
  if (lossAction !== 2) concerns.push('review-loss-action')
  if (usb.autoStart === null) concerns.push('missing-usb-autostart')
  else if (usb.autoStart === 0) concerns.push('usb-mavlink-autostart-disabled')
  else if (usb.autoStart === 1) concerns.push('usb-waits-for-host-bytes')
  else if (usb.autoStart !== 2) concerns.push('review-usb-autostart')
  if (usb.mavlinkMode !== 2) concerns.push(usb.mavlinkMode === null ? 'missing-usb-mavlink-mode' : 'review-usb-mavlink-mode')
  if (usb.vehicleType !== 2) concerns.push(usb.vehicleType === null ? 'missing-vehicle-type' : 'review-vehicle-type')
  const battery = options.pm02 ? reviewPm02(rows, concerns) : undefined
  return {
    version,
    airframe,
    mode,
    source,
    lossTimeoutSeconds,
    actionDelaySeconds,
    lossExceptions,
    lossAction,
    concerns,
    usb,
    ...(battery && { battery }),
  }
}
