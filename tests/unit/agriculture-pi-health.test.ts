import { expect, test } from 'bun:test'
import { piBoard, piReading, piSnapshots } from '../../resources/functions/drone/agriculture/pi-health'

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
    const snapshots = piSnapshots(() => sequence.shift()!, () => now += 10)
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
  const clock = piSnapshots(() => reading('0'), () => time--)
  expect(() => clock.sample('before')).toThrow()
  const missing = piSnapshots(() => reading('broken'), () => 1)
  expect(() => missing.sample('before')).toThrow()
  expect(() => missing.finish()).toThrow()
})
