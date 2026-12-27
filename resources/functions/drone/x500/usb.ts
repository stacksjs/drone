import { spawnSync } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import type { AutopilotDriverId } from '../drivers/profiles'

export interface KnownUsbDevice {
  readonly label: string
  readonly kind: 'flight-controller' | 'bootloader' | 'usb-uart'
  readonly suggestedDriver: AutopilotDriverId | null
  readonly defaultBaud: number
  readonly notes: string
}

export interface DiscoveredSerialDevice {
  readonly ttyName: string
  readonly devPath: string
  readonly preferredPath: string
  readonly byIdPaths: readonly string[]
  readonly byPathPaths: readonly string[]
  readonly vendorId: string | null
  readonly productId: string | null
  readonly manufacturer: string | null
  readonly product: string | null
  readonly serial: string | null
  readonly usbDevicePath?: string | null
  readonly interfaceNumber?: string | null
  readonly readable: boolean
  readonly recognized: KnownUsbDevice | null
}

export interface SerialDiscoveryReport {
  readonly kind: 'x500-usb-discovery-v1'
  readonly platform: string
  readonly supported: boolean
  readonly devices: readonly DiscoveredSerialDevice[]
  readonly controllers: readonly DiscoveredSerialDevice[]
  readonly usbUartAdapters: readonly DiscoveredSerialDevice[]
  /** Set when exactly one unambiguous flight controller is present (check `.readable` before opening). */
  readonly uniqueController: DiscoveredSerialDevice | null
  readonly ambiguous: boolean
  readonly duplicateSerialZero: boolean
  readonly modemManagerActive: boolean | null
  readonly dialoutMember: boolean | null
  readonly warnings: readonly string[]
}

export interface UsbScanAdapters {
  readonly platform: string
  readonly listTtys: () => string[]
  readonly readSysfsText: (path: string) => string | null
  readonly realpath: (path: string) => string | null
  readonly listSymlinks: (dir: string) => { linkPath: string, targetPath: string }[]
  readonly isReadable: (path: string) => boolean
  readonly isModemManagerActive: () => boolean | null
  readonly isDialoutMember: () => boolean | null
}

const knownUsbCatalog: Readonly<Record<string, KnownUsbDevice>> = Object.freeze({
  '3185:0038': Object.freeze({
    label: 'Holybro Pixhawk 6C (FMUv6C)',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'Matches Holybro X500 v2 Pixhawk 6C. Ensure SYS_USB_AUTO=2 and USB_MAV_MODE=2 for receive-only Pi telemetry.',
  }),
  '3185:0035': Object.freeze({
    label: 'Holybro Pixhawk 6X (FMUv6X)',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'Matches Holybro X500 v2 Pixhawk 6X. Ensure SYS_USB_AUTO=2 and USB_MAV_MODE=2 for receive-only Pi telemetry.',
  }),
  '3185:0036': Object.freeze({
    label: 'Holybro Pixhawk 6C Mini',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'Pixhawk 6C Mini running FMUv6C firmware.',
  }),
  '3185:0039': Object.freeze({
    label: 'Holybro Pixhawk 6C (Bootloader)',
    kind: 'bootloader',
    suggestedDriver: null,
    defaultBaud: 115200,
    notes: 'Controller is in bootloader mode; wait for PX4 application boot or power-cycle before reading telemetry.',
  }),
  '3185:0032': Object.freeze({
    label: 'Holybro Pixhawk 5X / 6X Family',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'Holybro FMU controller.',
  }),
  '3185:0017': Object.freeze({
    label: 'Holybro Pixhawk 4',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'Holybro Pixhawk 4 flight controller.',
  }),
  '26ac:0011': Object.freeze({
    label: 'Pixhawk FMUv2 / PX4',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'PX4 USB CDC-ACM device.',
  }),
  '26ac:0032': Object.freeze({
    label: 'Pixhawk FMUv5 / PX4',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'PX4 FMUv5 USB CDC-ACM device.',
  }),
  '2dae:1016': Object.freeze({
    label: 'CubePilot CubeOrange / ArduPilot',
    kind: 'flight-controller',
    suggestedDriver: 'ardupilot',
    defaultBaud: 115200,
    notes: 'ArduPilot flight controller.',
  }),
  '1209:5740': Object.freeze({
    label: 'ArduPilot ChibiOS Flight Controller',
    kind: 'flight-controller',
    suggestedDriver: 'ardupilot',
    defaultBaud: 115200,
    notes: 'ArduPilot ChibiOS USB serial interface.',
  }),
  '1209:5741': Object.freeze({
    label: 'ArduPilot ChibiOS Flight Controller (Single)',
    kind: 'flight-controller',
    suggestedDriver: 'ardupilot',
    defaultBaud: 115200,
    notes: 'ArduPilot ChibiOS single-port USB serial interface.',
  }),
  '3185:003a': Object.freeze({
    label: 'Holybro Pixhawk 6X-RT / 6X Variant',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'Holybro Pixhawk 6X family USB CDC-ACM interface.',
  }),
  '3185:003b': Object.freeze({
    label: 'Holybro Pixhawk 6C / 6X Variant',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'Holybro Pixhawk 6-series USB CDC-ACM interface.',
  }),
  '0483:5740': Object.freeze({
    label: 'STM32 Virtual COM Port (Pixhawk / Betaflight / ArduPilot)',
    kind: 'flight-controller',
    suggestedDriver: 'px4',
    defaultBaud: 115200,
    notes: 'STM32 CDC-ACM flight controller. Specify --driver ardupilot if running ArduCopter.',
  }),
  '10c4:ea60': Object.freeze({
    label: 'CP2102N USB-UART Adapter',
    kind: 'usb-uart',
    suggestedDriver: null,
    defaultBaud: 115200,
    notes: 'USB-UART bridge (Pico 2 bench runtime or TELEM2 serial link).',
  }),
  '0403:6001': Object.freeze({
    label: 'FTDI FT232R USB-UART Adapter',
    kind: 'usb-uart',
    suggestedDriver: null,
    defaultBaud: 115200,
    notes: 'USB-UART bridge (telemetry radio or bench UART).',
  }),
})

