import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { runBoundedHostProcess } from '../../host/process'

export const picoSdkRevision = '079c6f39023649b154152db30f1d781e884879bc'
export interface RuntimeBuildOptions { project?: string, target?: 'host' | 'pico2', sdk?: string, toolchain?: string, watchdogTest?: boolean, sensors?: boolean, deltas?: boolean, force?: boolean }

async function run(stage: string, args: string[], cwd: string, env = process.env, timeoutMs = 120000) {
  const result = await runBoundedHostProcess(args, { cwd, env, timeoutMs, stdoutBytes: 2_000_000, stderrBytes: 2_000_000, label: `Runtime build ${stage}` })
  if (result.exitCode !== 0) throw new Error(`Runtime build ${stage}: ${args[0]} exited ${result.exitCode}:\n${(result.stdout + result.stderr).slice(-8000)}`, { cause: result })
  return result.stdout.trim()
}

async function hashFirmwareInputs(firmwareDir: string, env: NodeJS.ProcessEnv, scope = 'host-v2', extraKeys: readonly string[] = []): Promise<string> {
  const hash = createHash('sha256')
  hash.update(`${scope}:${process.platform}:${process.arch}\n`)
  for (const key of ['CC', 'CXX', 'CFLAGS', 'CXXFLAGS', 'LDFLAGS', 'DRONE_HOST_SANITIZERS', ...extraKeys]) {
    hash.update(`${key}=${env[key] ?? ''}\0`)
  }
  const files: string[] = []
  async function walk(dir: string, prefix: string): Promise<void> {
    const entries = await readdir(dir, { withFileTypes: true }).catch(() => [])
    entries.sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name
      const full = join(dir, entry.name)
      if (entry.isDirectory()) await walk(full, rel)
      else if (entry.isFile()) files.push(rel)
    }
  }
  await walk(firmwareDir, '')
  for (const rel of files) {
    hash.update(`${rel}\0`)
    hash.update(await readFile(join(firmwareDir, rel)))
    hash.update('\0')
  }
  return hash.digest('hex')
}

const buildLockTimeoutMs = 420_000
const staleLockGraceMs = 5_000

async function isStaleLockDir(lockDir: string): Promise<{ stale: boolean, ino?: number }> {
  const info = await stat(lockDir).catch(() => null)
  if (!info || Date.now() - info.mtimeMs <= staleLockGraceMs) return { stale: false }
  const ownerRaw = await readFile(join(lockDir, 'owner.json'), 'utf8').catch(() => '')
  if (!ownerRaw.trim()) return { stale: true, ino: info.ino }
  try {
    const parsed = JSON.parse(ownerRaw) as { pid?: number }
    if (typeof parsed.pid === 'number' && Number.isInteger(parsed.pid) && parsed.pid > 0) {
      try { process.kill(parsed.pid, 0); return { stale: false } }
      catch (signalError) { return { stale: (signalError as NodeJS.ErrnoException).code === 'ESRCH', ino: info.ino } }
    }
    return { stale: true, ino: info.ino }
  }
  catch {
    return { stale: true, ino: info.ino }
  }
}

async function withBuildLock<T>(lockDir: string, work: () => Promise<T>): Promise<T> {
  const deadline = performance.now() + buildLockTimeoutMs
  const reclaimDir = `${lockDir}.reclaim`
  while (true) {
    try {
      await mkdir(lockDir)
      try {
        await writeFile(join(lockDir, 'owner.json'), JSON.stringify({ pid: process.pid, startedAtMs: Date.now() }), 'utf8')
      }
      catch (writeError) {
        await rm(lockDir, { recursive: true, force: true }).catch(() => {})
        throw writeError
      }
      break
    }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
      const check = await isStaleLockDir(lockDir)
      if (check.stale) {
        // Serialize stale-lock reclamation with an exclusive reclaim directory so concurrent waiters cannot unlink a newly acquired lock.
        const claimed = await mkdir(reclaimDir).then(() => true, async (reclaimError) => {
          if ((reclaimError as NodeJS.ErrnoException).code === 'EEXIST') {
            const reclaimInfo = await stat(reclaimDir).catch(() => null)
            if (reclaimInfo && Date.now() - reclaimInfo.mtimeMs > staleLockGraceMs) {
              await rm(reclaimDir, { recursive: true, force: true }).catch(() => {})
            }
          }
          return false
        })
        if (claimed) {
          try {
            const recheck = await isStaleLockDir(lockDir)
            if (recheck.stale && recheck.ino === check.ino) {
              await rm(lockDir, { recursive: true, force: true }).catch(() => {})
            }
          }
          finally {
            await rm(reclaimDir, { recursive: true, force: true }).catch(() => {})
          }
          continue
        }
      }
      if (performance.now() > deadline) throw new Error('Timed out waiting for runtime build lock')
      await Bun.sleep(100)
    }
  }
  try { return await work() }
  finally { await rm(lockDir, { recursive: true, force: true }).catch(() => {}) }
}

