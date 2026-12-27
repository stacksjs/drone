import { parsePx4ParamsText } from '../drivers/px4-params-parser'

export type X500ControllerModel = 'pixhawk-6c' | 'pixhawk-6x'

export interface X500ParamSpec {
  readonly name: string
  readonly expected: string
  readonly group: 'core' | 'usb' | 'pilot' | 'pm02'
  readonly why: string
}

export interface Px4ConcernGuide {
  readonly code: string
  readonly title: string
  readonly parameter?: string
  readonly recommendedValue?: string
  readonly action: string
}

export interface Px4BrowserReviewResult {
  readonly kind: 'x500-px4-params-review-v1'
  readonly version: string
  readonly airframe: number
  readonly mode: number
  readonly source: string
  readonly lossTimeoutSeconds: number
  readonly actionDelaySeconds: number
  readonly lossExceptions: number
  readonly lossAction: number
  readonly usb: {
    readonly autoStart: number | null
    readonly mavlinkMode: number | null
    readonly vehicleType: number | null
    readonly telemetryVerified: false
  }
  readonly battery?: {
    readonly reference: string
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
  readonly concerns: readonly string[]
  readonly guidance: readonly Px4ConcernGuide[]
  readonly pilotAuthorityVerified: false
  readonly physicalFlightEnabled: false
}

export const x500CoreParams: readonly X500ParamSpec[] = Object.freeze([
  { name: 'SYS_AUTOSTART', expected: '4019', group: 'core', why: 'Selects the Holybro X500 v2 quadrotor airframe defaults.' },
  { name: 'MAV_SYS_ID', expected: '1', group: 'core', why: 'Matches Drone receive-only vehicle system ID 1.' },
  { name: 'MAV_COMP_ID', expected: '1', group: 'core', why: 'Matches Drone autopilot component ID 1.' },
  { name: 'MAV_TYPE', expected: '2', group: 'usb', why: 'Identifies the vehicle as a quadrotor (2) instead of generic (0).' },
  { name: 'SYS_USB_AUTO', expected: '2', group: 'usb', why: 'Starts MAVLink on USB immediately without waiting for host bytes the read-only Pi never sends.' },
  { name: 'USB_MAV_MODE', expected: '2', group: 'usb', why: 'Uses the Onboard stream profile (LOCAL_POSITION_NED 30 Hz, SYS_STATUS 5 Hz, HEARTBEAT 1 Hz).' },
  { name: 'COM_RC_IN_MODE', expected: '0', group: 'pilot', why: 'Keeps manual input strictly on the independent RC transmitter (RC-only).' },
  { name: 'COM_RC_LOSS_T', expected: '0.5', group: 'pilot', why: 'Detects RC link loss within 0.5 s before triggering failsafe handling.' },
  { name: 'COM_FAIL_ACT_T', expected: '5.0', group: 'pilot', why: 'Configures the failsafe action delay reference (verify for your field site).' },
  { name: 'COM_RCL_EXCEPT', expected: '0', group: 'pilot', why: 'Ensures no flight mode silently ignores RC loss.' },
  { name: 'NAV_RCL_ACT', expected: '2', group: 'pilot', why: 'Sets RC loss failsafe action to Return (2); review for your flying site.' },
])

export const x500Pm02Params: readonly X500ParamSpec[] = Object.freeze([
  { name: 'BAT1_SOURCE', expected: '0', group: 'pm02', why: 'Selects Power Module input for battery 1.' },
  { name: 'BAT1_V_CHANNEL', expected: '-1', group: 'pm02', why: 'Enables the board default analog voltage ADC channel (-2 disables monitoring).' },
  { name: 'BAT1_N_CELLS', expected: '4', group: 'pm02', why: 'Matches a 4S LiPo pack (never use 6S on stock X500 20 A ESCs).' },
  { name: 'BAT1_CAPACITY', expected: '5000', group: 'pm02', why: 'Nominal 5000 mAh pack reference for energy budgeting.' },
  { name: 'BAT1_V_DIV', expected: '18.182', group: 'pm02', why: 'Holybro PM02 V3 voltage divider reference (keep measured calibration if verified).' },
  { name: 'BAT1_A_PER_V', expected: '36.364', group: 'pm02', why: 'Holybro PM02 V3 amps-per-volt reference (verify against an external meter).' },
  { name: 'BAT_V_OFFS_CURR', expected: '0', group: 'pm02', why: 'Zero current-sensor voltage offset reference.' },
  { name: 'BAT1_I_OVERWRITE', expected: '0', group: 'pm02', why: 'Disables disarmed current override so real readings appear in logs.' },
])

export const x500ReceiverNotes: Readonly<Record<X500ControllerModel, {
  readonly label: string
  readonly usbVidPid: string
  readonly powerModule: string
  readonly rcProtocol: string
  readonly details: string
}>> = Object.freeze({
  'pixhawk-6c': Object.freeze({
    label: 'Holybro Pixhawk 6C (FMUv6C)',
    usbVidPid: '3185:0038',
    powerModule: 'Analog PM02 V3 on POWER1 (4S 3000 to 5000 mAh LiPo)',
    rcProtocol: 'SBUS on RC IN (recommended: RadioMaster ER6 set to SBUS output)',
    details: 'Stock PX4 v1.18.0 for FMUv6C omits the CRSF driver. Use an SBUS receiver on RC IN or verify receiver firmware/wiring before connecting.',
  }),
  'pixhawk-6x': Object.freeze({
    label: 'Holybro Pixhawk 6X (FMUv6X)',
    usbVidPid: '3185:0035',
    powerModule: 'Digital PM02D / PM02D-HV (verify delivered module and INA228 readings)',
    rcProtocol: 'CRSF (set RC_CRSF_PRT_CFG and RC_CRSF_TEL_EN) or SBUS on RC IN',
    details: 'PX4 v1.18.0 for FMUv6X includes the CRSF driver (disabled by default). Enable RC_CRSF_PRT_CFG for the wired UART if using an ELRS CRSF receiver such as RP1.',
  }),
})

const concernGuides: Readonly<Record<string, Omit<Px4ConcernGuide, 'code'>>> = Object.freeze({
  'review-firmware-version': {
    title: 'PX4 firmware version differs from tested 1.18.0 reference',
    action: 'Verify installed PX4 release notes and measure live telemetry rates with props removed before relying on defaults.',
  },
  'review-airframe': {
    title: 'Airframe is not set to Holybro X500 v2 (4019)',
    parameter: 'SYS_AUTOSTART',
    recommendedValue: '4019',
    action: 'In QGroundControl, open Vehicle Setup -> Airframe, select Holybro X500 v2 (4019), apply and reboot.',
  },
  'manual-source-is-not-rc-only': {
    title: 'Manual input allows non-RC sources (such as MAVLink joystick)',
    parameter: 'COM_RC_IN_MODE',
    recommendedValue: '0',
    action: 'Set COM_RC_IN_MODE = 0 in QGroundControl so only your calibrated RC transmitter holds manual pilot authority.',
  },
  'review-loss-timeout': {
    title: 'RC loss timeout differs from 0.5 s reference',
    parameter: 'COM_RC_LOSS_T',
    recommendedValue: '0.5',
    action: 'Review COM_RC_LOSS_T in QGroundControl and verify RC-off failsafe timing with props removed.',
  },
  'review-action-delay': {
    title: 'Failsafe action delay differs from 5.0 s reference',
    parameter: 'COM_FAIL_ACT_T',
    recommendedValue: '5.0',
    action: 'Review COM_FAIL_ACT_T in QGroundControl for your flying site and emergency procedures.',
  },
  'review-loss-exceptions': {
    title: 'RC loss exceptions are enabled for one or more modes',
    parameter: 'COM_RCL_EXCEPT',
    recommendedValue: '0',
    action: 'Set COM_RCL_EXCEPT = 0 so RC loss failsafe remains active across flight modes.',
  },
  'review-loss-action': {
    title: 'RC loss failsafe action differs from Return (2)',
    parameter: 'NAV_RCL_ACT',
    recommendedValue: '2',
    action: 'Check NAV_RCL_ACT in QGroundControl (2 = Return) and confirm it fits your test site.',
  },
  'missing-usb-autostart': {
    title: 'SYS_USB_AUTO is missing from the export',
    parameter: 'SYS_USB_AUTO',
    recommendedValue: '2',
    action: 'Export full autopilot parameters from QGroundControl and set SYS_USB_AUTO = 2.',
  },
  'usb-mavlink-autostart-disabled': {
    title: 'USB MAVLink autostart is disabled (SYS_USB_AUTO = 0)',
    parameter: 'SYS_USB_AUTO',
    recommendedValue: '2',
    action: 'Set SYS_USB_AUTO = 2 in QGroundControl and reboot Pixhawk; otherwise the USB port appears with zero MAVLink data.',
  },
  'usb-waits-for-host-bytes': {
    title: 'USB MAVLink waits for host bytes (SYS_USB_AUTO = 1)',
    parameter: 'SYS_USB_AUTO',
    recommendedValue: '2',
    action: 'Set SYS_USB_AUTO = 2 in QGroundControl and reboot. Drone on Pi 5 is strictly receive-only and sends no bytes to wake auto-detect.',
  },
  'review-usb-autostart': {
    title: 'Unexpected SYS_USB_AUTO value',
    parameter: 'SYS_USB_AUTO',
    recommendedValue: '2',
    action: 'Set SYS_USB_AUTO = 2 in QGroundControl so MAVLink starts immediately over USB.',
  },
  'missing-usb-mavlink-mode': {
    title: 'USB_MAV_MODE is missing from the export',
    parameter: 'USB_MAV_MODE',
    recommendedValue: '2',
    action: 'Confirm USB_MAV_MODE = 2 (Onboard) in QGroundControl so position, battery and heartbeat stream to the Pi.',
  },
  'review-usb-mavlink-mode': {
    title: 'USB_MAV_MODE is not Onboard (2)',
    parameter: 'USB_MAV_MODE',
    recommendedValue: '2',
    action: 'Set USB_MAV_MODE = 2 (Onboard) in QGroundControl and reboot so LOCAL_POSITION_NED and SYS_STATUS stream cleanly.',
  },
  'missing-vehicle-type': {
    title: 'MAV_TYPE is missing from the export',
    parameter: 'MAV_TYPE',
    recommendedValue: '2',
    action: 'Select the X500 v2 airframe (SYS_AUTOSTART = 4019) and reboot so MAV_TYPE reports 2 (quadrotor).',
  },
  'review-vehicle-type': {
    title: 'MAV_TYPE is not quadrotor (2)',
    parameter: 'MAV_TYPE',
    recommendedValue: '2',
    action: 'Drone rejects generic (0) or non-quadrotor heartbeats. Apply airframe 4019 in QGroundControl and reboot.',
  },
})

const pm02ParamLookup = new Map(x500Pm02Params.map(param => [param.name, param]))

export function explainPx4Concern(code: string): Px4ConcernGuide {
  const direct = concernGuides[code]
  if (direct) return { code, ...direct }
  const match = /^(missing|review)-([A-Z0-9_]+)$/.exec(code)
  if (match) {
    const [, kind, paramName] = match
    const spec = pm02ParamLookup.get(paramName!)
    if (spec) {
      return {
        code,
        title: kind === 'missing' ? `${spec.name} is missing from the parameter export` : `${spec.name} differs from PM02 V3 reference (${spec.expected})`,
        parameter: spec.name,
        recommendedValue: spec.expected,
        action: kind === 'missing'
          ? `Export all parameters from QGroundControl and confirm ${spec.name} (${spec.why})`
          : `Compare ${spec.name} against your measured calibration. Reference is ${spec.expected}: ${spec.why}`,
      }
    }
  }
  return {
    code,
    title: `Review PX4 concern: ${code}`,
    action: 'Inspect this parameter in QGroundControl before bench testing.',
  }
}

export function explainPx4Concerns(concerns: readonly string[]): Px4ConcernGuide[] {
  return concerns.map(explainPx4Concern)
}

/** Browser-safe QGroundControl 5-column PX4 export reviewer matching inspectPilotSource rules. */
export function reviewPx4ParamsText(text: string, options: { pm02?: boolean } = {}): Px4BrowserReviewResult {
  const parsed = parsePx4ParamsText(text, { pm02: options.pm02 })
  return {
    kind: 'x500-px4-params-review-v1',
    ...parsed,
    guidance: explainPx4Concerns(parsed.concerns),
    pilotAuthorityVerified: false,
    physicalFlightEnabled: false,
  }
}

export function formatX500ParamsReference(options: { controller?: X500ControllerModel, pm02?: boolean } = {}): string {
  const controller = options.controller ?? 'pixhawk-6c'
  const note = x500ReceiverNotes[controller]
  const lines = [
    `Holybro X500 v2 + ${note.label} (QGroundControl Reference)`,
    'Keep propellers removed during configuration and bench tests.',
    'Drone physical telemetry is receive-only; no flight commands are transmitted.',
    '',
    'Hardware profile:',
    `  USB ID:       ${note.usbVidPid}`,
    `  Power module: ${note.powerModule}`,
    `  RC link:      ${note.rcProtocol}`,
    `  Note:         ${note.details}`,
    '',
    'Core + USB + Pilot Authority Parameters (set in QGroundControl, then reboot):',
    ...x500CoreParams.map(p => `  ${p.name.padEnd(18)} = ${p.expected.padEnd(8)}  ${p.why}`),
  ]
  if (options.pm02) {
    lines.push(
      '',
      'PM02 V3 + 4S 5000 mAh Reference (compare with measured calibration):',
      ...x500Pm02Params.map(p => `  ${p.name.padEnd(18)} = ${p.expected.padEnd(8)}  ${p.why}`),
    )
  }
  lines.push(
    '',
    'After saving in QGroundControl:',
    '  1. Export parameters to vehicle.params',
    `  2. Run: ./buddy x500:check vehicle.params${options.pm02 ? ' --pm02' : ''}`,
    '  3. Connect Pixhawk USB to Raspberry Pi 5 and run: ./buddy x500:watch',
  )
  return lines.join('\n')
}

export interface X500WiringRow {
  readonly subsystem: string
  readonly connection: string
  readonly rule: string
}

export const x500WiringReference: readonly X500WiringRow[] = Object.freeze([
  { subsystem: 'Flight battery (4S LiPo)', connection: 'XT60 -> PM02 V3 -> PDB (18069A) -> 4x 20 A ESCs', rule: '4S 3000 to 5000 mAh only. Never connect 6S to stock X500 20 A ESCs.' },
  { subsystem: 'Pi 5 power rail', connection: 'Fused 4S branch -> Pololu D24V50F5 (5 V / 5 A) or verified 5 V/5 A PD board -> Pi 5', rule: 'Never power Pi 5 from Pixhawk TELEM ports. Never attach bench USB-C supply and GPIO 5 V rail together.' },
  { subsystem: 'Pi 5 <-> Pixhawk data', connection: 'Short USB data cable (Pi 5 USB-A -> Pixhawk USB-C/micro-USB)', rule: 'Data only, strictly receive-only. Avoid VBUS backfeeding between separate power rails.' },
  { subsystem: 'Pi AI Camera (IMX500)', connection: '15-pin camera -> 22-pin Pi 5 CSI-0 or CSI-1 ribbon (200 mm)', rule: 'Seat ribbon with power disconnected. Route well clear of propeller arcs, power wires and vibration.' },
  { subsystem: 'M10 GPS + compass (12040)', connection: '10-pin cable -> Pixhawk GPS1 (includes safety switch + buzzer)', rule: 'Mount on mast above PDB/battery wiring; calibrate compass after final mounting.' },
  { subsystem: 'Independent RC receiver', connection: '6C: SBUS receiver (e.g. ER6) -> RC IN | 6X: CRSF UART or SBUS -> RC IN', rule: 'Independent RC transmitter always keeps manual override authority, even if Pi 5 loses power.' },
])

/** Generate a minimal QGroundControl 5-column .params patch for review (never auto-flashed). */
export function generatePx4FixParams(
  concerns: readonly string[],
  options: { includeBattery?: boolean } = {},
): { readonly lines: readonly string[], readonly count: number, readonly text: string } {
  const paramTypes: Readonly<Record<string, { value: string, type: 6 | 9 }>> = {
    SYS_AUTOSTART: { value: '4019', type: 6 },
    MAV_SYS_ID: { value: '1', type: 6 },
    MAV_COMP_ID: { value: '1', type: 6 },
    MAV_TYPE: { value: '2', type: 6 },
    SYS_USB_AUTO: { value: '2', type: 6 },
    USB_MAV_MODE: { value: '2', type: 6 },
    COM_RC_IN_MODE: { value: '0', type: 6 },
    COM_RC_LOSS_T: { value: '0.5', type: 9 },
    COM_FAIL_ACT_T: { value: '5.0', type: 9 },
    COM_RCL_EXCEPT: { value: '0', type: 6 },
    NAV_RCL_ACT: { value: '2', type: 6 },
    BAT1_SOURCE: { value: '0', type: 6 },
    BAT1_V_CHANNEL: { value: '-1', type: 6 },
    BAT1_N_CELLS: { value: '4', type: 6 },
    BAT1_CAPACITY: { value: '5000', type: 9 },
    BAT1_V_DIV: { value: '18.182', type: 9 },
    BAT1_A_PER_V: { value: '36.364', type: 9 },
    BAT_V_OFFS_CURR: { value: '0', type: 9 },
    BAT1_I_OVERWRITE: { value: '0', type: 9 },
  }
  const seen = new Set<string>()
  const rows: string[] = []
  for (const guide of explainPx4Concerns(concerns)) {
    const name = guide.parameter
    if (!name || seen.has(name)) continue
    if (!options.includeBattery && name.startsWith('BAT')) continue
    const spec = paramTypes[name]
    if (!spec) continue
    seen.add(name)
    rows.push(`1\t1\t${name}\t${spec.value}\t${spec.type}`)
  }
  const header = [
    '# QGroundControl review patch for Holybro X500 v2 + Raspberry Pi 5 (receive-only)',
    '# Load in QGroundControl -> Parameters -> Tools -> Load from file, review every row, then reboot.',
    '# Vehicle-Id\tComponent-Id\tName\tValue\tType',
  ]
  const all = rows.length ? [...header, ...rows] : ['# No parameter changes needed for the checked reference fields.']
  return { lines: rows, count: rows.length, text: all.join('\n') + '\n' }
}

export function formatX500UdevRules(): string {
  return [
    '# /etc/udev/rules.d/99-drone-pixhawk.rules',
    '# Prevent ModemManager from probing Pixhawk USB CDC-ACM ports (USB device + tty) and allow dialout access.',
    '# Install: sudo tee /etc/udev/rules.d/99-drone-pixhawk.rules && sudo udevadm control --reload-rules && sudo udevadm trigger --subsystem-match=usb --subsystem-match=tty',
    'SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="3185", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="2dae", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="26ac", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="0483", ATTR{idProduct}=="5740", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="1209", ATTR{idProduct}=="5740", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="usb", ENV{DEVTYPE}=="usb_device", ATTR{idVendor}=="1209", ATTR{idProduct}=="5741", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="3185", ATTRS{idProduct}=="0038", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="3185", ATTRS{idProduct}=="0035", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="3185", ATTRS{idProduct}=="0036", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="3185", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="2dae", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="26ac", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="0483", ATTRS{idProduct}=="5740", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="1209", ATTRS{idProduct}=="5740", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    'SUBSYSTEM=="tty", ATTRS{idVendor}=="1209", ATTRS{idProduct}=="5741", GROUP="dialout", MODE="0660", ENV{ID_MM_DEVICE_IGNORE}="1"',
    '',
  ].join('\n')
}

function escapeSystemdWorkingDirectory(raw: string, isDefault: boolean): string {
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(raw) || raw.length === 0 || raw.trim() !== raw || raw.endsWith('\\')) {
    throw new RangeError('Invalid systemd workdir: must be a single non-empty line without control characters, surrounding whitespace or trailing backslash')
  }
  if (isDefault) return raw
  if (raw === '~') return '~'
  if (raw.startsWith('~/')) return `%h/${raw.slice(2).replace(/%/g, '%%')}`
  if (raw.startsWith('/')) return raw.replace(/%/g, '%%')
  throw new RangeError('Invalid systemd workdir: must be an absolute path starting with /, ~ or ~/')
}