export function identifyFlightControllerUsb(vendorId: string | null, productId: string | null, product?: string | null): KnownUsbDevice | null {
  if (!vendorId || !productId) return null
  const vid = vendorId.trim().toLowerCase()
  const pid = productId.trim().toLowerCase()
  const exact = knownUsbCatalog[`${vid}:${pid}`]
  if (exact) {
    if (vid === '0483' && pid === '5740') {
      if (!product || !/pixhawk|px4|ardupilot|betaflight|inav|chibios|fmu|cube|holybro|matek|kakute|omnibus|speedybee|flight/i.test(product)) {
        return {
          label: 'STM32 Virtual COM Port (Unconfirmed Device)',
          kind: 'usb-uart',
          suggestedDriver: null,
          defaultBaud: 115200,
          notes: 'Generic STM32 VCP without autopilot product string. Pass --serial and --driver explicitly if this is a flight controller.',
        }
      }
      if (/bootloader/i.test(product)) {
        return {
          label: `${exact.label} (Bootloader)`,
          kind: 'bootloader',
          suggestedDriver: null,
          defaultBaud: exact.defaultBaud,
          notes: 'Bootloader interface detected. Wait for application startup before opening telemetry.',
        }
      }
      if (/ardupilot|chibios|cube/i.test(product)) {
        return { ...exact, suggestedDriver: 'ardupilot' }
      }
      if (/px4|pixhawk|fmu|holybro/i.test(product)) {
        return exact
      }
      return { ...exact, suggestedDriver: null }
    }
    if (product && /bootloader/i.test(product) && exact.kind === 'flight-controller') {
      return {
        label: `${exact.label} (Bootloader)`,
        kind: 'bootloader',
        suggestedDriver: null,
        defaultBaud: exact.defaultBaud,
        notes: 'Bootloader interface detected. Wait for application startup before opening telemetry.',
      }
    }
    return exact
  }
  if (vid === '3185') {
    const isBoot = Boolean(product && /bootloader/i.test(product))
    return {
      label: product ? `Holybro ${product}` : 'Holybro Flight Controller',
      kind: isBoot ? 'bootloader' : 'flight-controller',
      suggestedDriver: isBoot ? null : 'px4',
      defaultBaud: 115200,
      notes: isBoot ? 'Holybro bootloader detected.' : 'Holybro USB flight controller.',
    }
  }
  if (vid === '2dae') {
    const isBoot = Boolean(product && /bootloader/i.test(product))
    return {
      label: product ? `CubePilot ${product}` : 'CubePilot / ArduPilot Controller',
      kind: isBoot ? 'bootloader' : 'flight-controller',
      suggestedDriver: isBoot ? null : 'ardupilot',
      defaultBaud: 115200,
      notes: isBoot ? 'CubePilot bootloader detected.' : 'CubePilot USB flight controller.',
    }
  }
  return null
}

function readTrimmed(path: string): string | null {
  try {
    const text = readFileSync(path, 'utf8').trim()
    return text.length > 0 ? text : null
  }
  catch {
    return null
  }
}

function safeRealpath(path: string): string | null {
  try { return realpathSync(path) }
  catch { return null }
}

function listSymlinkTargets(dir: string): { linkPath: string, targetPath: string }[] {
  if (!existsSync(dir)) return []
  const result: { linkPath: string, targetPath: string }[] = []
  try {
    for (const entry of readdirSync(dir)) {
      const linkPath = join(dir, entry)
      const targetPath = safeRealpath(linkPath)
      if (targetPath) result.push({ linkPath, targetPath })
    }
  }
  catch {
    return []
  }
  return result
}

