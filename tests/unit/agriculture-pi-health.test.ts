import { readFileSync } from 'node:fs'
import { expect, test } from 'bun:test'
import { piBenchMonitor, piBoard, piBootPower, piReading, piSnapshots } from '../../resources/functions/drone/agriculture/pi-health'
import { memorySummary, piMemory } from '../../resources/functions/drone/agriculture/pi-memory'

const info = 'MemTotal:   900000 kB\nMemAvailable:  500000 kB\nHugePages_Total: 0\nSwapTotal: 2048 kB\nSwapFree: 2048 kB\n'
const memory = piMemory(info)
const temp = "temp=52.8'C\n"
const rail = '     EXT5V_V volt(24)=5.10942000V\n'
const reading = (mask: string) => piReading('throttled=0x' + mask + '\n', temp, rail)

test('Pi 5 model and selected firmware readings require complete matching responses', () => {
  expect(piBoard('Raspberry Pi 5 Model B Rev 1.0\0')).toBe('Raspberry Pi 5 Model B Rev 1.0')
  for (const model of ['Raspberry Pi 4 Model B Rev 1.0', 'Raspberry Pi 5 Model B Rev 1.0\0other', 'linux-arm64'])
    expect(() => piBoard(model)).toThrow()
  expect(reading('0')).toEqual({ mask: 0, socCelsius: 52.8, externalVolts: 5.10942, active: [], historical: [], unknownBits: 0 })
  for (const value of ['10000x', '0\nthrottled=0x0', '100000000', '']) expect(() => reading(value)).toThrow()
  for (const supply of [rail.replace('EXT5V_V', 'VDD_CORE_V'), rail.replace('5.10942000', '0.0'), rail + rail, 'error=1'])
    expect(() => piReading('throttled=0x0', temp, supply)).toThrow()
  expect(() => piReading('throttled=0x0', 'temp=NaN', rail)).toThrow()
})

test('separate active and historical Pi warnings and preserve unknown high bits', () => {
  expect(reading('8005000a')).toMatchObject({
    active: ['arm-frequency-capped', 'soft-temperature-limit'],
    historical: ['under-voltage', 'throttled'], unknownBits: 2147483648,
  })
  for (const mask of ['0', '1', '80000', '80000000']) {
    const sequence = [reading(mask), piReading('throttled=0x0', "temp=64.0'C", 'EXT5V_V volt(24)=4.98V'), reading('0')]
    let now = 0
    const snapshots = piSnapshots(() => ({ ...sequence.shift()!, memory }), () => now += 10)
    expect(() => snapshots.sample('mapped')).toThrow()
    snapshots.sample('before')
    expect(() => snapshots.finish()).toThrow()
    snapshots.sample('mapped')
    snapshots.sample('after')
    expect(snapshots.finish()).toMatchObject({ reviewRequired: mask !== '0', highestObservedCelsius: 64, lowestObservedVolts: 4.98 })
    expect(snapshots.finish().samples.map(s => s.elapsedMs)).toEqual([10, 20, 30])
    expect(() => snapshots.sample('after')).toThrow()
  }
})

test('a failed probe or regressing local clock cannot complete a report', () => {
  let time = 0
  const clock = piSnapshots(() => ({ ...reading('0'), memory }), () => time--)
  expect(() => clock.sample('before')).toThrow()
  const missing = piSnapshots(() => ({ ...reading('broken'), memory }), () => 1)
  expect(() => missing.sample('before')).toThrow()
  expect(() => missing.finish()).toThrow()
})

const powerCells = {
  max_current: '00001388', usb_max_current_enable: '00000001',
  usb_over_current_detected: '00000000', power_reset: '00000000',
  // Published Pi 5 boot capture with the 27 W supply, including three blank slots.
  // https://forums.raspberrypi.com/viewtopic.php?p=2286558
  usbpd_power_data_objects: '0a0191f40002d12c0003c0e10004b0b4000000000000000000000000',
}

function bench(overrides: Partial<Record<keyof typeof powerCells, string | null>>, mask = '0') {
  const cells = { ...powerCells, ...overrides }
  const boot = piBootPower((key) => {
    const value = cells[key]
    return value === null ? null : Buffer.from(value, 'hex')
  })
  const monitor = piBenchMonitor(piBoard('Raspberry Pi 5 Model B Rev 1.0'), boot, () => ({ ...reading(mask), memory }), () => 0)
  monitor.mapped()
  return monitor.finish()
}

test('boot current and USB policy stay distinct even when all workload samples are clean', () => {
  expect(bench({})).toMatchObject({
    kind: 'pi5-bench-snapshots-v4', reviewRequired: false,
    memorySummary: { lowestAvailableKiB: 500000, lowestAvailableIndex: 0, highestSwapUsedKiB: 0, lowestCmaFreeKiB: null },
    bootPower: { reportedMaxMa: 5000, highUsbLimit: true, usbBootOverCurrent: false, resetMask: 0, resetReasons: [], unknownResetBits: 0 },
  })
  expect(bench({ max_current: '00000bb8' })).toMatchObject({
    reviewRequired: true, bootPower: { reportedMaxMa: 3000, highUsbLimit: true },
  })
  expect(bench({ usb_max_current_enable: '00000000' }).reviewRequired).toBe(true)
  expect(bench({ usb_over_current_detected: '00000002' })).toMatchObject({
    reviewRequired: true, bootPower: { usbBootOverCurrent: true },
  })
  expect(bench({}, '10000').reviewRequired).toBe(true)
})

