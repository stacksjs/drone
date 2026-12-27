import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, existsSync, readFileSync, realpathSync, statfsSync, statSync } from 'node:fs'
import { open as openAsync, realpath as realpathAsync, stat as statAsync } from 'node:fs/promises'
import { arch, hostname, platform, release } from 'node:os'
import { piBootPower, piReading } from '../agriculture/pi-health'
import { piMemory } from '../agriculture/pi-memory'
import { resolveCameraPython } from '../camera/python'
import { runBoundedHostProcess } from '../../host/process'
import { defaultRpicamHelloBin, maxImx500ModelBytes, piCameraPythonProbeCode, readBoundedRegularBytes } from './camera-probes'
import type { DroneEnvInspection } from './env'
import { inspectDroneEnv } from './env'
import type { SerialDiscoveryReport } from './usb'
import { createLinuxUsbAdapters, discoverSerialControllers, parseModemManagerStatus } from './usb'

export type DoctorCheckStatus = 'pass' | 'warn' | 'fail' | 'skip'
export type DoctorCategory = 'runtime' | 'config' | 'pi5' | 'camera' | 'x500-usb'

export interface X500DoctorCheck {
  readonly id: string
  readonly category: DoctorCategory
  readonly title: string
  readonly status: DoctorCheckStatus
  readonly summary: string
  readonly fix?: string
  readonly details?: Readonly<Record<string, unknown>>
}

export interface X500DoctorReport {
  readonly kind: 'x500-doctor-v1'
  readonly overall: 'ready' | 'review' | 'action-required'
  readonly host: {
    readonly platform: string
    readonly arch: string
    readonly kernel: string
    readonly bunVersion: string
    readonly isPi5: boolean
    readonly boardModel: string | null
  }
  readonly counts: {
    readonly pass: number
    readonly warn: number
    readonly fail: number
    readonly skip: number
  }
  readonly checks: readonly X500DoctorCheck[]
  readonly nextSteps: readonly string[]
  readonly usb: SerialDiscoveryReport
  readonly physicalFlightEnabled: false
}

export interface DoctorProbes {
  readonly platform: string
  readonly arch: string
  readonly kernel: string
  readonly bunVersion: string
  readonly uid: number | null
  readonly readText: (path: string) => string | null
  readonly readBytes: (path: string) => Uint8Array | null
  readonly fileExists: (path: string) => boolean
  readonly runCommand: (cmd: string, args: string[]) => { ok: boolean, stdout: string, stderr: string }
  readonly envInspection: () => DroneEnvInspection
  readonly usbDiscovery: () => SerialDiscoveryReport
  readonly groups: () => string[] | null
  readonly cameraPython: string
  readonly cameraPythonError?: string | null
  readonly freeDiskMiB?: () => number | null
  readonly hostname?: string
}

export const expectedImx500ModelPath = '/usr/share/imx500-models/imx500_network_ssd_mobilenetv2_fpnlite_320x320_pp.rpk'
export const expectedImx500ModelSha256 = 'c7d92dd1e6dce90ac22aa8d34a8f115ed2505021987aa25dcdfad182409d526c'

interface ParsedSemver {
  readonly major: number
  readonly minor: number
  readonly patch: number
  readonly prerelease: boolean
}

function parseSemver(version: string): ParsedSemver | null {
  const match = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/.exec(version.trim())
  if (!match) return null
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] !== undefined,
  }
}

function versionAtLeast(actual: string, minimum: [number, number, number]): boolean {
  const parsed = parseSemver(actual)
  if (!parsed) return false
  const parts = [parsed.major, parsed.minor, parsed.patch]
  for (let i = 0; i < 3; i++) {
    if (parts[i]! > minimum[i]!) return true
    if (parts[i]! < minimum[i]!) return false
  }
  return !parsed.prerelease
}

let cachedModelDigest: { path: string, realPath: string, dev: number, ino: number, size: number, mtimeMs: number, ctimeMs: number, sha256: string } | null = null