export function parseModemManagerStatus(stdout: string, hasRunDir: boolean): boolean | null {
  const state = stdout.trim()
  if (state === 'active' || state === 'activating' || state === 'reloading') return true
  if (state === 'inactive' || state === 'failed' || state === 'unknown' || state === 'dead' || state === 'deactivating') return false
  return hasRunDir ? true : null
}

function checkModemManager(): boolean | null {
  if (process.platform !== 'linux') return null
  try {
    const res = spawnSync('systemctl', ['is-active', 'ModemManager'], { encoding: 'utf8', timeout: 1500, killSignal: 'SIGKILL' })
    const hasRunDir = existsSync('/run/ModemManager')
    if (res.error) return hasRunDir ? true : null
    return parseModemManagerStatus(res.stdout ?? '', hasRunDir)
  }
  catch {
    return null
  }
}

function checkDialoutMember(): boolean | null {
  if (process.platform !== 'linux') return null
  try {
    const res = spawnSync('id', ['-Gn'], { encoding: 'utf8', timeout: 1500, killSignal: 'SIGKILL' })
    if (res.error || res.status !== 0) return null
    const groups = res.stdout.trim().split(/\s+/)
    return groups.includes('dialout')
  }
  catch {
    return null
  }
}

export function createLinuxUsbAdapters(overrides: Partial<UsbScanAdapters> = {}): UsbScanAdapters {
  return {
    platform: process.platform,
    listTtys() {
      if (!existsSync('/sys/class/tty')) return []
      try {
        return readdirSync('/sys/class/tty')
          .filter(name => /^(ttyACM|ttyUSB)\d+$/.test(name))
          .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
      }
      catch {
        return []
      }
    },
    readSysfsText: readTrimmed,
    realpath: safeRealpath,
    listSymlinks: listSymlinkTargets,
    isReadable(path: string) {
      try { accessSync(path, constants.R_OK); return true }
      catch { return false }
    },
    isModemManagerActive: checkModemManager,
    isDialoutMember: checkDialoutMember,
    ...overrides,
  }
}

function createLinuxAdapters(): UsbScanAdapters {
  return createLinuxUsbAdapters()
}

function findUsbAttributes(ttyName: string, adapters: UsbScanAdapters) {
  const devicePath = adapters.realpath(`/sys/class/tty/${ttyName}/device`)
  if (!devicePath) return { vendorId: null, productId: null, manufacturer: null, product: null, serial: null, usbDevicePath: null, interfaceNumber: null }
  let interfaceNumber: string | null = null
  let current = devicePath
  for (let depth = 0; depth < 6; depth++) {
    interfaceNumber ??= adapters.readSysfsText(`${current}/bInterfaceNumber`)
    const vendorId = adapters.readSysfsText(`${current}/idVendor`)
    const productId = adapters.readSysfsText(`${current}/idProduct`)
    if (vendorId && productId) {
      return {
        vendorId: vendorId.toLowerCase(),
        productId: productId.toLowerCase(),
        manufacturer: adapters.readSysfsText(`${current}/manufacturer`),
        product: adapters.readSysfsText(`${current}/product`),
        serial: adapters.readSysfsText(`${current}/serial`),
        usbDevicePath: current,
        interfaceNumber,
      }
    }
    const parent = current.replace(/\/[^/]+$/, '')
    if (!parent || parent === current || parent === '/sys') break
    current = parent
  }
  return { vendorId: null, productId: null, manufacturer: null, product: null, serial: null, usbDevicePath: null, interfaceNumber }
}