test('Pi source offers distinguish a 5 V advertisement from boot overrides and higher voltage ratings', () => {
  const usbPd = bench({}).bootPower.usbPd
  expect(usbPd?.fixed).toEqual([
    { millivolts: 5000, milliamps: 5000 },
    { millivolts: 9000, milliamps: 3000 },
    { millivolts: 12000, milliamps: 2250 },
    { millivolts: 15000, milliamps: 1800 },
  ])
  expect(usbPd?.words).toEqual([0x0a0191f4, 0x0002d12c, 0x0003c0e1, 0x0004b0b4, 0, 0, 0])
  expect(bench({ usbpd_power_data_objects: '000191f4' }).reviewRequired).toBe(false)
  expect(bench({ usbpd_power_data_objects: '0001912c0002d1f4' })).toMatchObject({
    reviewRequired: true, bootPower: { reportedMaxMa: 5000, highUsbLimit: true, usbPd: { advertised5VMa: 3000 } },
  })
  expect(bench({ usbpd_power_data_objects: null }).bootPower.usbPd).toBeNull()
  expect(bench({ usbpd_power_data_objects: '00000000'.repeat(7) })).toMatchObject({
    reviewRequired: true, bootPower: { usbPd: { fixed: [], advertised5VMa: null } },
  })
})

test('inconsistent or unsupported PDOs withhold the whole interpretation and preserve the raw words', () => {
  for (const data of [
    'f491010a', '0002d1f4', '000191f5', '00019000', '000191f4c002d12c',
    '000191f4000000000002d12c', '000191f4000191f4', '000191f40003c0e10002d12c', '000191f40006912c',
  ]) {
    const result = bench({ usbpd_power_data_objects: data })
    expect(result.reviewRequired).toBe(true)
    expect(result.bootPower.usbPd).toMatchObject({ fixed: null, advertised5VMa: null })
    expect(result.bootPower.usbPd?.words.map(w => w.toString(16).padStart(8, '0')).join('')).toBe(data)
  }
  expect(() => bench({ usbpd_power_data_objects: '000191f4' + '00000000'.repeat(7) })).toThrow()
})

test('boot reset evidence preserves unknown bits and separates the enable signal from faults', () => {
  expect(bench({ power_reset: '00000008' })).toMatchObject({
    reviewRequired: false, bootPower: { resetReasons: ['enable-signal'] },
  })
  expect(bench({ power_reset: '80000017' })).toMatchObject({
    reviewRequired: true, bootPower: {
      unknownResetBits: 2147483648, resetReasons: ['over-voltage', 'under-voltage', 'over-temperature', 'watchdog'],
    },
  })
  expect(bench({ power_reset: '80000000' }).reviewRequired).toBe(true)
  expect(bench({ power_reset: '00000002' }).reviewRequired).toBe(true)
})

test('absent boot cells require review and malformed cells cannot produce a receipt', () => {
  for (const key of Object.keys(powerCells)) {
    expect(bench({ [key]: null }).reviewRequired).toBe(true)
    for (const invalid of ['', '000000', '0000000000']) expect(() => bench({ [key]: invalid })).toThrow()
  }
  expect(bench({ power_reset: null }).bootPower).toMatchObject({ resetMask: null, resetReasons: null, unknownResetBits: null })
  expect(() => piBootPower(() => { throw new Error('permission denied') })).toThrow('permission denied')
})

test('system memory observations keep the first minimum and separate CMA and swap', () => {
  const first = piMemory(info + 'CmaTotal: 8192 kB\nCmaFree: 4096 kB\n')
  const low = { ...first, availableKiB: 0, swapFreeKiB: 1024 }
  expect(memorySummary([first, low, { ...low, cmaFreeKiB: 0 }].map(memory => ({ memory })))).toEqual({
    lowestAvailableKiB: 0, lowestAvailableIndex: 1, highestSwapUsedKiB: 1024, lowestCmaFreeKiB: 0,
  })
  for (const other of [memory, { ...first, totalKiB: 999999 }, { ...first, swapTotalKiB: 4096 }])
    expect(() => memorySummary([{ memory: first }, { memory: other }])).toThrow()
  for (const bad of [info + info, info.replace('MemAvailable', 'MemFree'), info.replace('500000', '900001'),
    info.replace('kB', 'MB'), info.replace('2048', '0'), info.replace('500000', '-1'),
    info + 'CmaFree: 0 kB', info + 'CmaTotal: 0 kB', info + 'CmaTotal: 1 kB\nCmaFree: 2 kB'])
    expect(() => piMemory(bad)).toThrow()
})

test('a kernel without a CMA pool is recorded as having none', () => {
  // Counters printed by a hosted Linux x64 runner on 2026-12-23.
  const hosted = ['MemTotal:       16366604 kB', 'MemFree:        12493780 kB', 'MemAvailable:   14913688 kB', 'SwapCached:            0 kB',
    'SwapTotal:       3145724 kB', 'SwapFree:        3145724 kB', 'CmaTotal:              0 kB', 'CmaFree:         1478656 kB'].join('\n')
  expect(piMemory(hosted)).toEqual({ totalKiB: 16366604, availableKiB: 14913688, swapTotalKiB: 3145724, swapFreeKiB: 3145724, cmaTotalKiB: null, cmaFreeKiB: null })
  expect(piMemory(info + 'CmaTotal: 0 kB\nCmaFree: 0 kB')).toEqual(piMemory(info))
  expect(() => piMemory(hosted.replace(/\nCmaFree.*/, ''))).toThrow()
})

test.skipIf(process.platform !== 'linux')('read the running Linux kernel memory counters', () => {
  const source = readFileSync('/proc/meminfo', 'utf8')
  const counters = source.split('\n').filter(line => /^(Mem|Swap|Cma)/.test(line)).join('\n')
  try { expect(piMemory(source).totalKiB).toBeGreaterThan(0) }
  catch (cause) { throw new Error('Kernel counters rejected\n' + counters, { cause }) }
})