async function cachedFileSha256Async(path: string, maxBytes: number): Promise<string | null> {
  try {
    const realPath = await realpathAsync(path)
    const stat = await statAsync(realPath)
    if (!stat.isFile() || stat.size > maxBytes) return null
    if (cachedModelDigest && cachedModelDigest.path === path && cachedModelDigest.realPath === realPath && cachedModelDigest.dev === stat.dev && cachedModelDigest.ino === stat.ino && cachedModelDigest.size === stat.size && cachedModelDigest.mtimeMs === stat.mtimeMs && cachedModelDigest.ctimeMs === stat.ctimeMs) {
      return cachedModelDigest.sha256
    }
    const handle = await openAsync(realPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    try {
      const fstat = await handle.stat()
      if (!fstat.isFile() || fstat.size > maxBytes) return null
      const hash = createHash('sha256')
      const chunk = Buffer.allocUnsafe(65536)
      let total = 0
      for (;;) {
        const { bytesRead } = await handle.read(chunk, 0, chunk.length, null)
        if (bytesRead === 0) break
        total += bytesRead
        if (total > maxBytes) return null
        hash.update(chunk.subarray(0, bytesRead))
      }
      if (total !== fstat.size) return null
      const postStat = await handle.stat()
      if (postStat.dev !== fstat.dev || postStat.ino !== fstat.ino || postStat.size !== fstat.size || postStat.mtimeMs !== fstat.mtimeMs || postStat.ctimeMs !== fstat.ctimeMs) return null
      const sha256 = hash.digest('hex')
      cachedModelDigest = { path, realPath, dev: fstat.dev, ino: fstat.ino, size: fstat.size, mtimeMs: fstat.mtimeMs, ctimeMs: fstat.ctimeMs, sha256 }
      return sha256
    }
    finally {
      await handle.close()
    }
  }
  catch {
    return null
  }
}

function cachedFileSha256(path: string, readBytes: () => Uint8Array | null, useDiskCache: boolean): string | null {
  if (!useDiskCache) {
    const bytes = readBytes()
    return bytes ? createHash('sha256').update(bytes).digest('hex') : null
  }
  try {
    const realPath = realpathSync(path)
    const stat = statSync(realPath)
    if (!stat.isFile() || stat.size < 0 || stat.size > maxImx500ModelBytes) return null
    if (cachedModelDigest && cachedModelDigest.path === path && cachedModelDigest.realPath === realPath && cachedModelDigest.dev === stat.dev && cachedModelDigest.ino === stat.ino && cachedModelDigest.size === stat.size && cachedModelDigest.mtimeMs === stat.mtimeMs && cachedModelDigest.ctimeMs === stat.ctimeMs) {
      return cachedModelDigest.sha256
    }
    const bytes = readBytes()
    if (!bytes) return null
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const after = statSync(realPath)
    if (after.isFile() && bytes.byteLength === stat.size && after.dev === stat.dev && after.ino === stat.ino && after.size === stat.size && after.mtimeMs === stat.mtimeMs && after.ctimeMs === stat.ctimeMs) {
      cachedModelDigest = { path, realPath, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeMs: stat.mtimeMs, ctimeMs: stat.ctimeMs, sha256 }
    }
    return sha256
  }
  catch {
    const bytes = readBytes()
    return bytes ? createHash('sha256').update(bytes).digest('hex') : null
  }
}

function resolveDefaultCameraPython(): { path: string, error: string | null } {
  try { return { path: resolveCameraPython(), error: null } }
  catch (error) {
    return {
      path: '/usr/bin/python3',
      error: error instanceof Error ? error.message : 'Invalid DRONE_CAMERA_PYTHON setting',
    }
  }
}

function createDefaultProbes(rootDir: string): DoctorProbes {
  let cachedGroups: string[] | null | undefined
  const getGroups = () => {
    if (cachedGroups !== undefined) return cachedGroups
    if (platform() !== 'linux') { cachedGroups = null; return null }
    try {
      const res = spawnSync('id', ['-Gn'], { encoding: 'utf8', timeout: 1500, killSignal: 'SIGKILL' })
      cachedGroups = (!res.error && res.status === 0) ? res.stdout.trim().split(/\s+/).filter(Boolean) : null
    }
    catch {
      cachedGroups = null
    }
    return cachedGroups
  }
  const cameraPythonInfo = resolveDefaultCameraPython()
  return {
    platform: platform(),
    arch: arch(),
    kernel: release(),
    bunVersion: typeof Bun !== 'undefined' ? Bun.version : 'unknown',
    uid: typeof process.getuid === 'function' ? process.getuid() : null,
    readText(path: string) {
      try { return readFileSync(path, 'utf8') }
      catch { return null }
    },
    readBytes(path: string) {
      return readBoundedRegularBytes(path, maxImx500ModelBytes)
    },
    fileExists(path: string) {
      return existsSync(path)
    },
    runCommand(cmd: string, args: string[]) {
      try {
        const result = spawnSync(cmd, args, { encoding: 'utf8', timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 65536, env: { ...process.env, LC_ALL: 'C' } })
        if (result.error) return { ok: false, stdout: '', stderr: result.error.message }
        return { ok: result.status === 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' }
      }
      catch (error) {
        return { ok: false, stdout: '', stderr: error instanceof Error ? error.message : String(error) }
      }
    },
    envInspection: () => inspectDroneEnv(rootDir),
    usbDiscovery: () => discoverSerialControllers(),
    groups: getGroups,
    cameraPython: cameraPythonInfo.path,
    cameraPythonError: cameraPythonInfo.error,
    freeDiskMiB() {
      try {
        const stats = statfsSync(rootDir)
        return Math.floor((Number(stats.bavail) * Number(stats.bsize)) / (1024 * 1024))
      }
      catch {
        return null
      }
    },
    hostname: hostname(),
  }
}

async function runHostProbeAsync(cmd: string, args: string[], timeoutMs = 3000): Promise<{ ok: boolean, stdout: string, stderr: string }> {
  try {
    const result = await runBoundedHostProcess([cmd, ...args], {
      timeoutMs,
      stdoutBytes: 65536,
      stderrBytes: 65536,
      env: { ...process.env, LC_ALL: 'C' },
      label: `X500 doctor probe ${cmd}`,
    })
    return {
      ok: result.exitCode === 0,
      stdout: result.stdout,
      stderr: result.stderr,
    }
  }
  catch (error) {
    return { ok: false, stdout: '', stderr: error instanceof Error ? error.message : String(error) }
  }
}

/**
 * Non-blocking async variant of `runX500Doctor` for HTTP route handlers.
 * Pre-fetches external OS probes in parallel via bounded async subprocesses so
 * active MAVLink timers and SSE streams are never stalled on the event loop.
 */
export async function runX500DoctorAsync(options: { rootDir?: string, probes?: DoctorProbes } = {}): Promise<X500DoctorReport> {
  if (options.probes) return runX500Doctor(options)
  const rootDir = options.rootDir ?? process.cwd()
  const base = createDefaultProbes(rootDir)
  const hostPlatform = base.platform
  const hostArch = base.arch
  const rawModel = base.readText('/proc/device-tree/model')?.replace(/\0+$/, '').trim() ?? null
  const isPi5 = hostPlatform === 'linux' && hostArch === 'arm64' && Boolean(rawModel && /^Raspberry Pi 5\b/.test(rawModel))
  const results = new Map<string, { ok: boolean, stdout: string, stderr: string }>()
  const keyFor = (cmd: string, args: string[]) => JSON.stringify([cmd, ...args])
  let asyncGroups: string[] | null = null
  let asyncModemManager: boolean | null = null
  let asyncModelSha256: string | null | undefined

  if (hostPlatform === 'linux') {
    const tasks: Promise<void>[] = [
      runHostProbeAsync('id', ['-Gn'], 1500).then((res) => {
        asyncGroups = res.ok ? res.stdout.trim().split(/\s+/).filter(Boolean) : null
      }),
      runHostProbeAsync('systemctl', ['is-active', 'ModemManager'], 1500).then((res) => {
        asyncModemManager = parseModemManagerStatus(res.stdout, base.fileExists('/run/ModemManager'))
      }),
    ]
    const commands: Array<[string, string[]]> = []
    if (isPi5) {
      commands.push(
        ['/usr/bin/vcgencmd', ['get_throttled']],
        ['/usr/bin/vcgencmd', ['measure_temp']],
        ['/usr/bin/vcgencmd', ['pmic_read_adc', 'EXT5V_V']],
      )
    }
    if (!base.cameraPythonError) {
      commands.push([base.cameraPython, ['-c', piCameraPythonProbeCode]])
    }
    commands.push([defaultRpicamHelloBin, ['--list-cameras']])
    if (base.fileExists(expectedImx500ModelPath)) {
      tasks.push(cachedFileSha256Async(expectedImx500ModelPath, maxImx500ModelBytes).then((digest) => {
        asyncModelSha256 = digest
      }))
    }
    for (const [cmd, args] of commands) {
      tasks.push(runHostProbeAsync(cmd, args, 3000).then((res) => { results.set(keyFor(cmd, args), res) }))
    }
    await Promise.all(tasks)
  }

  const probes: DoctorProbes = {
    ...base,
    groups: () => hostPlatform === 'linux' ? asyncGroups : null,
    runCommand: (cmd, args) => results.get(keyFor(cmd, args)) ?? { ok: false, stdout: '', stderr: 'probe-not-run' },
    usbDiscovery: () => discoverSerialControllers(createLinuxUsbAdapters({
      isModemManagerActive: () => asyncModemManager,
      isDialoutMember: () => asyncGroups ? asyncGroups.includes('dialout') : null,
    })),
  }
  return runX500Doctor({ rootDir, probes, precomputedModelSha256: asyncModelSha256 })
}

export function runX500Doctor(options: { rootDir?: string, probes?: DoctorProbes, precomputedModelSha256?: string | null } = {}): X500DoctorReport {
  const rootDir = options.rootDir ?? process.cwd()
  const probes = options.probes ?? createDefaultProbes(rootDir)
  const checks: X500DoctorCheck[] = []
  const nextSteps: string[] = []

  const rawModel = probes.readText('/proc/device-tree/model')?.replace(/\0+$/, '').trim() ?? null
  const isPi5 = probes.platform === 'linux' && probes.arch === 'arm64' && Boolean(rawModel && /^Raspberry Pi 5\b/.test(rawModel))
  const groups = probes.groups()

  // 1. Runtime & User
  const bunOk = versionAtLeast(probes.bunVersion, [1, 4, 4])
  checks.push({
    id: 'bun-version',
    category: 'runtime',
    title: 'Bun runtime (>= 1.4.4)',
    status: bunOk ? 'pass' : 'fail',
    summary: bunOk ? `Bun ${probes.bunVersion} on ${probes.platform}/${probes.arch}` : `Bun ${probes.bunVersion} is below required 1.4.4`,
    ...(bunOk ? {} : { fix: 'Install Bun 1.4.4+: curl -fsSL https://bun.sh/install | bash' }),
  })

  if (probes.uid !== null) {
    const nonRoot = probes.uid > 0
    checks.push({
      id: 'non-root-user',
      category: 'runtime',
      title: 'Regular non-root account',
      status: nonRoot ? 'pass' : 'fail',
      summary: nonRoot ? 'Running as a regular user account.' : 'Running as root. Use a regular service account with dialout/video groups.',
      ...(nonRoot ? {} : { fix: 'Switch to your regular Pi user account instead of root.' }),
    })
  }

  // 2. App configuration (.env)
  let env: DroneEnvInspection | null = null
  let envReadError: string | null = null
  try {
    env = probes.envInspection()
  }
  catch (error) {
    envReadError = error instanceof Error ? error.message : 'Unable to inspect .env configuration'
  }
  if (envReadError || !env) {
    checks.push({
      id: 'env-file',
      category: 'config',
      title: 'Local .env configuration',
      status: 'fail',
      summary: `Unable to read .env safely (${envReadError ?? 'invalid file'}).`,
      fix: 'Replace .env with a regular file (chmod 600, <= 64 KiB) and run ./buddy x500:setup.',
    })
  }
  else if (!env.exists) {
    checks.push({
      id: 'env-file',
      category: 'config',
      title: 'Local .env configuration',
      status: 'fail',
      summary: 'No .env file found.',
      fix: 'Run ./buddy x500:setup to create .env, APP_KEY and DRONE_CAMERA_TOKEN automatically.',
    })
  }
  else {
    const missing: string[] = []
    if (!env.hasAppKey) missing.push('APP_KEY')
    if (!env.cameraTokenValid) missing.push('DRONE_CAMERA_TOKEN (32+ chars)')
    const envStatus: DoctorCheckStatus = missing.length > 0 ? 'fail' : env.permissionsOk === false ? 'warn' : 'pass'
    const summary = missing.length > 0
      ? `Missing or short: ${missing.join(', ')}`
      : env.permissionsOk === false
        ? `APP_KEY and DRONE_CAMERA_TOKEN configured, but .env mode is ${env.modeOctal} (should be 0600).`
        : `APP_KEY and DRONE_CAMERA_TOKEN (${env.cameraTokenLength} chars) configured privately (${env.modeOctal ?? 'ok'}).`
    checks.push({
      id: 'env-file',
      category: 'config',
      title: 'Local .env configuration',
      status: envStatus,
      summary,
      ...(envStatus === 'pass' ? {} : { fix: 'Run ./buddy x500:setup to populate keys and set 0600 permissions.' }),
      details: { hasAppKey: env.hasAppKey, cameraTokenValid: env.cameraTokenValid, modeOctal: env.modeOctal },
    })
  }

  // 3. Raspberry Pi 5 hardware, power, thermal and memory
  if (probes.platform !== 'linux') {
    checks.push({
      id: 'pi5-board',
      category: 'pi5',
      title: 'Raspberry Pi 5 hardware',
      status: 'skip',
      summary: `Running on ${probes.platform}/${probes.arch} dev host. Run ./buddy x500:doctor on your Raspberry Pi 5 to verify power, cooling, camera and USB.`,
    })
  }
  else {
    checks.push({
      id: 'pi5-board',
      category: 'pi5',
      title: 'Raspberry Pi 5 model',
      status: isPi5 ? 'pass' : 'warn',
      summary: rawModel ? `${rawModel} (${probes.arch})` : `Linux ${probes.arch} (no Pi 5 device-tree model detected)`,
      ...(isPi5 ? {} : { fix: 'Verify this check is running on your Raspberry Pi 5 running 64-bit Raspberry Pi OS Lite.' }),
    })

    // Memory check
    const meminfo = probes.readText('/proc/meminfo')
    if (meminfo) {
      try {
        const mem = piMemory(meminfo)
        const totalGiB = Number((mem.totalKiB / (1024 * 1024)).toFixed(2))
        const availMiB = Math.round(mem.availableKiB / 1024)
        const memStatus: DoctorCheckStatus = availMiB < 512 ? 'warn' : 'pass'
        checks.push({
          id: 'pi5-memory',
          category: 'pi5',
          title: 'Memory and CMA headroom',
          status: memStatus,
          summary: `${totalGiB} GiB RAM (${availMiB} MiB available${mem.cmaFreeKiB !== null ? `, ${Math.round(mem.cmaFreeKiB / 1024)} MiB CMA free` : ''})`,
          ...(memStatus === 'warn' ? { fix: 'Free memory before running camera inference or full-resolution captures.' } : {}),
          details: { totalGiB, availMiB, cmaTotalKiB: mem.cmaTotalKiB, cmaFreeKiB: mem.cmaFreeKiB },
        })
      }
      catch {
        checks.push({
          id: 'pi5-memory',
          category: 'pi5',
          title: 'Memory and CMA headroom',
          status: 'warn',
          summary: 'Could not parse /proc/meminfo counters.',
        })
      }
    }

    // Free disk space check (microSD cards fill quickly with logs and stills)
    const freeMiB = probes.freeDiskMiB?.() ?? null
    if (freeMiB !== null) {
      const freeGiB = Number((freeMiB / 1024).toFixed(2))
      const diskStatus: DoctorCheckStatus = freeMiB < 1024 ? 'fail' : freeMiB < 2048 ? 'warn' : 'pass'
      checks.push({
        id: 'pi5-disk',
        category: 'pi5',
        title: 'Storage headroom',
        status: diskStatus,
        summary: `${freeGiB} GiB free on project filesystem.`,
        ...(diskStatus === 'pass' ? {} : { fix: 'Free disk space or use a 64 GB A2 microSD card before recording telemetry and imagery.' }),
        details: { freeMiB, freeGiB },
      })
    }

    // Boot power / USB-C PD vs 5V GPIO rail
    if (isPi5) {
      try {
        const boot = piBootPower(key => probes.readBytes('/proc/device-tree/chosen/power/' + key))
        const pd5v = boot.usbPd?.advertised5VMa ?? null
        const maxMa = boot.reportedMaxMa
        const faultResets = (boot.resetReasons ?? []).filter(r => r !== 'enable-signal')
        let powerStatus: DoctorCheckStatus = 'pass'
        let powerSummary = ''
        let powerFix: string | undefined

        if (boot.usbBootOverCurrent) {
          powerStatus = 'fail'
          powerSummary = 'USB over-current was detected at boot.'
          powerFix = 'Disconnect heavy USB peripherals and verify your 5 V / 5 A power supply.'
        }
        else if (faultResets.length > 0) {
          powerStatus = 'warn'
          powerSummary = `Previous power reset flags: ${faultResets.join(', ')}. Reported max current: ${maxMa ?? 'unknown'} mA.`
          powerFix = 'Inspect your Pi 5 power supply, regulator leads and connector voltage under load.'
        }
        else if (pd5v === 5000 && maxMa === 5000 && boot.highUsbLimit === true) {
          powerStatus = 'pass'
          powerSummary = '5 V / 5 A USB-C PD supply detected (full 1.6 A USB peripheral budget active).'
        }
        else if (pd5v === null && maxMa === 3000) {
          powerStatus = 'warn'
          powerSummary = 'No USB-C PD 5 A offer detected (reported 3000 mA). Expected if using a 5 V GPIO regulator (Pololu D24V50F5) without usb_max_current_enable=1, or a 3 A USB-C supply.'
          powerFix = 'On bench, use the official Raspberry Pi 27 W USB-C supply. On a verified 5 V / 5 A GPIO regulator, add usb_max_current_enable=1 to /boot/firmware/config.txt so USB ports are not limited to 600 mA, and measure EXT5V_V under full load.'
        }
        else {
          powerStatus = 'warn'
          powerSummary = `USB-C PD 5 V offer: ${pd5v ?? 'none'} mA; firmware max_current: ${maxMa ?? 'unknown'} mA; high USB limit: ${boot.highUsbLimit ?? 'unknown'}.`
          powerFix = 'Use the official 27 W (5 V / 5 A) supply on the bench or validate your 5 V airborne regulator under load.'
        }

        checks.push({
          id: 'pi5-boot-power',
          category: 'pi5',
          title: 'Pi 5 power delivery',
          status: powerStatus,
          summary: powerSummary,
          ...(powerFix ? { fix: powerFix } : {}),
          details: { advertised5VMa: pd5v, reportedMaxMa: maxMa, highUsbLimit: boot.highUsbLimit, resetReasons: boot.resetReasons },
        })
      }
      catch {
        checks.push({
          id: 'pi5-boot-power',
          category: 'pi5',
          title: 'Pi 5 power delivery',
          status: 'warn',
          summary: 'Could not read /proc/device-tree/chosen/power properties.',
        })
      }

      // Live voltage, temperature and throttling via vcgencmd
      const throttled = probes.runCommand('/usr/bin/vcgencmd', ['get_throttled'])
      const temp = probes.runCommand('/usr/bin/vcgencmd', ['measure_temp'])
      const ext5v = probes.runCommand('/usr/bin/vcgencmd', ['pmic_read_adc', 'EXT5V_V'])
      if (throttled.ok && temp.ok && ext5v.ok) {
        try {
          const r = piReading(throttled.stdout, temp.stdout, ext5v.stdout)
          const hasActive = r.active.length > 0 || r.unknownBits !== 0
          const hasHistorical = r.historical.length > 0
          const status: DoctorCheckStatus = hasActive ? 'fail' : hasHistorical || r.socCelsius >= 75 || r.externalVolts < 4.85 ? 'warn' : 'pass'
          const issues = [...r.active.map(f => `active:${f}`), ...r.historical.map(f => `past:${f}`)]
          checks.push({
            id: 'pi5-thermals-voltage',
            category: 'pi5',
            title: 'Live 5 V rail and SoC temperature',
            status,
            summary: `EXT5V = ${r.externalVolts.toFixed(3)} V, SoC = ${r.socCelsius.toFixed(1)} C${issues.length ? `, flags: ${issues.join(', ')}` : ', no throttling flags'}`,
            ...(status === 'pass' ? {} : { fix: 'Check Active Cooler seating and 5 V regulator wiring/voltage sag under load.' }),
            details: { externalVolts: r.externalVolts, socCelsius: r.socCelsius, active: r.active, historical: r.historical },
          })
        }
        catch {
          checks.push({
            id: 'pi5-thermals-voltage',
            category: 'pi5',
            title: 'Live 5 V rail and SoC temperature',
            status: 'warn',
            summary: 'vcgencmd returned unexpected output format.',
          })
        }
      }
      else {
        const videoMember = groups ? groups.includes('video') : null
        checks.push({
          id: 'pi5-thermals-voltage',
          category: 'pi5',
          title: 'Live 5 V rail and SoC temperature',
          status: 'warn',
          summary: videoMember === false
            ? 'vcgencmd unavailable because user is not in the video group.'
            : 'Could not query /usr/bin/vcgencmd for EXT5V_V and temperature.',
          fix: videoMember === false
            ? 'Run: sudo usermod -aG video $USER (then log out and back in).'
            : 'Verify raspberrypi-utils / vcgencmd is installed and user is in the video group.',
        })
      }
    }
  }

  // 4. Pi AI Camera (IMX500) readiness
  if (probes.platform !== 'linux') {
    checks.push({
      id: 'camera-imx500',
      category: 'camera',
      title: 'Pi AI Camera (IMX500)',
      status: 'skip',
      summary: 'Physical IMX500 camera requires Linux on Raspberry Pi 5. Replay mode works right now at /camera.',
    })
  }
  else {
    const videoMember = groups ? groups.includes('video') : null
    if (videoMember === false) {
      checks.push({
        id: 'camera-video-group',
        category: 'camera',
        title: 'Linux video group membership',
        status: 'fail',
        summary: 'Current user is not in the video group (required for Pi camera and vcgencmd).',
        fix: 'Run: sudo usermod -aG video $USER (then log out and back in).',
      })
    }

    if (probes.cameraPythonError) {
      checks.push({
        id: 'camera-python-packages',
        category: 'camera',
        title: 'Pi AI Camera OS packages (picamera2 + opencv + IMX500)',
        status: 'fail',
        summary: probes.cameraPythonError,
        fix: 'Unset DRONE_CAMERA_PYTHON or set it to /usr/bin/python3.',
      })
    }
    else {
      const pyCheck = probes.runCommand(probes.cameraPython, ['-c', piCameraPythonProbeCode])
      const pyLastLine = pyCheck.stdout.trim().split(/\r?\n/).at(-1)?.trim()
      const pyPassed = pyCheck.ok && pyLastLine === 'ok'
      checks.push({
        id: 'camera-python-packages',
        category: 'camera',
        title: 'Pi AI Camera OS packages (picamera2 + opencv + IMX500)',
        status: pyPassed ? 'pass' : 'fail',
        summary: pyPassed
          ? `Verified with ${probes.cameraPython}`
          : 'Required Raspberry Pi OS camera packages are missing.',
        ...(pyPassed ? {} : { fix: 'Run: sudo apt update && sudo apt install -y imx500-all python3-picamera2 python3-opencv' }),
      })
    }

    if (probes.fileExists(expectedImx500ModelPath)) {
      const sha = options.precomputedModelSha256 !== undefined
        ? options.precomputedModelSha256
        : cachedFileSha256(expectedImx500ModelPath, () => probes.readBytes(expectedImx500ModelPath), !options.probes)
      if (sha === null) {
        checks.push({
          id: 'camera-imx500-model',
          category: 'camera',
          title: 'IMX500 SSD MobileNet person model',
          status: 'fail',
          summary: `Unable to read ${expectedImx500ModelPath} (check file permissions or package integrity).`,
          fix: 'Verify read permissions on /usr/share/imx500-models/ or reinstall imx500-all.',
        })
      }
      else {
        const matchesPinned = sha === expectedImx500ModelSha256
        checks.push({
          id: 'camera-imx500-model',
          category: 'camera',
          title: 'IMX500 SSD MobileNet person model',
          status: matchesPinned ? 'pass' : 'warn',
          summary: matchesPinned
            ? 'Installed model matches the verified SHA-256.'
            : 'Model file is present, but SHA-256 differs from the December 2026 verified package. Run python3 tests/hardware/check_imx500_sdk.py -v to confirm.',
          ...(matchesPinned ? {} : { fix: '/usr/bin/python3 tests/hardware/check_imx500_sdk.py -v' }),
        })
      }
    }
    else {
      checks.push({
        id: 'camera-imx500-model',
        category: 'camera',
        title: 'IMX500 SSD MobileNet person model',
        status: 'fail',
        summary: `Missing ${expectedImx500ModelPath}`,
        fix: 'Run: sudo apt update && sudo apt install -y imx500-all && sudo reboot',
      })
    }

    const bootConfig = probes.readText('/boot/firmware/config.txt') ?? probes.readText('/boot/config.txt')
    if (bootConfig !== null) {
      let activeSection = true
      let autoDetectValue: string | null = null
      let explicitImx500 = false
      for (const rawLine of bootConfig.split(/\r?\n/)) {
        const line = rawLine.replace(/#.*$/, '').trim()
        if (!line) continue
        const sectionMatch = /^\[([^\]]+)\]$/.exec(line)
        if (sectionMatch) {
          const section = sectionMatch[1]!.trim().toLowerCase()
          activeSection = section === 'all' || section === 'pi5'
          continue
        }
        if (!activeSection) continue
        const autoMatch = /^camera_auto_detect\s*=\s*(\S+)/i.exec(line)
        if (autoMatch) autoDetectValue = autoMatch[1]!
        if (/^dtoverlay\s*=\s*imx500(?:[,\s]|$)/i.test(line)) explicitImx500 = true
      }
      if (autoDetectValue === '0' && !explicitImx500) {
        checks.push({
          id: 'camera-boot-config',
          category: 'camera',
          title: 'Pi 5 boot camera configuration',
          status: 'warn',
          summary: 'camera_auto_detect=0 is set in config.txt without dtoverlay=imx500.',
          fix: 'Set camera_auto_detect=1 (or add dtoverlay=imx500) in /boot/firmware/config.txt and reboot.',
        })
      }
    }

    const rpicam = probes.runCommand(defaultRpicamHelloBin, ['--list-cameras'])
    const combinedCamOut = `${rpicam.stdout}\n${rpicam.stderr}`
    const detectedImx500 = rpicam.ok && /\bimx500\b/i.test(combinedCamOut)
    checks.push({
      id: 'camera-sensor-detect',
      category: 'camera',
      title: 'Detected IMX500 camera sensor',
      status: detectedImx500 ? 'pass' : 'warn',
      summary: detectedImx500
        ? 'IMX500 camera detected by rpicam-hello.'
        : 'No IMX500 sensor reported by rpicam-hello --list-cameras.',
      ...(detectedImx500 ? {} : { fix: 'Power off Pi 5, check 15-pin to 22-pin CSI ribbon orientation/seating, install imx500-all, and reboot.' }),
    })
  }

  // 5. X500 Flight Controller USB link
  const usb = probes.usbDiscovery()
  if (!usb.supported) {
    checks.push({
      id: 'x500-usb',
      category: 'x500-usb',
      title: 'X500 Pixhawk USB telemetry link',
      status: 'skip',
      summary: 'Direct serial telemetry runs on Linux (Raspberry Pi 5). On this host you can run ./buddy drone:simulate or ./buddy x500:check.',
    })
  }
  else {
    if (usb.dialoutMember !== null) {
      checks.push({
        id: 'usb-dialout-group',
        category: 'x500-usb',
        title: 'Linux dialout group membership',
        status: usb.dialoutMember ? 'pass' : 'fail',
        summary: usb.dialoutMember ? 'User is in the dialout group.' : 'User is not in the dialout group (cannot open /dev/ttyACM* without sudo).',
        ...(usb.dialoutMember ? {} : { fix: 'Run: sudo usermod -aG dialout $USER (then log out and back in).' }),
      })
    }
    if (usb.modemManagerActive !== null) {
      const udevRule = probes.readText('/etc/udev/rules.d/99-drone-pixhawk.rules')
      const detectedPairs = usb.controllers
        .map(controller => ({
          vid: controller.vendorId?.toLowerCase() ?? null,
          pid: controller.productId?.toLowerCase() ?? null,
        }))
        .filter((pair): pair is { vid: string, pid: string | null } => typeof pair.vid === 'string' && /^[0-9a-f]{4}$/.test(pair.vid))
      const targetPairs = detectedPairs.length > 0
        ? detectedPairs
        : [
            { vid: '3185', pid: null },
            { vid: '2dae', pid: null },
            { vid: '26ac', pid: null },
            { vid: '1209', pid: '5740' },
            { vid: '1209', pid: '5741' },
            { vid: '0483', pid: '5740' },
          ]
      const activeUdevLines = udevRule
        ? udevRule
            .split(/\r?\n/)
            .map(line => line.replace(/#.*$/, '').trim())
            .filter(line => line.length > 0)
        : []
      const udevIgnoresPixhawk = targetPairs.every(({ vid, pid }) =>
        activeUdevLines.some((line) => {
          if (!/ENV\{ID_MM_DEVICE_IGNORE\}\s*=\s*(?:"1"|'1')/.test(line)) return false
          // ModemManager evaluates ID_MM_DEVICE_IGNORE on the USB device node; tty-only rules are insufficient.
          if (!/SUBSYSTEM\s*==\s*(?:"usb"|'usb')/i.test(line)) return false
          const lower = line.toLowerCase()
          const matchesVendor = new RegExp(`attrs?\\{idvendor\\}\\s*==\\s*["']${vid}["']`).test(lower)
          if (!matchesVendor) return false
          const hasProductRule = /attrs?\{idproduct\}\s*==\s*["'][0-9a-f]{4}["']/.test(lower)
          if (!hasProductRule) return true
          return pid !== null && new RegExp(`attrs?\\{idproduct\\}\\s*==\\s*["']${pid}["']`).test(lower)
        }),
      )
      checks.push({
        id: 'usb-modemmanager',
        category: 'x500-usb',
        title: 'ModemManager serial interference check',
        status: !usb.modemManagerActive || udevIgnoresPixhawk ? 'pass' : 'warn',
        summary: !usb.modemManagerActive
          ? 'ModemManager is not active.'
          : udevIgnoresPixhawk
            ? 'ModemManager is active, but Pixhawk udev ignore rule is installed.'
            : 'ModemManager is active and may probe Pixhawk USB ports on connection.',
        ...(!usb.modemManagerActive || udevIgnoresPixhawk ? {} : { fix: 'Install Pixhawk udev rule (./buddy x500:setup --print-udev) or run: sudo systemctl disable --now ModemManager' }),
      })
    }
    if (usb.uniqueController) {
      const c = usb.uniqueController
      checks.push({
        id: 'x500-controller',
        category: 'x500-usb',
        title: 'Connected X500 flight controller',
        status: c.readable ? 'pass' : 'fail',
        summary: `${c.recognized?.label ?? 'Controller'} at ${c.preferredPath} (${c.vendorId}:${c.productId})`,
        ...(c.readable ? {} : { fix: `Ensure dialout permissions on ${c.devPath} and re-login.` }),
        details: { path: c.preferredPath, driver: c.recognized?.suggestedDriver, vid: c.vendorId, pid: c.productId },
      })
    }
    else if (usb.ambiguous) {
      checks.push({
        id: 'x500-controller',
        category: 'x500-usb',
        title: 'Connected X500 flight controller',
        status: 'warn',
        summary: `${usb.controllers.length} flight controllers connected${usb.duplicateSerialZero ? ' (duplicate USB serial 0 detected)' : ''}.`,
        fix: 'Connect only one verified aircraft per bench session, or pass an explicit --serial path.',
      })
    }
    else {
      const bootloaders = usb.devices.filter(d => d.recognized?.kind === 'bootloader')
      const uarts = usb.usbUartAdapters ?? []
      checks.push({
        id: 'x500-controller',
        category: 'x500-usb',
        title: 'Connected X500 flight controller',
        status: 'warn',
        summary: bootloaders.length > 0
          ? `${bootloaders[0]!.recognized?.label} detected at ${bootloaders[0]!.devPath} (waiting for app boot).`
          : uarts.length > 0
            ? `No direct Pixhawk USB CDC-ACM found, but ${uarts[0]!.recognized?.label} detected at ${uarts[0]!.preferredPath}.`
            : 'No Pixhawk 6C / 6X / ArduPilot USB controller currently plugged in.',
        fix: uarts.length > 0
          ? `If wired to TELEM2 or SiK radio, run: ./buddy x500:watch --serial ${uarts[0]!.preferredPath} --baud 230400 (or connect Pixhawk USB directly).`
          : 'With propellers removed, connect your Pixhawk 6C/6X to the Pi 5 over a USB data cable and re-run ./buddy x500:doctor.',
      })
    }
  }

  const counts = {
    pass: checks.filter(c => c.status === 'pass').length,
    warn: checks.filter(c => c.status === 'warn').length,
    fail: checks.filter(c => c.status === 'fail').length,
    skip: checks.filter(c => c.status === 'skip').length,
  }

  const overall: X500DoctorReport['overall'] = counts.fail > 0 ? 'action-required' : counts.warn > 0 ? 'review' : 'ready'

  if (!env || !env.exists || !env.hasAppKey || !env.cameraTokenValid) {
    nextSteps.push('Run ./buddy x500:setup to initialize .env, APP_KEY and DRONE_CAMERA_TOKEN.')
  }
  if (usb.uniqueController && usb.uniqueController.readable) {
    nextSteps.push(`Start receive-only telemetry: ./buddy x500:watch`)
  }
  else {
    nextSteps.push('Review QGroundControl X500 parameters: ./buddy x500:check --params-reference --pm02')
  }
  if (isPi5 && probes.hostname) {
    const mDnsHost = probes.hostname.replace(/\.local\.?$/i, '')
    nextSteps.push(`Open /setup and /camera from your laptop over SSH: ssh -L 3000:127.0.0.1:3000 -L 3008:127.0.0.1:3008 ${mDnsHost}.local`)
  }
  else {
    nextSteps.push('Open the local web workspace (including /setup and /camera): ./buddy dev')
  }

  return {
    kind: 'x500-doctor-v1',
    overall,
    host: {
      platform: probes.platform,
      arch: probes.arch,
      kernel: probes.kernel,
      bunVersion: probes.bunVersion,
      isPi5,
      boardModel: rawModel,
    },
    counts,
    checks,
    nextSteps,
    usb,
    physicalFlightEnabled: false,
  }
}

const categoryLabels: Readonly<Record<DoctorCategory, string>> = Object.freeze({
  'runtime': '1. Runtime',
  'config': '2. Local App Config',
  'pi5': '3. Raspberry Pi 5 Hardware & Power',
  'camera': '4. Pi AI Camera (IMX500)',
  'x500-usb': '5. X500 Pixhawk USB Link (Receive-Only)',
})

const statusTag: Readonly<Record<DoctorCheckStatus, string>> = Object.freeze({
  pass: '[OK]    ',
  warn: '[REVIEW]',
  fail: '[FIX]   ',
  skip: '[SKIP]  ',
})

export function formatX500DoctorReport(report: Pick<X500DoctorReport, 'overall' | 'host' | 'counts' | 'checks' | 'nextSteps'>): string {
  const lines = [
    'X500 + Raspberry Pi 5 Doctor',
    `Host: ${report.host.boardModel ?? `${report.host.platform}/${report.host.arch}`} | Bun ${report.host.bunVersion} | Status: ${report.overall.toUpperCase()}`,
    `Summary: ${report.counts.pass} ok, ${report.counts.warn} review, ${report.counts.fail} fix, ${report.counts.skip} skipped (physicalFlightEnabled: false)`,
  ]

  const order: DoctorCategory[] = ['runtime', 'config', 'pi5', 'camera', 'x500-usb']
  for (const category of order) {
    const group = report.checks.filter(c => c.category === category)
    if (!group.length) continue
    lines.push('', categoryLabels[category])
    for (const check of group) {
      lines.push(`  ${statusTag[check.status]} ${check.title}: ${check.summary}`)
      if (check.fix) lines.push(`           Fix: ${check.fix}`)
    }
  }

  if (report.nextSteps.length) {
    lines.push('', 'Next steps:')
    report.nextSteps.forEach((step, index) => lines.push(`  ${index + 1}. ${step}`))
  }
  return lines.join('\n')
}

function sanitizePublicText(text: string): string {
  return text
    .replace(/\/dev\/serial\/by-(?:id|path)\/[^\s)]+/g, '<usb-serial-device>')
    .replace(/\/dev\/(?:ttyACM|ttyUSB|ttyAMA|ttyS)\d+/g, '<usb-serial-device>')
    .replace(/(^|[\s(:='"[])(\/(?!api\/)[A-Za-z0-9._-]+\/[^\s:,)'"]+)/g, '$1<path>')
    .replace(/\(\d+ chars\)/g, '(configured)')
    .replace(/\b(?:[A-Za-z0-9_](?:[A-Za-z0-9_-]*[A-Za-z0-9_])?\.)+local\b/g, '<pi-host>.local')
}

/** Sanitized readiness payload for the local /api/x500/readiness UI endpoint (no secrets, no serial numbers, no paths). */
export function publicX500Readiness(report: X500DoctorReport) {
  return {
    kind: 'x500-readiness-v1' as const,
    overall: report.overall,
    host: report.host,
    counts: report.counts,
    checks: report.checks.map(({ id, category, title, status, summary, fix }) => ({
      id,
      category,
      title,
      status,
      summary: sanitizePublicText(summary),
      ...(fix ? { fix: sanitizePublicText(fix) } : {}),
    })),
    usb: {
      supported: report.usb.supported,
      controllerCount: report.usb.controllers.length,
      ambiguous: report.usb.ambiguous,
      duplicateSerialZero: report.usb.duplicateSerialZero,
      modemManagerActive: report.usb.modemManagerActive,
      dialoutMember: report.usb.dialoutMember,
      uniqueLabel: report.usb.uniqueController?.recognized?.label ?? null,
      uniqueDriver: report.usb.uniqueController?.recognized?.suggestedDriver ?? null,
      uniqueReadable: report.usb.uniqueController?.readable ?? null,
    },
    nextSteps: report.nextSteps.map(sanitizePublicText),
    physicalFlightEnabled: false as const,
  }
}