/** Read-only Linux USB serial discovery for Holybro Pixhawk 6C/6X and ArduPilot controllers. */
export function discoverSerialControllers(adapters: UsbScanAdapters = createLinuxAdapters()): SerialDiscoveryReport {
  if (adapters.platform !== 'linux') {
    return {
      kind: 'x500-usb-discovery-v1',
      platform: adapters.platform,
      supported: false,
      devices: [],
      controllers: [],
      usbUartAdapters: [],
      uniqueController: null,
      ambiguous: false,
      duplicateSerialZero: false,
      modemManagerActive: null,
      dialoutMember: null,
      warnings: ['Direct USB serial telemetry runs on Linux (your Raspberry Pi 5).'],
    }
  }

  const byId = adapters.listSymlinks('/dev/serial/by-id')
  const byPath = adapters.listSymlinks('/dev/serial/by-path')
  const ttys = adapters.listTtys()

  const devices: DiscoveredSerialDevice[] = ttys.map((ttyName) => {
    const devPath = `/dev/${ttyName}`
    const byIdPaths = byId.filter(item => item.targetPath === devPath).map(item => item.linkPath).sort()
    const byPathPaths = byPath.filter(item => item.targetPath === devPath).map(item => item.linkPath).sort()
    const attrs = findUsbAttributes(ttyName, adapters)
    const recognized = identifyFlightControllerUsb(attrs.vendorId, attrs.productId, attrs.product)
    const preferredPath = byIdPaths[0] ?? byPathPaths[0] ?? devPath
    return {
      ttyName,
      devPath,
      preferredPath,
      byIdPaths,
      byPathPaths,
      vendorId: attrs.vendorId,
      productId: attrs.productId,
      manufacturer: attrs.manufacturer,
      product: attrs.product,
      serial: attrs.serial,
      usbDevicePath: attrs.usbDevicePath,
      interfaceNumber: attrs.interfaceNumber,
      readable: adapters.isReadable(devPath),
      recognized,
    }
  })

  const rawControllers = devices.filter(d => d.recognized?.kind === 'flight-controller')
  // Group multi-interface CDC-ACM ports (e.g. CubeOrange / ArduPilot ChibiOS if00 + if02) by physical USB device.
  const groupedControllers = new Map<string, DiscoveredSerialDevice[]>()
  for (const device of rawControllers) {
    const key = device.usbDevicePath ?? device.devPath
    const bucket = groupedControllers.get(key)
    if (bucket) bucket.push(device)
    else groupedControllers.set(key, [device])
  }
  const parseInterfaceHex = (device: DiscoveredSerialDevice): number => {
    const raw = device.interfaceNumber ?? (device.preferredPath.includes('-if00') ? '00' : 'ff')
    const parsed = Number.parseInt(raw, 16)
    return Number.isFinite(parsed) ? parsed : 0xFF
  }
  const rawSelectedControllers = [...groupedControllers.values()].map((group) => {
    if (group.length === 1) return group[0]!
    return [...group].sort((a, b) => {
      return (parseInterfaceHex(a) - parseInterfaceHex(b)) || a.ttyName.localeCompare(b.ttyName, undefined, { numeric: true })
    })[0]!
  })
  const serialCounts = new Map<string, number>()
  for (const controller of rawSelectedControllers) {
    if (!controller.serial) continue
    const key = /^0+$/.test(controller.serial) ? '0' : controller.serial
    serialCounts.set(key, (serialCounts.get(key) ?? 0) + 1)
  }
  const duplicateSerialZero = (serialCounts.get('0') ?? 0) > 1
  const disambiguatePreferredPath = (device: DiscoveredSerialDevice): DiscoveredSerialDevice => {
    if (!device.serial) return device
    const key = /^0+$/.test(device.serial) ? '0' : device.serial
    if ((serialCounts.get(key) ?? 0) <= 1) return device
    return {
      ...device,
      preferredPath: device.byPathPaths[0] ?? device.devPath,
    }
  }
  const finalDevices = devices.map(disambiguatePreferredPath)
  const controllers = rawSelectedControllers.map(disambiguatePreferredPath)
  const usbUartAdapters = finalDevices.filter(d => d.recognized?.kind === 'usb-uart')
  const ambiguous = controllers.length > 1
  const uniqueController = controllers.length === 1 && !ambiguous ? controllers[0]! : null
  const modemManagerActive = adapters.isModemManagerActive()
  const dialoutMember = adapters.isDialoutMember()

  const warnings: string[] = []
  if (modemManagerActive === true) {
    warnings.push('ModemManager is active and can probe Pixhawk CDC-ACM ports for 10 to 15 seconds on plug-in. Disable ModemManager or install the Pixhawk udev rule (--print-udev).')
  }
  if (dialoutMember === false) {
    warnings.push('Current user is not in the dialout group. Run: sudo usermod -aG dialout $USER (then log out and back in).')
  }
  if (duplicateSerialZero) {
    warnings.push('Multiple Pixhawk controllers report USB serial "0" and can collide in /dev/serial/by-id. Keep only one verified aircraft connected per bench session.')
  }
  else if (ambiguous) {
    warnings.push('Multiple flight controllers are connected. Unplug extra controllers or pass an explicit --serial path after verifying physical cable association.')
  }
  for (const device of devices) {
    if (device.recognized?.kind === 'bootloader') {
      warnings.push(`${device.devPath} is in ${device.recognized.label}. Wait for firmware boot before opening telemetry.`)
    }
    if (device.recognized?.kind === 'flight-controller' && !device.readable) {
      warnings.push(`${device.devPath} (${device.recognized.label}) is not readable by this user. Check dialout group permissions.`)
    }
  }

  return {
    kind: 'x500-usb-discovery-v1',
    platform: adapters.platform,
    supported: true,
    devices: finalDevices,
    controllers,
    usbUartAdapters,
    uniqueController,
    ambiguous,
    duplicateSerialZero,
    modemManagerActive,
    dialoutMember,
    warnings,
  }
}
