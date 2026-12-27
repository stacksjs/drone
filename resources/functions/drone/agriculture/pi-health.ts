import { spawn, spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { release } from 'node:os'
import type { PiMemory } from './pi-memory'
import { memorySummary, piMemory } from './pi-memory'

const flags = ['under-voltage', 'arm-frequency-capped', 'throttled', 'soft-temperature-limit']
const phases = ['before', 'mapped', 'after'] as const
type Phase = typeof phases[number]

function invalid(): never { throw new Error('Pi 5 health evidence unavailable') }

export function piBoard(model: string) {
  const match = /^(Raspberry Pi 5 Model B Rev [0-9]+\.[0-9]+)\0?$/.exec(model)
  return match?.[1] ?? invalid()
}

/** Only the requested external rail, never the sum of internal supply currents. */
export function piReading(status: string, temperature: string, supply: string) {
  const raw = /^throttled=0x([0-9a-fA-F]{1,8})\r?\n?$/.exec(status)
  const temp = /^temp=(-?\d{1,3}\.\d{1,3})'C\r?\n?$/.exec(temperature)
  const voltage = /^[ \t]*EXT5V_V[ \t]+volt\(\d+\)=(\d{1,2}\.\d{1,9})V[ \t]*\r?\n?$/.exec(supply)
  if (!raw || !temp || !voltage || Number(voltage[1]) <= 0) invalid()
  return piMeasurements(Number.parseInt(raw[1]!, 16), Number(temp[1]), Number(voltage[1]))
}

export function piMeasurements(mask: number, socCelsius: number, externalVolts: number) {
  if (!Number.isInteger(mask) || mask < 0 || mask > 0xffffffff || !Number.isFinite(socCelsius)
    || Math.abs(socCelsius) >= 1000 || !Number.isFinite(externalVolts) || externalVolts <= 0 || externalVolts >= 100) invalid()
  return {
    mask, socCelsius, externalVolts,
    active: flags.filter((_, bit) => mask & (1 << bit)),
    historical: flags.filter((_, bit) => mask & (1 << (bit + 16))),
    unknownBits: (mask & ~0x000f000f) >>> 0,
  }
}

function readFirmware(...args: string[]) {
  const result = spawnSync('/usr/bin/vcgencmd', args, {
    encoding: 'utf8', timeout: 3000, killSignal: 'SIGKILL', maxBuffer: 4096, env: { LC_ALL: 'C' },
  })
  if (result.error || result.status !== 0 || result.stderr) invalid()
  return result.stdout
}

function readFirmwareAsync(...args: string[]): Promise<string> {
  return new Promise((resolvePromise, rejectPromise) => {
    const child = spawn('/usr/bin/vcgencmd', args, {
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { LC_ALL: 'C' },
    })
    let stdout = '', stderr = '', done = false
    const reap = () => {
      if (child.pid && child.pid > 0) {
        try { process.kill(-child.pid, 'SIGKILL') }
        catch { /* already exited */ }
      }
    }
    const finish = (err?: unknown) => {
      if (done) return
      done = true
      clearTimeout(timer)
      if (err) { reap(); rejectPromise(err) }
      else resolvePromise(stdout)
    }
    const timer = setTimeout(() => finish(new Error('Pi 5 health evidence unavailable')), 3000)
    timer.unref?.()
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    child.stdout?.on('data', (chunk: string) => {
      stdout += chunk
      if (Buffer.byteLength(stdout, 'utf8') > 4096) finish(new Error('Pi 5 health evidence unavailable'))
    })
    child.stderr?.on('data', (chunk: string) => {
      stderr += chunk
      if (Buffer.byteLength(stderr, 'utf8') > 4096) finish(new Error('Pi 5 health evidence unavailable'))
    })
    child.on('error', () => finish(new Error('Pi 5 health evidence unavailable')))
    child.on('close', (code) => {
      if (done) return
      if (code !== 0 || stderr) finish(new Error('Pi 5 health evidence unavailable'))
      else finish()
    })
  })
}

export async function observeAsync() {
  const [status, temperature, supply, meminfo] = await Promise.all([
    readFirmwareAsync('get_throttled'),
    readFirmwareAsync('measure_temp'),
    readFirmwareAsync('pmic_read_adc', 'EXT5V_V'),
    readFile('/proc/meminfo', 'utf8'),
  ])
  return { ...piReading(status, temperature, supply), memory: piMemory(meminfo) }
}

function observe() {
  const temperature = readFirmware('measure_temp')
  const supply = readFirmware('pmic_read_adc', 'EXT5V_V')
  return { ...piReading(readFirmware('get_throttled'), temperature, supply), memory: piMemory(readFileSync('/proc/meminfo', 'utf8')) }
}

export function piSnapshots(read: typeof observe, now: () => number) {
  const start = now()
  const samples: Array<ReturnType<typeof observe> & { phase: Phase, elapsedMs: number }> = []
  return {
    sample(phase: Phase) {
      if (phase !== phases[samples.length]) invalid()
      const reading = read()
      const elapsedMs = now() - start
      if (!Number.isFinite(elapsedMs) || elapsedMs < (samples.at(-1)?.elapsedMs ?? 0)) invalid()
      samples.push({ phase, elapsedMs, ...reading })
    },
    finish() {
      if (samples.length !== phases.length) invalid()
      let lowestObservedVolts = Infinity, highestObservedCelsius = -Infinity, reviewRequired = false
      for (const s of samples) {
        if (s.mask !== 0) reviewRequired = true
        if (s.externalVolts < lowestObservedVolts) lowestObservedVolts = s.externalVolts
        if (s.socCelsius > highestObservedCelsius) highestObservedCelsius = s.socCelsius
      }
      return {
        samples, memorySummary: memorySummary(samples), reviewRequired,
        lowestObservedVolts,
        highestObservedCelsius,
      }
    },
  }
}

function boardModel() {
  if (process.platform !== 'linux' || process.arch !== 'arm64' || process.getuid?.() === 0) invalid()
  return piBoard(readFileSync('/proc/device-tree/model', 'utf8'))
}

type PowerCell = 'max_current' | 'usb_max_current_enable' | 'usb_over_current_detected' | 'power_reset'
type PowerProperty = PowerCell | 'usbpd_power_data_objects'
const resetFlags = ['over-voltage', 'under-voltage', 'over-temperature', 'enable-signal', 'watchdog']

// Pi boot firmware publishes fixed source PDOs as big-endian cells, with
// optional trailing zero slots. Keep the raw words even for unfamiliar offers.
function pdOffers(data: Uint8Array | null) {
  if (data === null) return null
  if (!data.byteLength || data.byteLength > 28 || data.byteLength % 4) invalid()
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const words = Array.from({ length: data.byteLength / 4 }, (_, i) => view.getUint32(i * 4, false))
  const fixed: { millivolts: number, milliamps: number }[] = []
  let padding = false
  for (const word of words) {
    if (!word) {
      padding = true
      continue
    }
    const millivolts = ((word >>> 10) & 1023) * 50
    const milliamps = (word & 1023) * 10
    const previous = fixed.at(-1)
    if (padding || word >>> 30 || !milliamps || milliamps > 5000 || millivolts > 20000
      || (previous ? millivolts <= previous.millivolts : millivolts !== 5000))
      return { words, fixed: null, advertised5VMa: null }
    fixed.push({ millivolts, milliamps })
  }
  return { words, fixed, advertised5VMa: fixed[0]?.milliamps ?? null }
}

// Boot declarations can include overrides. They never measure delivered current.
export function piBootPower(read: (key: PowerProperty) => Uint8Array | null) {
  function cell(key: PowerCell) {
    const data = read(key)
    if (data === null) return null
    if (data.byteLength !== 4) invalid()
    return new DataView(data.buffer, data.byteOffset, 4).getUint32(0, false)
  }
  const reportedMaxMa = cell('max_current')
  const limit = cell('usb_max_current_enable')
  const overCurrent = cell('usb_over_current_detected')
  const resetMask = cell('power_reset')
  return {
    usbPd: pdOffers(read('usbpd_power_data_objects')),
    reportedMaxMa, highUsbLimit: limit === null ? null : limit !== 0,
    usbBootOverCurrent: overCurrent === null ? null : overCurrent !== 0,
    resetMask, resetReasons: resetMask === null ? null : resetFlags.filter((_, bit) => resetMask & (1 << bit)),
    unknownResetBits: resetMask === null ? null : (resetMask & ~0x1f) >>> 0,
  }
}

export function piBenchMonitor(model: string, bootPower: ReturnType<typeof piBootPower>, read: typeof observe, now: () => number) {
  const snapshots = piSnapshots(read, now)
  snapshots.sample('before')
  return {
    mapped() { snapshots.sample('mapped') },
    finish() {
      snapshots.sample('after')
      const summary = snapshots.finish()
      // Compare with the planned 5 A bench supply. Bit 3 alone is the enable signal.
      const reviewRequired = summary.reviewRequired || bootPower.reportedMaxMa !== 5000
        || bootPower.usbPd?.advertised5VMa !== 5000
        || bootPower.highUsbLimit !== true || bootPower.usbBootOverCurrent !== false
        || (bootPower.resetMask !== 0 && bootPower.resetMask !== 8)
      return { kind: 'pi5-bench-snapshots-v4', model, kernel: release(), bootPower, ...summary, reviewRequired }
    },
  }
}

export function startPiHealth() {
  const model = boardModel()
  const bootPower = piBootPower((key) => {
    try { return readFileSync('/proc/device-tree/chosen/power/' + key) }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return null
      throw error
    }
  })
  return piBenchMonitor(model, bootPower, observe, () => performance.now())
}

