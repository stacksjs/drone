import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { release } from 'node:os'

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

function observe() {
  const temperature = readFirmware('measure_temp')
  const supply = readFirmware('pmic_read_adc', 'EXT5V_V')
  return piReading(readFirmware('get_throttled'), temperature, supply)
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
      return {
        samples, reviewRequired: samples.some(s => s.mask !== 0),
        lowestObservedVolts: Math.min(...samples.map(s => s.externalVolts)),
        highestObservedCelsius: Math.max(...samples.map(s => s.socCelsius)),
      }
    },
  }
}

function boardModel() {
  if (process.platform !== 'linux' || process.arch !== 'arm64' || process.getuid?.() === 0) invalid()
  return piBoard(readFileSync('/proc/device-tree/model', 'utf8'))
}

export function startPiHealth() {
  const model = boardModel()
  const snapshots = piSnapshots(observe, () => performance.now())
  snapshots.sample('before')
  return {
    mapped() { snapshots.sample('mapped') },
    finish() {
      snapshots.sample('after')
      return { kind: 'pi5-bench-snapshots-v1', model, kernel: release(), ...snapshots.finish() }
    },
  }
}

export function piSeriesMonitor(model: string, read: typeof observe, now: () => number) {
  const start = now()
  const samples: Array<ReturnType<typeof observe> & { sequence: number, elapsedMs: number }> = []
  let stopped = false
  function sample(sequence: number) {
    if (stopped || sequence !== samples.length) invalid()
    stopped = true
    const reading = read()
    const elapsedMs = now() - start
    if (!Number.isFinite(elapsedMs) || elapsedMs < (samples.at(-1)?.elapsedMs ?? 0)) invalid()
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
      return {
        kind: 'pi5-series-snapshots-v1', model, kernel: release(), samples,
        reviewRequired: samples.some(s => s.mask !== 0),
        lowestObservedVolts: Math.min(...samples.map(s => s.externalVolts)),
        highestObservedCelsius: Math.max(...samples.map(s => s.socCelsius)),
      }
    },
  }
}

export function startPiSeriesHealth() {
  return piSeriesMonitor(boardModel(), observe, () => performance.now())
}