/** Local tools only; no shell interpolation, SDK download, firmware flashing or device access. */
export async function buildRuntime(options: RuntimeBuildOptions = {}) {
  const project = resolve(options.project ?? process.cwd())
  const target = options.target ?? 'host'
  if (target !== 'host' && target !== 'pico2') throw new TypeError('Runtime target must be host or pico2')
  const firmwareDir = join(project, 'firmware/runtime')
  if (!await Bun.file(join(firmwareDir, 'CMakeLists.txt')).exists()) throw new Error('Use --project with the drone repository source checkout')
  const env = { ...process.env }
  const sanitizers = target === 'host' && /^(1|true|on|yes)$/i.test(env.DRONE_HOST_SANITIZERS?.trim() ?? '')
  const buildRoot = join(project, 'storage/runtime-build')
  const directory = join(buildRoot, target + (sanitizers ? '-sanitizers' : '') + (options.sensors ? '-sensors' : '') + (options.deltas ? '-deltas' : '') + (options.watchdogTest ? '-watchdog' : ''))
  const artifactName = target === 'host' ? `drone_runtime_host${process.platform === 'win32' ? '.exe' : ''}` : 'drone_runtime.uf2'
  const artifact = join(directory, artifactName)

  if (target === 'pico2') {
    const sdk = options.sdk ?? env.PICO_SDK_PATH
    if (!sdk) throw new Error('Provide --sdk or PICO_SDK_PATH with the pinned Pico SDK 2.3.1 checkout')
    env.PICO_SDK_PATH = resolve(sdk)
    if (await run('SDK revision', ['git', 'rev-parse', 'HEAD'], env.PICO_SDK_PATH) !== picoSdkRevision) throw new Error('Pico SDK revision does not match the retained build pin')
    // A dirty SDK is not a reproducible input.
    if (await run('SDK worktree', ['git', 'status', '--porcelain', '--untracked-files=all'], env.PICO_SDK_PATH)) throw new Error('Pico SDK tracked and untracked files must be clean')
    if (options.toolchain) env.PICO_TOOLCHAIN_PATH = resolve(options.toolchain)
    await mkdir(buildRoot, { recursive: true })
    const lockDir = join(buildRoot, `.${basename(directory)}.lock`)
    const stampPath = join(directory, '.drone-pico2-stamp')
    await withBuildLock(lockDir, async () => {
      const profileScope = `pico2-v1:wd=${options.watchdogTest ? 1 : 0}:s=${options.sensors ? 1 : 0}:d=${options.deltas ? 1 : 0}`
      const inputDigest = await hashFirmwareInputs(firmwareDir, env, profileScope, ['PICO_SDK_PATH', 'PICO_TOOLCHAIN_PATH'])
      const existingStamp = await readFile(stampPath, 'utf8').catch(() => '')
      let cacheMatches = false
      if (existingStamp.trim() && await Bun.file(artifact).exists()) {
        try {
          const parsed = JSON.parse(existingStamp.trim()) as { inputDigest?: unknown, artifactDigest?: unknown }
          if (parsed && typeof parsed === 'object' && parsed.inputDigest === inputDigest && typeof parsed.artifactDigest === 'string') {
            const actualDigest = new Bun.CryptoHasher('sha256').update(new Uint8Array(await Bun.file(artifact).arrayBuffer())).digest('hex')
            cacheMatches = actualDigest === parsed.artifactDigest
          }
        }
        catch {
          cacheMatches = false
        }
      }
      if (!options.force && cacheMatches) return
      if (options.force) await rm(directory, { recursive: true, force: true }).catch(() => {})
      else if (!cacheMatches) {
        await rm(join(directory, 'CMakeCache.txt'), { force: true }).catch(() => {})
        await rm(join(directory, 'CMakeFiles'), { recursive: true, force: true }).catch(() => {})
      }
      await run(`${target} configure`, ['cmake', '-S', firmwareDir, '-B', directory, '-DCMAKE_BUILD_TYPE=Release', '-DDRONE_PICO2=ON', `-DDRONE_WATCHDOG_TEST=${options.watchdogTest ? 'ON' : 'OFF'}`, `-DDRONE_SENSOR_BENCH=${options.sensors ? 'ON' : 'OFF'}`, `-DDRONE_DELTA_BENCH=${options.deltas ? 'ON' : 'OFF'}`], project, env)
      await run(`${target} compile`, ['cmake', '--build', directory, '--parallel', '2'], project, env, 300_000)
      const artifactDigest = new Bun.CryptoHasher('sha256').update(new Uint8Array(await Bun.file(artifact).arrayBuffer())).digest('hex')
      await writeFile(stampPath, `${JSON.stringify({ inputDigest, artifactDigest })}\n`, 'utf8')
    })
    return { target, directory, artifact, physicalFlightEnabled: false as const }
  }

  if (options.watchdogTest || options.sensors || options.deltas) throw new Error('Sensor, delta and watchdog firmware profiles are only available for pico2')

  const exe = process.platform === 'win32' ? '.exe' : ''
  const hostArtifactNames = [
    artifactName,
    `drone_runtime_tests${exe}`,
    `drone_sensor_tests${exe}`,
    `drone_imu_delta_tests${exe}`,
  ]

  async function readHostArtifactDigests(dir: string): Promise<Record<string, string> | null> {
    const digests: Record<string, string> = {}
    for (const name of hostArtifactNames) {
      const file = Bun.file(join(dir, name))
      if (!await file.exists()) return null
      const bytes = new Uint8Array(await file.arrayBuffer())
      digests[name] = new Bun.CryptoHasher('sha256').update(bytes).digest('hex')
    }
    return digests
  }
  async function hostStampValid(dir: string, expectedInputDigest: string): Promise<boolean> {
    const raw = await readFile(join(dir, '.drone-host-stamp'), 'utf8').catch(() => '')
    const trimmed = raw.trim()
    if (!trimmed) return false
    const actualDigests = await readHostArtifactDigests(dir)
    if (!actualDigests) return false
    try {
      const parsed = JSON.parse(trimmed) as { inputDigest?: unknown, artifacts?: Record<string, unknown> }
      if (!parsed || typeof parsed !== 'object' || parsed.inputDigest !== expectedInputDigest || !parsed.artifacts || typeof parsed.artifacts !== 'object') return false
      return hostArtifactNames.every(name => parsed.artifacts![name] === actualDigests[name])
    }
    catch {
      return false
    }
  }

  const prebuiltDir = env.DRONE_HOST_RUNTIME_DIR?.trim()
  if (prebuiltDir && !sanitizers && !options.force && !options.project) {
    const resolvedPrebuilt = resolve(prebuiltDir)
    const prebuiltArtifact = join(resolvedPrebuilt, artifactName)
    const inputDigest = await hashFirmwareInputs(firmwareDir, env)
    if (await hostStampValid(resolvedPrebuilt, inputDigest)) {
      return { target, directory: resolvedPrebuilt, artifact: prebuiltArtifact, physicalFlightEnabled: false as const }
    }
  }

  await mkdir(buildRoot, { recursive: true })
  const stampPath = join(directory, '.drone-host-stamp')
  const lockDir = join(buildRoot, `.${basename(directory)}.lock`)
  await withBuildLock(lockDir, async () => {
    const inputDigest = await hashFirmwareInputs(firmwareDir, env)
    const cacheMatches = await hostStampValid(directory, inputDigest)
    if (!options.force && cacheMatches) {
      return
    }
    // Remove stale CMake cache only when toolchain/source digest actually changed.
    // Preserving valid CMakeFiles under options.force lets incremental builds verify artifacts
    // without re-linking unchanged binaries (e.g. under RLIMIT_FSIZE host-slot write tests).
    const existingRaw = await readFile(stampPath, 'utf8').catch(() => '')
    let existingInputDigest = existingRaw.trim()
    try {
      const parsed = JSON.parse(existingInputDigest) as { inputDigest?: unknown }
      if (typeof parsed?.inputDigest === 'string') existingInputDigest = parsed.inputDigest
    }
    catch {}
    if (existingInputDigest !== inputDigest) {
      await rm(join(directory, 'CMakeCache.txt'), { force: true }).catch(() => {})
      await rm(join(directory, 'CMakeFiles'), { recursive: true, force: true }).catch(() => {})
    }
    await run('host configure', ['cmake', '-S', firmwareDir, '-B', directory, '-DCMAKE_BUILD_TYPE=Release', '-DDRONE_PICO2=OFF', '-DDRONE_WATCHDOG_TEST=OFF', '-DDRONE_SENSOR_BENCH=OFF', '-DDRONE_DELTA_BENCH=OFF', `-DDRONE_HOST_SANITIZERS=${sanitizers ? 'ON' : 'OFF'}`], project, env)
    await run('host compile', ['cmake', '--build', directory, '--parallel', '2'], project, env)
    await run('host contracts', ['ctest', '--test-dir', directory, '--output-on-failure'], project, env)
    const digests = await readHostArtifactDigests(directory)
    if (!digests) throw new Error('Host runtime build did not produce all expected artifacts')
    await writeFile(stampPath, `${JSON.stringify({ inputDigest, artifacts: digests })}\n`, 'utf8')
  })

  return { target, directory, artifact, physicalFlightEnabled: false as const }
}