// Only replay of v1 manifests can omit memory.
type SeriesReading = ReturnType<typeof piMeasurements> & { memory?: PiMemory }

export function piSeriesMonitor(model: string, read: () => SeriesReading, now: () => number) {
  const start = now()
  const samples: Array<SeriesReading & { sequence: number, elapsedMs: number }> = []
  let stopped = false
  function sample(sequence: number) {
    if (stopped || sequence !== samples.length) invalid()
    stopped = true
    const reading = read()
    const elapsedMs = now() - start
    if (!Number.isFinite(elapsedMs) || elapsedMs < (samples.at(-1)?.elapsedMs ?? 0)) invalid()
    if (samples.length > 0 && (reading.memory !== undefined) !== (samples[0]!.memory !== undefined)) invalid()
    if (reading.active.length || reading.unknownBits)
      throw new Error('Pi series stopped at checkpoint ' + sequence + ' with firmware mask 0x' + reading.mask.toString(16))
    samples.push({ sequence, elapsedMs, ...reading })
    stopped = false
  }
  // Zero is the open camera immediately before the first trigger.
  return {
    sample,
    finish(count: number) {
      if (stopped || count < 2 || samples.length !== count + 1) invalid()
      stopped = true
      let lowestObservedVolts = Infinity, highestObservedCelsius = -Infinity, reviewRequired = false, hasMemory = false
      for (const s of samples) {
        if (s.mask !== 0) reviewRequired = true
        if (s.memory !== undefined) hasMemory = true
        if (s.externalVolts < lowestObservedVolts) lowestObservedVolts = s.externalVolts
        if (s.socCelsius > highestObservedCelsius) highestObservedCelsius = s.socCelsius
      }
      return {
        ...(hasMemory
          ? { kind: 'pi5-series-snapshots-v2', memorySummary: memorySummary(samples) }
          : { kind: 'pi5-series-snapshots-v1' }),
        model, kernel: release(), samples,
        reviewRequired,
        lowestObservedVolts,
        highestObservedCelsius,
      }
    },
  }
}

