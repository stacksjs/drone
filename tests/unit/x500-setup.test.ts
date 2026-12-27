import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { copyFileSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { expect, test } from 'bun:test'
import { createSerialStream } from '../../resources/functions/drone/drivers/serial-stream'
import { encodeFrame } from '../../resources/functions/drone/mavlink'
import { formatX500BenchCheck, runX500BenchCheck } from '../../resources/functions/drone/x500/bench-check'
import { runX500BenchSnapshot } from '../../resources/functions/drone/x500/bench-session'
import { estimateX500Budget, formatX500BudgetEstimate } from '../../resources/functions/drone/x500/budget'
import { formatX500CameraTestReport, runX500CameraTest } from '../../resources/functions/drone/x500/camera-test'
import type { DoctorProbes } from '../../resources/functions/drone/x500/doctor'
import { expectedImx500ModelPath, formatX500DoctorReport, publicX500Readiness, runX500Doctor } from '../../resources/functions/drone/x500/doctor'
import { bootstrapDroneEnv, inspectDroneEnv } from '../../resources/functions/drone/x500/env'
import { x500ReadinessResponse } from '../../resources/functions/drone/x500/http'
import { explainPx4Concerns, formatPiSystemdUnit, formatX500ParamsReference, formatX500UdevRules, generatePx4FixParams, reviewPx4ParamsText } from '../../resources/functions/drone/x500/px4-profile'
import { parseSerialReceiptText, reviewSerialReceipt } from '../../resources/functions/drone/x500/receipt-review'
import { formatX500RegionGuide } from '../../resources/functions/drone/x500/regions'
import type { UsbScanAdapters } from '../../resources/functions/drone/x500/usb'
import { discoverSerialControllers, identifyFlightControllerUsb } from '../../resources/functions/drone/x500/usb'

const validPx4Params = [
  '# Onboard parameters for Vehicle 1',
  '# Stack: PX4 Pro',
  '# Version: 1.18.0 Stable',
  '# Vehicle-Id Component-Id Name Value Type',
  '1\t1\tMAV_SYS_ID\t1\t6',
  '1\t1\tMAV_COMP_ID\t1\t6',
  '1\t1\tSYS_AUTOSTART\t4019\t6',
  '1\t1\tSYS_USB_AUTO\t2\t6',
  '1\t1\tUSB_MAV_MODE\t2\t6',
  '1\t1\tMAV_TYPE\t2\t6',
  '1\t1\tCOM_RC_IN_MODE\t0\t6',
  '1\t1\tCOM_RC_LOSS_T\t0.5\t9',
  '1\t1\tCOM_FAIL_ACT_T\t5.0\t9',
  '1\t1\tCOM_RCL_EXCEPT\t0\t6',
  '1\t1\tNAV_RCL_ACT\t2\t6',
  '1\t1\tBAT1_SOURCE\t0\t6',
  '1\t1\tBAT1_V_CHANNEL\t-1\t6',
  '1\t1\tBAT1_N_CELLS\t4\t6',
  '1\t1\tBAT1_CAPACITY\t5000\t9',
  '1\t1\tBAT1_V_DIV\t18.182\t9',
  '1\t1\tBAT1_A_PER_V\t36.364\t9',
  '1\t1\tBAT_V_OFFS_CURR\t0\t9',
  '1\t1\tBAT1_I_OVERWRITE\t0\t9',
].join('\n')

test('bootstrapDroneEnv creates private .env, generates keys once, and supports camera token rotation', () => {
  const dir = mkdtempSync(join(tmpdir(), 'drone-x500-env-'))
  try {
    writeFileSync(join(dir, '.env.example'), 'APP_NAME=Drone\nAPP_KEY=\nPORT=3000\nDRONE_CAMERA_TOKEN=\n')
    expect(inspectDroneEnv(dir).exists).toBe(false)

    const first = bootstrapDroneEnv({ rootDir: dir })
    expect(first.created).toBe(true)
    expect(first.generatedAppKey).toBe(true)
    expect(first.generatedCameraToken).toBe(true)
    expect(first.newlyGeneratedCameraToken).toMatch(/^[0-9a-f]{64}$/)
    expect(first.inspection.hasAppKey).toBe(true)
    expect(first.inspection.cameraTokenValid).toBe(true)
    expect(first.inspection.cameraTokenLength).toBe(64)
    expect(JSON.stringify(first.inspection)).not.toContain(first.newlyGeneratedCameraToken!)
    if (process.platform !== 'win32') {
      expect(statSync(join(dir, '.env')).mode & 0o077).toBe(0)
    }

    const second = bootstrapDroneEnv({ rootDir: dir })
    expect(second.created).toBe(false)
    expect(second.generatedAppKey).toBe(false)
    expect(second.generatedCameraToken).toBe(false)
    expect(second.newlyGeneratedCameraToken).toBeUndefined()

    const rotated = bootstrapDroneEnv({ rootDir: dir, rotateCameraToken: true })
    expect(rotated.generatedAppKey).toBe(false)
    expect(rotated.generatedCameraToken).toBe(true)
    expect(rotated.newlyGeneratedCameraToken).not.toBe(first.newlyGeneratedCameraToken)
    const content = readFileSync(join(dir, '.env'), 'utf8')
    expect(content).toContain(`DRONE_CAMERA_TOKEN=${rotated.newlyGeneratedCameraToken}`)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('USB discovery identifies Pixhawk 6C/6X cleanly and refuses ambiguous duplicate serial 0', () => {
  expect(identifyFlightControllerUsb('3185', '0038')?.label).toContain('Pixhawk 6C')
  expect(identifyFlightControllerUsb('3185', '0035')?.label).toContain('Pixhawk 6X')
  expect(identifyFlightControllerUsb('3185', '0038', 'PX4 Bootloader')?.kind).toBe('bootloader')
  expect(identifyFlightControllerUsb('10c4', 'ea60')?.kind).toBe('usb-uart')

  const singleAdapters: UsbScanAdapters = {
    platform: 'linux',
    listTtys: () => ['ttyACM0'],
    realpath: p => p === '/sys/class/tty/ttyACM0/device' ? '/sys/devices/usb1/1-1/1-1:1.0' : null,
    readSysfsText: (p) => {
      const map: Record<string, string> = {
        '/sys/devices/usb1/1-1/idVendor': '3185',
        '/sys/devices/usb1/1-1/idProduct': '0038',
        '/sys/devices/usb1/1-1/manufacturer': 'Holybro',
        '/sys/devices/usb1/1-1/product': 'Pixhawk6C',
        '/sys/devices/usb1/1-1/serial': '0',
      }
      return map[p] ?? null
    },
    listSymlinks: dir => dir === '/dev/serial/by-id'
      ? [{ linkPath: '/dev/serial/by-id/usb-Holybro_Pixhawk6C_0-if00', targetPath: '/dev/ttyACM0' }]
      : [],
    isReadable: () => true,
    isModemManagerActive: () => false,
    isDialoutMember: () => true,
  }

  const single = discoverSerialControllers(singleAdapters)
  expect(single.supported).toBe(true)
  expect(single.ambiguous).toBe(false)
  expect(single.uniqueController?.preferredPath).toBe('/dev/serial/by-id/usb-Holybro_Pixhawk6C_0-if00')
  expect(single.uniqueController?.recognized?.suggestedDriver).toBe('px4')
  expect(single.warnings).toEqual([])

  const duplicate = discoverSerialControllers({
    ...singleAdapters,
    listTtys: () => ['ttyACM0', 'ttyACM1'],
    realpath: p => p.includes('ttyACM0') ? '/sys/devices/usb1/1-1/1-1:1.0' : '/sys/devices/usb1/1-2/1-2:1.0',
    readSysfsText: (p) => {
      if (p.endsWith('idVendor')) return '3185'
      if (p.endsWith('idProduct')) return '0038'
      if (p.endsWith('serial')) return '0'
      return null
    },
    isReadable: () => false,
    isModemManagerActive: () => true,
    isDialoutMember: () => false,
  })
  expect(duplicate.ambiguous).toBe(true)
  expect(duplicate.duplicateSerialZero).toBe(true)
  expect(duplicate.uniqueController).toBeNull()
  expect(duplicate.warnings.some(w => w.includes('ModemManager'))).toBe(true)
  expect(duplicate.warnings.some(w => w.includes('dialout'))).toBe(true)
  expect(duplicate.warnings.some(w => w.includes('serial "0"'))).toBe(true)

  const nonLinux = discoverSerialControllers({ ...singleAdapters, platform: 'darwin' })
  expect(nonLinux.supported).toBe(false)
  expect(nonLinux.uniqueController).toBeNull()
})

test('runX500Doctor validates healthy Pi 5, flags power/group issues, and skips Pi hardware on macOS', () => {
  const healthyPower: Record<string, string> = {
    max_current: '00001388',
    usb_max_current_enable: '00000001',
    usb_over_current_detected: '00000000',
    power_reset: '00000008',
    usbpd_power_data_objects: '0a0191f40002d12c0003c0e10004b0b4000000000000000000000000',
  }
  const healthyProbes: DoctorProbes = {
    platform: 'linux',
    arch: 'arm64',
    kernel: '6.12.0-rpi-2712',
    bunVersion: '1.4.4',
    uid: 1000,
    readText: (p) => {
      if (p === '/proc/device-tree/model') return 'Raspberry Pi 5 Model B Rev 1.0\0'
      if (p === '/proc/meminfo') return 'MemTotal: 8000000 kB\nMemAvailable: 6400000 kB\nSwapTotal: 2048 kB\nSwapFree: 2048 kB\nCmaTotal: 524288 kB\nCmaFree: 400000 kB\n'
      return null
    },
    readBytes: (p) => {
      if (p === expectedImx500ModelPath) return new Uint8Array([1, 2, 3, 4])
      const prefix = '/proc/device-tree/chosen/power/'
      if (p.startsWith(prefix)) {
        const hex = healthyPower[p.slice(prefix.length)]
        return hex ? Buffer.from(hex, 'hex') : null
      }
      return null
    },
    fileExists: p => p === expectedImx500ModelPath,
    runCommand: (cmd, args) => {
      if (cmd === '/usr/bin/vcgencmd' && args[0] === 'get_throttled') return { ok: true, stdout: 'throttled=0x0\n', stderr: '' }
      if (cmd === '/usr/bin/vcgencmd' && args[0] === 'measure_temp') return { ok: true, stdout: "temp=48.2'C\n", stderr: '' }
      if (cmd === '/usr/bin/vcgencmd' && args[0] === 'pmic_read_adc') return { ok: true, stdout: 'EXT5V_V volt(24)=5.11000000V\n', stderr: '' }
      if (cmd === '/usr/bin/python3') return { ok: true, stdout: 'ok\n', stderr: '' }
      if (cmd === 'rpicam-hello') return { ok: true, stdout: '0 : imx500 [4056x3040 10-bit RGGB]\n', stderr: '' }
      return { ok: false, stdout: '', stderr: '' }
    },
    envInspection: () => ({
      envPath: '/home/pi/drone/.env',
      exists: true,
      hasAppKey: true,
      hasCameraToken: true,
      cameraTokenLength: 64,
      cameraTokenValid: true,
      port: '3000',
      apiPort: '3008',
      permissionsOk: true,
      modeOctal: '0600',
    }),
    usbDiscovery: () => ({
      kind: 'x500-usb-discovery-v1',
      platform: 'linux',
      supported: true,
      devices: [],
      usbUartAdapters: [],
      controllers: [{
        ttyName: 'ttyACM0',
        devPath: '/dev/ttyACM0',
        preferredPath: '/dev/serial/by-id/usb-Holybro_Pixhawk6C_0-if00',
        byIdPaths: ['/dev/serial/by-id/usb-Holybro_Pixhawk6C_0-if00'],
        byPathPaths: [],
        vendorId: '3185',
        productId: '0038',
        manufacturer: 'Holybro',
        product: 'Pixhawk6C',
        serial: '0',
        readable: true,
        recognized: identifyFlightControllerUsb('3185', '0038'),
      }],
      uniqueController: {
        ttyName: 'ttyACM0',
        devPath: '/dev/ttyACM0',
        preferredPath: '/dev/serial/by-id/usb-Holybro_Pixhawk6C_0-if00',
        byIdPaths: ['/dev/serial/by-id/usb-Holybro_Pixhawk6C_0-if00'],
        byPathPaths: [],
        vendorId: '3185',
        productId: '0038',
        manufacturer: 'Holybro',
        product: 'Pixhawk6C',
        serial: '0',
        readable: true,
        recognized: identifyFlightControllerUsb('3185', '0038'),
      },
      ambiguous: false,
      duplicateSerialZero: false,
      modemManagerActive: false,
      dialoutMember: true,
      warnings: [],
    }),
    groups: () => ['pi', 'dialout', 'video'],
    cameraPython: '/usr/bin/python3',
  }

  const report = runX500Doctor({ probes: healthyProbes })
  expect(report.host.isPi5).toBe(true)
  expect(report.counts.fail).toBe(0)
  expect(report.physicalFlightEnabled).toBe(false)
  expect(formatX500DoctorReport(report)).toContain('Raspberry Pi 5 Model B Rev 1.0')

  const pub = publicX500Readiness(report)
  expect(pub.physicalFlightEnabled).toBe(false)
  expect(pub.usb.uniqueLabel).toContain('Pixhawk 6C')
  expect(JSON.stringify(pub)).not.toContain('/home/pi/drone/.env')

  const macReport = runX500Doctor({
    probes: {
      ...healthyProbes,
      platform: 'darwin',
      readText: () => null,
      usbDiscovery: () => discoverSerialControllers({
        platform: 'darwin',
        listTtys: () => [],
        readSysfsText: () => null,
        realpath: () => null,
        listSymlinks: () => [],
        isReadable: () => false,
        isModemManagerActive: () => null,
        isDialoutMember: () => null,
      }),
    },
  })
  expect(macReport.counts.fail).toBe(0)
  expect(macReport.counts.skip).toBe(3)
  expect(macReport.overall).toBe('ready')
})

test('PX4 browser-safe params reviewer and reference generators produce exact guidance', () => {
  const clean = reviewPx4ParamsText(validPx4Params, { pm02: true })
  expect(clean.concerns).toEqual([])
  expect(clean.guidance).toEqual([])
  expect(clean.physicalFlightEnabled).toBe(false)
  expect(clean.battery?.cells).toBe(4)

  const passiveUsb = reviewPx4ParamsText(
    validPx4Params.replace('SYS_USB_AUTO\t2', 'SYS_USB_AUTO\t1').replace('COM_RC_IN_MODE\t0', 'COM_RC_IN_MODE\t3'),
    { pm02: true },
  )
  expect(passiveUsb.concerns).toEqual(['manual-source-is-not-rc-only', 'usb-waits-for-host-bytes'])
  const guides = explainPx4Concerns(passiveUsb.concerns)
  expect(guides[0]?.parameter).toBe('COM_RC_IN_MODE')
  expect(guides[1]?.parameter).toBe('SYS_USB_AUTO')
  expect(guides[1]?.recommendedValue).toBe('2')

  expect(formatX500ParamsReference({ controller: 'pixhawk-6c', pm02: true })).toContain('SYS_USB_AUTO')
  expect(formatX500ParamsReference({ controller: 'pixhawk-6x' })).toContain('3185:0035')
  expect(formatX500UdevRules()).toContain('ID_MM_DEVICE_IGNORE')
  expect(formatPiSystemdUnit({ workdir: '/home/pi/drone' })).toContain('WorkingDirectory=/home/pi/drone')
})

test('runX500BenchCheck reviews both a .params file and a multi-file bench folder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'drone-x500-bench-'))
  try {
    const paramsPath = join(dir, 'vehicle.params')
    writeFileSync(paramsPath, validPx4Params)
    const fixturesDir = resolve(import.meta.dir, '../fixtures')
    if (existsSync(join(fixturesDir, 'px4-position.csv'))) {
      copyFileSync(join(fixturesDir, 'px4-position.csv'), join(dir, 'bench_vehicle_local_position_0.csv'))
    }
    if (existsSync(join(fixturesDir, 'installed-mass.csv'))) {
      copyFileSync(join(fixturesDir, 'installed-mass.csv'), join(dir, 'installed-mass.csv'))
    }

    const single = await runX500BenchCheck(paramsPath, { pm02: true })
    expect(single.mode).toBe('params-file')
    expect(single.overall).toBe('pass')
    expect(single.physicalFlightEnabled).toBe(false)

    const folder = await runX500BenchCheck(dir, { pm02: true })
    expect(folder.mode).toBe('folder')
    expect(folder.items.find(i => i.id === 'px4-params')?.status).toBe('pass')
    expect(formatX500BenchCheck(folder)).toContain('X500 Bench Evidence Check')
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('x500ReadinessResponse returns private no-store readiness JSON', async () => {
  const response = x500ReadinessResponse()
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  const payload = await response.json() as { kind: string, physicalFlightEnabled: boolean }
  expect(payload.kind).toBe('x500-readiness-v1')
  expect(payload.physicalFlightEnabled).toBe(false)
})

test('x500 CLI commands work cleanly through bin/drone.ts', () => {
  const dir = mkdtempSync(join(tmpdir(), 'drone-x500-cli-'))
  try {
    const runCli = (...args: string[]) => spawnSync(
      process.execPath,
      ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', ...args],
      { encoding: 'utf8', timeout: 30000 },
    )

    const ref = runCli('x500:check', '--params-reference', '--pm02')
    expect(ref.status).toBe(0)
    expect(ref.stdout).toContain('SYS_USB_AUTO')
    expect(ref.stdout).toContain('BAT1_V_DIV')

    const udev = runCli('x500:setup', '--print-udev')
    expect(udev.status).toBe(0)
    expect(udev.stdout).toContain('3185')
    expect(udev.stdout).toContain('ID_MM_DEVICE_IGNORE')

    const paramsPath = join(dir, 'vehicle.params')
    writeFileSync(paramsPath, validPx4Params)
    const ok = runCli('x500:check', paramsPath, '--pm02', '--json')
    expect(ok.status).toBe(0)
    expect(JSON.parse(ok.stdout).overall).toBe('pass')

    writeFileSync(paramsPath, validPx4Params.replace('SYS_USB_AUTO\t2', 'SYS_USB_AUTO\t1'))
    const review = runCli('x500:check', paramsPath, '--pm02', '--json')
    expect(review.status).toBe(2)
    expect(JSON.parse(review.stdout).overall).toBe('review')

    const fixPatch = runCli('x500:check', paramsPath, '--print-fix-params')
    expect(fixPatch.status).toBe(0)
    expect(fixPatch.stdout).toContain('1\t1\tSYS_USB_AUTO\t2\t6')

    const massSheet = join(dir, 'starter-mass.csv')
    const initMass = runCli('x500:check', '--init-mass-sheet', massSheet)
    expect(initMass.status).toBe(0)
    expect(readFileSync(massSheet, 'utf8')).toContain('installed-mass-v1,bench')

    const budget = runCli('x500:budget', '--json')
    expect(budget.status).toBe(0)
    expect(JSON.parse(budget.stdout).kind).toBe('x500-budget-estimate-v1')

    const cam = runCli('x500:camera-test', '--json')
    const camReport = JSON.parse(cam.stdout) as { kind: string, overall: 'pass' | 'review' | 'fail', steps: { id: string, status: string }[] }
    expect(camReport.kind).toBe('x500-camera-test-v1')
    expect(camReport.steps.find(step => step.id === 'replay-pipeline')?.status).toBe('pass')
    // Only Linux checks for a real camera, so a Linux host without one correctly reports what is missing.
    if (process.platform === 'linux') expect(camReport.steps.map(step => step.id)).toContain('sensor-detect')
    else expect(camReport.overall).toBe('pass')
    expect(cam.status).toBe({ pass: 0, review: 2, fail: 1 }[camReport.overall])

    const benchOut = join(dir, 'bench-run')
    const bench = runCli('x500:bench', '--output', benchOut, '--json')
    expect([0, 2]).toContain(bench.status ?? -1)
    expect(existsSync(join(benchOut, 'BENCH-REPORT.md'))).toBe(true)
    expect(existsSync(join(benchOut, 'summary.json'))).toBe(true)

    const regionEu = runCli('x500:setup', '--region', 'eu')
    expect(regionEu.status).toBe(0)
    expect(regionEu.stdout).toContain('433 MHz')
    expect(regionEu.stdout).toContain('LBA')
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
}, 60000)

test('serial stream liveStatus reports indoor heartbeats before GPS position arrives', () => {
  let now = 1000
  const stream = createSerialStream({ driver: 'px4', now: () => now })
  const hbPayload = new Uint8Array(9)
  hbPayload.set([2, 12, 129, 4, 3], 4)
  stream.push(encodeFrame(0, hbPayload, 1, 1, 1))
  now = 1250
  const live = stream.liveStatus()
  expect(live.heartbeats).toBe(1)
  expect(live.positions).toBe(0)
  expect(live.heartbeatAgeMs).toBe(250)
  expect(live.positionAgeMs).toBeNull()
  stream.close()
})

test('regional guides separate US 915 MHz/FCC/FAA from Germany/EU 433 MHz/LBT/LBA', () => {
  const us = formatX500RegionGuide('us')
  expect(us).toContain('915 MHz')
  expect(us).toContain('FAA')
  const de = formatX500RegionGuide('eu-de')
  expect(de).toContain('433 MHz')
  expect(de).toContain('LBT')
  expect(de).toContain('Drohnen-Haftpflichtversicherung')
})

test('estimateX500Budget checks 4S limits, thrust-to-weight, PM02 lead ratings and hover estimate', () => {
  const baseline = estimateX500Budget()
  expect(baseline.mass.totalGrams).toBe(1699)
  expect(baseline.propulsion.thrustToWeight).toBeGreaterThan(2.5)
  expect(baseline.power.estimatedHoverMinutes).toBeGreaterThan(10)
  expect(baseline.measuredEndurance).toBe(false)
  expect(baseline.physicalFlightEnabled).toBe(false)
  expect(formatX500BudgetEstimate(baseline)).toContain('1699 g')

  const bad6s = estimateX500Budget({ batteryCells: 6, extraPayloadGrams: 1500 })
  expect(bad6s.status).toBe('over-limit')
  expect(bad6s.warnings.some(w => w.code === 'non-4s-battery')).toBe(true)
  expect(bad6s.warnings.some(w => w.code === 'low-thrust-margin')).toBe(true)
})

test('reviewSerialReceipt diagnoses healthy, zero-byte, generic-vehicle and gap receipts', () => {
  const healthy = reviewSerialReceipt({
    kind: 'serial-receipt-v1',
    driver: 'px4',
    baud: 230400,
    durationMs: 10000,
    reason: 'stopped',
    settingsRestored: true,
    input: { bytes: 50000, decodedFrames: 360, otherSourceHeartbeats: 0, otherAutopilotHeartbeats: 0, genericVehicleHeartbeats: 0, otherVehicleHeartbeats: 0 },
    heartbeat: { count: 10, meanHz: 1 },
    sysStatus: { count: 50, meanHz: 5 },
    knownBattery: { count: 50, meanHz: 5 },
    localPositionNed: { count: 300, meanHz: 30 },
    unknownBatteryCount: 0,
    jointFreshness: { firstFreshMs: 200, freshMs: 9800, recoveredGaps: 0, longestRecoveredGapMs: 0 },
    positionTiming: { maxLagGrowthMs: 15 },
  })
  expect(healthy.verdict).toBe('healthy')
  expect(healthy.freshness.overallPercent).toBe(98)

  const silentJsonl = [
    JSON.stringify({ kind: 'serial-open-v1', driver: 'px4' }),
    JSON.stringify({
      kind: 'serial-receipt-v1',
      driver: 'px4',
      baud: 115200,
      durationMs: 5000,
      reason: 'stopped',
      settingsRestored: true,
      input: { bytes: 0, decodedFrames: 0, otherSourceHeartbeats: 0, otherAutopilotHeartbeats: 0, genericVehicleHeartbeats: 0, otherVehicleHeartbeats: 0 },
      heartbeat: { count: 0, meanHz: null },
      sysStatus: { count: 0, meanHz: null },
      knownBattery: { count: 0, meanHz: null },
      localPositionNed: { count: 0, meanHz: null },
      unknownBatteryCount: 0,
      jointFreshness: { firstFreshMs: null, freshMs: 0, recoveredGaps: 0, longestRecoveredGapMs: 0 },
      positionTiming: { maxLagGrowthMs: null },
    }),
  ].join('\n')
  const silent = reviewSerialReceipt(silentJsonl)
  expect(silent.verdict).toBe('no-telemetry')
  expect(silent.findings.some(f => f.action?.includes('SYS_USB_AUTO = 2'))).toBe(true)

  const generic = reviewSerialReceipt({
    kind: 'serial-receipt-v1',
    driver: 'px4',
    baud: 115200,
    durationMs: 5000,
    reason: 'stopped',
    settingsRestored: true,
    input: { bytes: 1000, decodedFrames: 20, otherSourceHeartbeats: 0, otherAutopilotHeartbeats: 0, genericVehicleHeartbeats: 5, otherVehicleHeartbeats: 0 },
    heartbeat: { count: 0, meanHz: null },
    sysStatus: { count: 0, meanHz: null },
    knownBattery: { count: 0, meanHz: null },
    localPositionNed: { count: 0, meanHz: null },
    unknownBatteryCount: 0,
    jointFreshness: { firstFreshMs: null, freshMs: 0, recoveredGaps: 0, longestRecoveredGapMs: 0 },
    positionTiming: { maxLagGrowthMs: null },
  })
  expect(generic.findings.some(f => f.action?.includes('SYS_AUTOSTART = 4019'))).toBe(true)
})

test('generatePx4FixParams omits battery calibration by default and includes it on opt-in', () => {
  const withoutBatt = generatePx4FixParams(['usb-waits-for-host-bytes', 'review-BAT1_V_DIV'])
  expect(withoutBatt.count).toBe(1)
  expect(withoutBatt.lines).toEqual(['1\t1\tSYS_USB_AUTO\t2\t6'])

  const withBatt = generatePx4FixParams(['usb-waits-for-host-bytes', 'review-BAT1_V_DIV'], { includeBattery: true })
  expect(withBatt.count).toBe(2)
  expect(withBatt.lines).toContain('1\t1\tBAT1_V_DIV\t18.182\t9')
})

test('runX500BenchSnapshot and runX500CameraTest verify replay pipelines cleanly', async () => {
  const cam = await runX500CameraTest()
  expect(cam.steps.find(s => s.id === 'replay-pipeline')?.status).toBe('pass')
  expect(formatX500CameraTestReport(cam)).toContain('Pi AI Camera (IMX500) Self-Test')

  const dir = mkdtempSync(join(tmpdir(), 'drone-x500-snap-'))
  try {
    const out = join(dir, 'snapshot')
    const snap = await runX500BenchSnapshot({ outputDir: out })
    expect(snap.simulationSmoke.passed).toBe(true)
    expect(snap.physicalFlightEnabled).toBe(false)
    expect(readFileSync(join(out, 'BENCH-REPORT.md'), 'utf8')).toContain('Autonomy & Safety Gate Smoke Check')
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Chunk 4 X500 hardening: dual-CDC-ACM grouping, env comments/symlinks, readiness redaction, udev ModemManager, and RC PX4 versions', () => {
  // 1. Dual-CDC-ACM ArduPilot ChibiOS controller on one USB device is grouped as one controller (not ambiguous).
  const dual = discoverSerialControllers({
    platform: 'linux',
    listTtys: () => ['ttyACM0', 'ttyACM1'],
    realpath: p => p.includes('ttyACM0') ? '/sys/devices/usb1/1-1/1-1:1.0' : '/sys/devices/usb1/1-1/1-1:1.2',
    readSysfsText: (p) => {
      if (p === '/sys/devices/usb1/1-1/1-1:1.0/bInterfaceNumber') return '00'
      if (p === '/sys/devices/usb1/1-1/1-1:1.2/bInterfaceNumber') return '02'
      if (p === '/sys/devices/usb1/1-1/idVendor') return '1209'
      if (p === '/sys/devices/usb1/1-1/idProduct') return '5740'
      if (p === '/sys/devices/usb1/1-1/serial') return '0'
      return null
    },
    listSymlinks: () => [],
    isReadable: () => true,
    isModemManagerActive: () => false,
    isDialoutMember: () => true,
  })
  expect(dual.ambiguous).toBe(false)
  expect(dual.duplicateSerialZero).toBe(false)
  expect(dual.controllers.length).toBe(1)
  expect(dual.uniqueController?.ttyName).toBe('ttyACM0')

  // 2. .env strips inline # comments, handles export prefix, and refuses symlinks.
  const dir = mkdtempSync(join(tmpdir(), 'drone-x500-env-hardening-'))
  try {
    writeFileSync(join(dir, '.env'), 'export APP_KEY=base64:1234567890abcdef\nDRONE_CAMERA_TOKEN=short # replace with 32+ char token\n')
    const inspected = inspectDroneEnv(dir)
    expect(inspected.hasAppKey).toBe(true)
    expect(inspected.cameraTokenLength).toBe(5)
    expect(inspected.cameraTokenValid).toBe(false)

    const linkDir = mkdtempSync(join(tmpdir(), 'drone-x500-symlink-'))
    try {
      symlinkSync(join(dir, '.env'), join(linkDir, '.env'))
      expect(() => inspectDroneEnv(linkDir)).toThrow('symlink')
      expect(() => bootstrapDroneEnv({ rootDir: linkDir })).toThrow('symlink')
    }
    finally {
      rmSync(linkDir, { recursive: true, force: true })
    }
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }

  // 3. publicX500Readiness scrubs /dev/serial/by-id serials, hostnames, paths, and exact token length.
  const doctorWithLeaks = runX500Doctor({
    probes: {
      platform: 'linux',
      arch: 'arm64',
      kernel: '6.12.0',
      bunVersion: '1.4.4',
      uid: 1000,
      hostname: 'secret-pi5-host',
      readText: p => p === '/proc/device-tree/model' ? 'Raspberry Pi 5 Model B Rev 1.0'
        : p === '/etc/udev/rules.d/99-drone-pixhawk.rules' ? 'SUBSYSTEM=="usb", ATTRS{idVendor}=="3185", ENV{ID_MM_DEVICE_IGNORE}="1"' : null,
      readBytes: () => null,
      fileExists: () => false,
      runCommand: () => ({ ok: true, stdout: 'libcamera notice\nok\n', stderr: '' }),
      envInspection: () => ({ envPath: '/home/pi/.env', exists: true, hasAppKey: true, hasCameraToken: true, cameraTokenLength: 64, cameraTokenValid: true, port: '3000', apiPort: '3008', permissionsOk: true, modeOctal: '0600' }),
      usbDiscovery: () => ({
        kind: 'x500-usb-discovery-v1',
        platform: 'linux',
        supported: true,
        devices: [],
        usbUartAdapters: [],
        controllers: [{ ttyName: 'ttyACM0', devPath: '/dev/ttyACM0', preferredPath: '/dev/serial/by-id/usb-Holybro_Pixhawk6C_SN123456-if00', byIdPaths: [], byPathPaths: [], vendorId: '3185', productId: '0038', manufacturer: 'Holybro', product: 'Pixhawk6C', serial: 'SN123456', readable: true, recognized: identifyFlightControllerUsb('3185', '0038') }],
        uniqueController: { ttyName: 'ttyACM0', devPath: '/dev/ttyACM0', preferredPath: '/dev/serial/by-id/usb-Holybro_Pixhawk6C_SN123456-if00', byIdPaths: [], byPathPaths: [], vendorId: '3185', productId: '0038', manufacturer: 'Holybro', product: 'Pixhawk6C', serial: 'SN123456', readable: true, recognized: identifyFlightControllerUsb('3185', '0038') },
        ambiguous: false,
        duplicateSerialZero: false,
        modemManagerActive: true,
        dialoutMember: true,
        warnings: [],
      }),
      groups: () => ['pi', 'dialout', 'video'],
      cameraPython: '/usr/bin/python3',
    },
  })
  // Installed udev ignore rule turns ModemManager check to pass, and noisy Python import stdout still passes.
  expect(doctorWithLeaks.checks.find(c => c.id === 'usb-modemmanager')?.status).toBe('pass')
  expect(doctorWithLeaks.checks.find(c => c.id === 'camera-python-packages')?.status).toBe('pass')
  const pubText = JSON.stringify(publicX500Readiness(doctorWithLeaks))
  expect(pubText).not.toContain('SN123456')
  expect(pubText).not.toContain('secret-pi5-host.local')
  expect(pubText).not.toContain('64 chars')
  expect(pubText).not.toContain('/usr/bin/python3')

  // 4. PX4 params parser accepts RC/dev versions (flagging review-firmware-version instead of throwing) and rejects >1 MiB input.
  const rcReview = reviewPx4ParamsText(validPx4Params.replace('1.18.0 Stable', '1.18.0-rc1 (a1b2c3d4)'), { pm02: true })
  expect(rcReview.concerns).toContain('review-firmware-version')
  expect(() => reviewPx4ParamsText('a'.repeat(1024 * 1024 + 1))).toThrow(RangeError)
})

test('Wave 2 Chunk 7 X500 physics, AUW reachability, env dedup, receipt clamps, and region validation', () => {
  // 3S draws MORE hover current for the same mechanical hover power than 4S.
  const b4s = estimateX500Budget({ batteryCells: 4 })
  const b3s = estimateX500Budget({ batteryCells: 3 })
  expect(b3s.power.estimatedHoverWatts).toBeCloseTo(b4s.power.estimatedHoverWatts, 0)
  expect(b3s.propulsion.estimatedHoverCurrentAmps).toBeGreaterThan(b4s.propulsion.estimatedHoverCurrentAmps)

  // Heavy build above 2500 g triggers BOTH low-thrust-margin and above-x500-recommended-auw.
  const heavy = estimateX500Budget({ extraPayloadGrams: 1000 })
  expect(heavy.warnings.some(w => w.code === 'low-thrust-margin')).toBe(true)
  expect(heavy.warnings.some(w => w.code === 'above-x500-recommended-auw')).toBe(true)

  // Invalid piPower throws RangeError.
  expect(() => estimateX500Budget({ piPower: 'invalid-supply' as 'pololu-gpio' })).toThrow(RangeError)

  // Invalid region throws RangeError.
  expect(() => formatX500RegionGuide('mars' as 'us')).toThrow(RangeError)

  // Receipt size cap, impossible timing rejection (W9-4.12), and valid 100% freshness.
  expect(() => reviewSerialReceipt('x'.repeat(2 * 1024 * 1024 + 1))).toThrow(RangeError)
  expect(() => reviewSerialReceipt({
    kind: 'serial-receipt-v1', driver: 'px4', baud: 115200, durationMs: 1000, reason: 'stopped', settingsRestored: true,
    input: { bytes: 1000, decodedFrames: 10 }, heartbeat: { count: 2 }, sysStatus: { count: 2 }, knownBattery: { count: 2 }, localPositionNed: { count: 10 },
    unknownBatteryCount: 0, jointFreshness: { firstFreshMs: 100, freshMs: 5000, recoveredGaps: 0, longestRecoveredGapMs: 0 }, positionTiming: { maxLagGrowthMs: 0 },
  })).toThrow(/exceeds session duration/)
  const fullFresh = reviewSerialReceipt({
    kind: 'serial-receipt-v1', driver: 'px4', baud: 115200, durationMs: 1000, reason: 'stopped', settingsRestored: true,
    input: { bytes: 1000, decodedFrames: 10 }, heartbeat: { count: 2 }, sysStatus: { count: 2 }, knownBattery: { count: 2 }, localPositionNed: { count: 10 },
    unknownBatteryCount: 0, jointFreshness: { firstFreshMs: 0, freshMs: 1000, recoveredGaps: 0, longestRecoveredGapMs: 0 }, positionTiming: { maxLagGrowthMs: 0 },
  })
  expect(fullFresh.freshness.overallPercent).toBe(100)
  expect(fullFresh.freshness.afterStartupPercent).toBe(100)

  // Duplicate keys in .env are deduplicated when rotating camera token so parseEnvEntries sees the new key.
  const dir = mkdtempSync(join(tmpdir(), 'drone-x500-env-dedup-'))
  try {
    writeFileSync(join(dir, '.env'), 'APP_KEY=base64:1234567890abcdef\nDRONE_CAMERA_TOKEN=first\nDRONE_CAMERA_TOKEN=second\n')
    const rotated = bootstrapDroneEnv({ rootDir: dir, rotateCameraToken: true })
    expect(rotated.inspection.cameraTokenValid).toBe(true)
    const content = readFileSync(join(dir, '.env'), 'utf8')
    expect(content.match(/^DRONE_CAMERA_TOKEN=/gm)?.length).toBe(1)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('Wave 3 Chunk 3 X500 hardening: receipt defects, budget physics, systemd escaping, broken symlink and v1.18.0', () => {
  const deadEnd = reviewSerialReceipt({
    kind: 'serial-receipt-v1', driver: 'px4', baud: 115200, durationMs: 10000, reason: 'stopped', settingsRestored: true,
    input: { bytes: 5000, decodedFrames: 40 }, heartbeat: { count: 10 }, sysStatus: { count: 10 }, knownBattery: { count: 10 }, localPositionNed: { count: 10 },
    unknownBatteryCount: 0,
    jointFreshness: { windowMs: 1000, firstFreshMs: 500, freshMs: 2000, recoveredGaps: 0, longestRecoveredGapMs: 0, terminalGapMs: 7500 },
    positionTiming: { maxLagGrowthMs: 0 },
    skipped: { invalidBattery: 2, nonFinitePositionOrVelocity: 1 },
  })
  expect(deadEnd.verdict).toBe('degraded')
  expect(deadEnd.findings.some(f => f.message.includes('dropped permanently'))).toBe(true)
  expect(deadEnd.findings.some(f => f.message.includes('invalidBattery=2'))).toBe(true)

  expect(() => estimateX500Budget({ batteryCells: 4.5 })).toThrow(RangeError)
  const b4s = estimateX500Budget({ batteryCells: 4 })
  const b6s = estimateX500Budget({ batteryCells: 6 })
  expect(b6s.propulsion.estimatedFullThrottleCurrentAmps).toBeGreaterThan(b4s.propulsion.estimatedFullThrottleCurrentAmps * 2)

  expect(() => formatPiSystemdUnit({ workdir: '/home/pi/drone\nExecStartPre=/bin/sh' })).toThrow(RangeError)
  const unit = formatPiSystemdUnit({ workdir: '/home/pi/100%drone' })
  expect(unit).toContain('WorkingDirectory=/home/pi/100%%drone')

  const dir = mkdtempSync(join(tmpdir(), 'drone-x500-env-symlink-'))
  try {
    symlinkSync(join(dir, 'nonexistent-target'), join(dir, '.env'))
    expect(() => inspectDroneEnv(dir)).toThrow(/symlink/i)
    expect(() => bootstrapDroneEnv({ rootDir: dir })).toThrow(/symlink/i)
  }
  finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const wsDir = mkdtempSync(join(tmpdir(), 'drone-x500-env-ws-'))
  try {
    writeFileSync(join(wsDir, '.env'), `APP_KEY=base64:1234567890abcdef\nDRONE_CAMERA_TOKEN="${' '.repeat(40)}"\n`)
    expect(inspectDroneEnv(wsDir).cameraTokenValid).toBe(false)
    // Quoted 30-char token followed by trailing comment must NOT count surrounding quotes toward 32-char minimum
    writeFileSync(join(wsDir, '.env'), `APP_KEY=base64:1234567890abcdef\nDRONE_CAMERA_TOKEN="${'a'.repeat(30)}" # inline comment\n`)
    expect(inspectDroneEnv(wsDir).cameraTokenValid).toBe(false)
    expect(inspectDroneEnv(wsDir).cameraTokenLength).toBe(30)
  }
  finally {
    rmSync(wsDir, { recursive: true, force: true })
  }

  // Systemd WorkingDirectory= must remain unquoted even with spaces, and reject relative paths
  const spacedUnit = formatPiSystemdUnit({ workdir: '/home/pi/my drone', bunPath: '/opt/my bun/bun' })
  expect(spacedUnit).toContain('WorkingDirectory=/home/pi/my drone')
  expect(spacedUnit).not.toContain('WorkingDirectory="/home/pi/my drone"')
  expect(spacedUnit).toContain('ExecStart="/opt/my bun/bun" run dev')
  expect(() => formatPiSystemdUnit({ workdir: 'relative/path' })).toThrow(RangeError)

  // CubePilot bootloader classification
  expect(identifyFlightControllerUsb('2dae', '1011', 'CubeOrange Bootloader')?.kind).toBe('bootloader')

  // BOM-prefixed serial receipt parsing
  const bomReceipt = `\uFEFF${JSON.stringify({ kind: 'serial-receipt-v1', driver: 'px4', reason: 'closed' })}`
  expect(parseSerialReceiptText(bomReceipt).kind).toBe('serial-receipt-v1')
})