function escapeSystemdExecPath(raw: string, label: string, isDefault: boolean): string {
  if (/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(raw) || raw.length === 0 || raw.trim() !== raw || raw.endsWith('\\')) {
    throw new RangeError(`Invalid systemd ${label}: must be a single non-empty line without control characters, surrounding whitespace or trailing backslash`)
  }
  if (!isDefault && !raw.startsWith('/')) {
    throw new RangeError(`Invalid systemd ${label}: must be an absolute path starting with /`)
  }
  const escaped = isDefault ? raw : raw.replace(/\\/g, '\\\\').replace(/%/g, '%%').replace(/\$/g, '$$$$')
  return /[\s"']/.test(escaped) ? `"${escaped.replace(/"/g, '\\"')}"` : escaped
}

export function formatPiSystemdUnit(options: { workdir?: string, bunPath?: string } = {}): string {
  const workdir = escapeSystemdWorkingDirectory(options.workdir ?? '%h/drone', options.workdir === undefined)
  const bunPath = escapeSystemdExecPath(options.bunPath ?? '%h/.bun/bin/bun', 'bunPath', options.bunPath === undefined)
  return [
    '# ~/.config/systemd/user/drone-companion.service',
    '# Opt-in user service for the Stacks Drone web workspace on Raspberry Pi 5.',
    '# Review before enabling: systemctl --user daemon-reload && systemctl --user enable --now drone-companion.service',
    '[Unit]',
    'Description=Stacks Drone Companion Workspace (receive-only)',
    'After=network-online.target',
    'Wants=network-online.target',
    '',
    '[Service]',
    'Type=simple',
    `WorkingDirectory=${workdir}`,
    `Environment=PATH=%h/.bun/bin:/usr/local/bin:/usr/bin:/bin`,
    `ExecStart=${bunPath} run dev`,
    'Restart=on-failure',
    'RestartSec=5',
    'NoNewPrivileges=true',
    'PrivateTmp=true',
    '',
    '[Install]',
    'WantedBy=default.target',
    '',
  ].join('\n')
}