export function startPiSeriesHealth() {
  return piSeriesMonitor(boardModel(), observe, () => performance.now())
}

export async function piBenchMonitorAsync(model: string, bootPower: ReturnType<typeof piBootPower>, read: () => Promise<ReturnType<typeof observe>>, now: () => number) {
  const start = now()
  const samples: Array<ReturnType<typeof observe> & { phase: Phase, elapsedMs: number }> = []
  async function sample(phase: Phase) {
    if (phase !== phases[samples.length]) invalid()
    const reading = await read()
    const elapsedMs = now() - start
    if (!Number.isFinite(elapsedMs) || elapsedMs < (samples.at(-1)?.elapsedMs ?? 0)) invalid()
    samples.push({ phase, elapsedMs, ...reading })
  }
  await sample('before')
  return {
    mapped: () => sample('mapped'),
    async finish() {
      await sample('after')
      if (samples.length !== phases.length) invalid()
      let lowestObservedVolts = Infinity, highestObservedCelsius = -Infinity, reviewRequired = false
      for (const s of samples) {
        if (s.mask !== 0) reviewRequired = true
        if (s.externalVolts < lowestObservedVolts) lowestObservedVolts = s.externalVolts
        if (s.socCelsius > highestObservedCelsius) highestObservedCelsius = s.socCelsius
      }
      const summary = { samples, memorySummary: memorySummary(samples), reviewRequired, lowestObservedVolts, highestObservedCelsius }
      const fullReview = summary.reviewRequired || bootPower.reportedMaxMa !== 5000
        || bootPower.usbPd?.advertised5VMa !== 5000
        || bootPower.highUsbLimit !== true || bootPower.usbBootOverCurrent !== false
        || (bootPower.resetMask !== 0 && bootPower.resetMask !== 8)
      return { kind: 'pi5-bench-snapshots-v4', model, kernel: release(), bootPower, ...summary, reviewRequired: fullReview }
    },
  }
}

export async function startPiHealthAsync() {
  if (process.platform !== 'linux' || process.arch !== 'arm64' || process.getuid?.() === 0) invalid()
  const model = piBoard(await readFile('/proc/device-tree/model', 'utf8'))
  const keys: PowerProperty[] = ['max_current', 'usb_max_current_enable', 'usb_over_current_detected', 'power_reset', 'usbpd_power_data_objects']
  const map = new Map<PowerProperty, Uint8Array | null>()
  for (const key of keys) {
    try { map.set(key, await readFile('/proc/device-tree/chosen/power/' + key)) }
    catch (error) {
      if (error instanceof Error && 'code' in error && error.code === 'ENOENT') map.set(key, null)
      else throw error
    }
  }
  const bootPower = piBootPower(key => map.get(key) ?? null)
  return piBenchMonitorAsync(model, bootPower, observeAsync, () => performance.now())
}

export function piSeriesMonitorAsync(model: string, read: () => Promise<SeriesReading>, now: () => number) {
  const start = now()
  const samples: Array<SeriesReading & { sequence: number, elapsedMs: number }> = []
  let stopped = false
  async function sample(sequence: number) {
    if (stopped || sequence !== samples.length) invalid()
    stopped = true
    const reading = await read()
    const elapsedMs = now() - start
    if (!Number.isFinite(elapsedMs) || elapsedMs < (samples.at(-1)?.elapsedMs ?? 0)) invalid()
    if (samples.length > 0 && (reading.memory !== undefined) !== (samples[0]!.memory !== undefined)) invalid()
    if (reading.active.length || reading.unknownBits)
      throw new Error('Pi series stopped at checkpoint ' + sequence + ' with firmware mask 0x' + reading.mask.toString(16))
    samples.push({ sequence, elapsedMs, ...reading })
    stopped = false
  }
  return {
    sample,
    finish(count: number) {
      if (stopped || count < 2 || samples.length !== count + 1) invalid()
      stopped = true
      let lowestObservedVolts = Infinity, highestObservedCelsius = -Infinity, reviewRequired = false, hasMemory = false
      for (const s of samples) {
        if (s.mask !== 0) reviewRequired = true
        if (s.memory !== undefined) hasMemory = true
        if (s.externalVolts < lowestObservedVolts) lowestObservedVolts = s.externalVolts
        if (s.socCelsius > highestObservedCelsius) highestObservedCelsius = s.socCelsius
      }
      return {
        ...(hasMemory
          ? { kind: 'pi5-series-snapshots-v2', memorySummary: memorySummary(samples) }
          : { kind: 'pi5-series-snapshots-v1' }),
        model, kernel: release(), samples, reviewRequired, lowestObservedVolts, highestObservedCelsius,
      }
    },
  }
}

export async function startPiSeriesHealthAsync() {
  if (process.platform !== 'linux' || process.arch !== 'arm64' || process.getuid?.() === 0) invalid()
  const model = piBoard(await readFile('/proc/device-tree/model', 'utf8'))
  return piSeriesMonitorAsync(model, observeAsync, () => performance.now())
}
