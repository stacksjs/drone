import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { inspectPx4Current } from '../../resources/functions/drone/drivers/px4-current'
import { sharedHomeSurvey } from '../../scripts/qualify-farm-optics'

const file = 'tests/fixtures/px4-current.csv'
const csv = readFileSync(file, 'utf8')
const header = csv.split('\n')[0]!
function sample(time: number, current: string, fields: Partial<Record<string, string>> = {}) {
  const base = [time, 1, 0, 0, 1, 4, 16, current, 15, 0, 0, 0]
  return header.split(',').map((key, i) => fields[key] ?? base[i]).join(',')
}

test('recorded peaks refer only to measurements, never to averaged current or unobserved load', () => {
  expect(inspectPx4Current(csv, 200000)).toMatchObject({
    peak: { row: 3, currentA: 65.48 }, usableRows: 3, maxGapUs: 200000,
    longestAboveContinuous: { firstRow: 2, lastRow: 3, spanUs: 200000 },
    concerns: [
      { reason: 'above-continuous-rating', count: 2, firstRow: 2 },
      { reason: 'above-burst-rating', count: 1, firstRow: 3 },
      { reason: 'unavailable-discharge-current', count: 1, firstRow: 4 },
    ],
    calibrationVerified: false, powerPathVerified: false, physicalFlightEnabled: false,
  })
  for (const value of ['-1', 'nan', 'inf', '-2', '1e40']) {
    const result = inspectPx4Current([header, sample(1, value), sample(2, value)].join('\r\n'), 1)
    expect(result).toMatchObject({ peak: null, usableRows: 0, concerns: [{ reason: 'unavailable-discharge-current', count: 2 }] })
  }
})

test('compare exact limits and split sampled spans on gaps, missing data and returns to 30 A', () => {
  const rows = Array.from({ length: 301 }, (_, i) => sample(1 + i * 200000, '60'))
  const review = (items: string[], gap = 200000) => inspectPx4Current([header, ...items].join('\n'), gap)
  expect(review(rows).concerns).toEqual([
    { reason: 'above-continuous-rating', firstRow: 1, count: 301 },
    { reason: 'sample-span-at-least-burst-limit', firstRow: 301, count: 1 },
  ])
  expect(review(rows, 199999).longestAboveContinuous?.spanUs).toBe(0)
  expect(review(rows, 199999).concerns[1]?.count).toBe(300)
  for (const value of ['-1', '30']) {
    const changed = [...rows]
    changed[150] = sample(30000001, value)
    expect(review(changed).longestAboveContinuous?.spanUs).toBe(29800000)
  }
  expect(review([sample(1, '0'), sample(2, '30')]).concerns).toEqual([])
  expect(review([sample(1, '30')]).concerns[0]?.reason).toBe('single-sample')
})

test('reject mismatched power sources and flag battery alerts even at low current', () => {
  for (const fields of [{ id: '2' }, { priority: '1' }, { source: '2' }, { cell_count: '6' }, { connected: '0' }, { voltage_v: 'nan' }]) {
    const result = inspectPx4Current([header, sample(1, '2'), sample(2, '100', fields)].join('\n'), 1)
    expect(result.peak?.currentA).toBe(2)
    expect(result.concerns.length).toBe(1)
  }
  for (const field of ['warning', 'faults', 'is_powering_off']) {
    expect(inspectPx4Current([header, sample(1, '1', { [field]: '1' })].join('\n'), 1).concerns[0]?.reason).toBe('battery-alert')
  }
})

test('reject replay, malformed input and nonpositive or fractional gap budgets', () => {
  for (const bad of [csv.replace('1200000', '1000000'), csv.replace('1400000', '1'), csv.replace('current_average_a', 'current_a'),
    csv.replace('timestamp', 'other'), csv.replace('31.68', 'x'), csv + '\n', csv.replace('1000000', '0')])
    expect(() => inspectPx4Current(bad, 1)).toThrow()
  for (const gap of [0, 0.5, Infinity, Number.MAX_SAFE_INTEGER + 1]) expect(() => inspectPx4Current(csv, gap)).toThrow()
})

test('offline command separates review from invalid input without echoing private paths', () => {
  const run = (path: string, limit: string, ...args: string[]) => spawnSync(process.execPath,
    ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'telemetry:inspect-current', path, limit, ...args], { encoding: 'utf8', timeout: 30000 })
  const review = run(file, '200000')
  expect(review.status).toBe(2)
  expect(JSON.parse(review.stdout)).toEqual(inspectPx4Current(csv, 200000))
  for (const result of [run(file, '2e5'), run('vendor-private.csv', '1'),
    run(file, '200000', '--sites', '12'), run(file, '200000', '--capacity-wh', '70'),
    run(file, '200000', '--survey', 'whole-pack', '--sites', '8'),
    run(file, '200000', '--survey', 'whole-pack', '--capacity-wh', '7e1')]) {
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
    expect(result.stderr.trim()).toBe('Cannot inspect PX4 battery_status CSV')
  }
}, 100000)

test('integrate adjacent battery readings by elapsed time and pair voltage with current on each row', () => {
  const text = [header + ',discharged_mah,temperature',
    sample(1000000, '10', { voltage_v: '16' }) + ',200,26',
    sample(2000000, '20', { voltage_v: '14' }) + ',205,nan',
    sample(5000000, '0', { voltage_v: '15' }) + ',212.5,30'].join('\n')
  const review = inspectPx4Current(text, 3000000)
  expect(review.concerns).toEqual([])
  const load = review.sampledLoad
  // 220 W for the first second, 140 W for the next three.
  expect(load).toMatchObject({
    pairs: 2, coveredUs: 4000000, omittedUs: 0, completeSpan: true,
    peak: { row: 2, watts: 280 }, minimumVoltage: { row: 2, volts: 14 },
    estimate: { meanWatts: 160, chargeMah: 12.5 },
    reportedCharge: { deltaMah: 12.5, differenceMah: 0 },
    batteryTemperature: { rows: 2, maximum: { row: 3, celsius: 30 } },
    wiringTemperatureVerified: false, usableEnergyVerified: false,
  })
  expect(load.estimate!.energyWh).toBeCloseTo(640 / 3600, 12)
  const gap = inspectPx4Current(text, 2999999).sampledLoad
  expect(gap).toMatchObject({ pairs: 1, coveredUs: 1000000, omittedUs: 3000000, completeSpan: false, reportedCharge: null })
  expect(gap.estimate!.energyWh).toBeCloseTo(220 / 3600, 12)
})

test('unusable and alert rows split the integration without removing recorded current peaks', () => {
  for (const fields of [{ priority: '1' }, { connected: '0' }, { warning: '2' }, { faults: '1' }, { is_powering_off: '1' },
    { voltage_v: 'nan' }, { current_a: '-1' }, { current_a: '1e-80' }, { current_a: '-1e-999' }]) {
    const rows = [sample(1, '1'), sample(2, '1'), sample(3, '25', fields), sample(4, '2'), sample(5, '2')]
    const result = inspectPx4Current([header, ...rows].join('\n'), 1)
    expect(result.concerns.length).toBeGreaterThan(0)
    expect(result.sampledLoad).toMatchObject({ pairs: 2, coveredUs: 2, omittedUs: 2, completeSpan: false, estimate: { meanWatts: 24 } })
    if ('warning' in fields) expect(result.peak).toEqual({ row: 3, currentA: 25 })
  }
  for (const rows of [[sample(1, '1')], [sample(1, '1'), sample(3, '1')], [sample(1, '-1'), sample(2, '1')]])
    expect(inspectPx4Current([header, ...rows].join('\n'), 1).sampledLoad).toMatchObject({
      estimate: null, completeSpan: false, reportedCharge: null, batteryTemperature: null,
    })
})

test('distinguish a reset from an unavailable charge counter and from genuinely zero load', () => {
  const read = (middle: string) => inspectPx4Current([header + ',discharged_mah',
    sample(1, '0') + ',100', sample(2, '0.0e10') + ',' + middle, sample(3, '0') + ',102'].join('\n'), 1)
  expect(read('101').sampledLoad).toMatchObject({ estimate: { energyWh: 0, chargeMah: 0 }, reportedCharge: { deltaMah: 2, differenceMah: 2 } })
  expect(read('-1').sampledLoad.reportedCharge).toBeNull()
  expect(read('99').concerns).toContainEqual({ reason: 'discharge-counter-decreased', firstRow: 2, count: 1 })
  expect(read('99').sampledLoad.estimate).toBeNull()
})

test('two traces under the lead rating fall on opposite sides of the seven-site survey energy budget', () => {
  const { longestSeconds, power } = sharedHomeSurvey('seven-loaded')
  const budgetWh = power.availableWh * (100 - power.reservePercent) / 100
  expect(longestSeconds).toBe(713)
  for (const amps of [18.5, 19.5]) {
    const samples = Array.from({ length: longestSeconds * 10 + 1 }, (_, i) =>
      sample(1000000 + i * 100000, String(amps), { voltage_v: '14' }))
    const review = inspectPx4Current([header, ...samples].join('\n'), 100000)
    expect(review.concerns).toEqual([])
    expect(review.sampledLoad.completeSpan).toBe(true)
    expect(review.sampledLoad.estimate?.meanWatts).toBe(14 * amps)
    expect(review.sampledLoad.estimate!.energyWh).toBeCloseTo(14 * amps * longestSeconds / 3600, 9)
    expect(review.sampledLoad.estimate!.energyWh <= budgetWh).toBe(14 * amps === power.hoverW)
    expect(review.sampledLoad.usableEnergyVerified).toBe(false)
  }
})

import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compareSurveyEnergy, peakEnergyWindow } from '../../resources/functions/drone/agriculture/survey-energy'

test('a moving energy peak falls between readings and remains unchanged with extra idle time', () => {
  const series = [0, 0, 100, 0, 0].map((watts, i) => ({ watts, offsetUs: i * 1000000 }))
  expect(peakEnergyWindow(series, 1000000)).toEqual({
    startOffsetUs: 1500000, endOffsetUs: 2500000, meanWatts: 75, energyWh: 75 / 3600,
  })
  expect(peakEnergyWindow(series, 4000000)?.meanWatts).toBe(25)
  expect(peakEnergyWindow(series, 4000001)).toBeNull()
  expect(() => peakEnergyWindow(series.reverse(), 1)).toThrow()
})

test('moving energy matches independent integration on irregular sample intervals', () => {
  // Integrate each clipped segment directly. Fit the quadratic on each
  // interval using three energy values, without endpoint derivatives.
  for (let n = 1; n <= 60; n++) {
    const samples = [0, 2, 5, 13, 14, 19, 23, 32, 41].map((offsetUs, i) =>
      ({ offsetUs, watts: (i * n * 17 + i * i * 3) % 91 }))
    const duration = 1 + n % 41
    function total(at: number) {
      let area = 0
      for (let i = 1; i < samples.length; i++) {
        const a = samples[i - 1]!, b = samples[i]!
        const left = Math.max(a.offsetUs, at), right = Math.min(b.offsetUs, at + duration)
        if (left >= right) continue
        const fraction = ((left + right) / 2 - a.offsetUs) / (b.offsetUs - a.offsetUs)
        area += (right - left) * ((1 - fraction) * a.watts + fraction * b.watts)
      }
      return area
    }
    let best = 0
    for (let t = 0; t <= 41 - duration; t++) {
      best = Math.max(best, total(t))
      if (t === 41 - duration) break
      const a = 2 * (total(t) + total(t + 1) - 2 * total(t + .5)), b = total(t + 1) - total(t) - a
      const root = -b / (2 * a)
      if (root > 0 && root < 1) best = Math.max(best, total(t + root))
    }
    const result = peakEnergyWindow(samples, duration)!
    expect(result.meanWatts).toBeCloseTo(best / duration, 9)
    expect(total(result.startOffsetUs)).toBeCloseTo(best, 9)
  }
})

test('reserve comparison shares the seven-site plan and withholds unknown, partial and short evidence', () => {
  const plan = sharedHomeSurvey('seven-loaded')
  const duration = plan.longestSeconds * 1000000
  const watts = plan.power.availableWh * (100 - plan.power.reservePercent) * 36 / plan.longestSeconds
  const series = [0, duration].map(offsetUs => ({ offsetUs, watts }))
  const compare = (scope: string, complete = true) => compareSurveyEnergy(scope, series, complete)
  expect(compare('whole-pack')).toMatchObject({ result: 'at-budget', model: { sites: plan.sites, longestSeconds: plan.longestSeconds,
    hoverW: plan.power.hoverW, availableWh: plan.power.availableWh, reservePercent: plan.power.reservePercent } })
  for (const scope of ['branch', 'unknown'])
    expect(compare(scope)).toMatchObject({ result: 'scope-unverified', marginWh: null, window: null })
  expect(() => compare('all')).toThrow()
  expect(compare('whole-pack', false)).toMatchObject({ result: 'incomplete-trace', window: null })
  series[1]!.offsetUs--
  expect(compare('whole-pack')).toMatchObject({ result: 'insufficient-duration', window: null })
})

test('standalone review distinguishes measured scope, short peaks, missing intervals and energy excess', () => {
  const dir = mkdtempSync(join(tmpdir(), 'battery-review-'))
  try {
    const path = join(dir, 'current.csv')
    const run = (amps: number, expected: number, special = amps, scope = 'whole-pack') => {
      const rows = Array.from({ length: 7131 }, (_, i) =>
        sample(1000000 + i * 100000, String(i === 300 ? special : amps), { voltage_v: '14' }))
      writeFileSync(path, [header, ...rows].join('\n'))
      const result = spawnSync(process.execPath,
        ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'telemetry:inspect-current', path, '100000', '--survey', scope], { encoding: 'utf8', timeout: 30000 })
      expect(result.status).toBe(expected)
      return JSON.parse(result.stdout)
    }
    const lower = run(18.5, 0)
    expect(lower.surveyEnergy.result).toBe('below-budget')
    expect(lower.surveyEnergy.marginWh).toBeCloseTo(51.8 - 259 * 713 / 3600, 10)
    expect(lower.surveyEnergy.missionEquivalenceVerified).toBe(false)
    const higher = run(19.5, 2)
    expect(higher.concerns).toEqual([])
    expect(higher.surveyEnergy.result).toBe('above-budget')
    expect(run(18.5, 2, -1).surveyEnergy).toMatchObject({ result: 'incomplete-trace', window: null })
    expect(run(18.5, 2, 18.5, 'branch').surveyEnergy.window).toBeNull()
    const peak = run(18.5, 2, 31)
    expect(peak.surveyEnergy.result).toBe('below-budget')
    expect(peak.concerns[0].reason).toBe('above-continuous-rating')
  }
  finally { rmSync(dir, { recursive: true, force: true }) }
}, 160000)

test('same measured power can cross the reserve on just one layout and on both at reduced capacity', () => {
  const series = [0, 713000000].map(offsetUs => ({ offsetUs, watts: 266 }))
  for (const sites of [7, 12] as const) {
    const plan = sharedHomeSurvey(sites === 7 ? 'seven-loaded' : 'twelve-loaded')
    const result = compareSurveyEnergy('whole-pack', series, true, sites)
    expect(result.model).toMatchObject({ sites: plan.sites, packs: plan.packs, photos: plan.photos,
      longestSeconds: plan.longestSeconds, hoverW: plan.power.hoverW, availableWh: plan.power.availableWh,
      reservePercent: plan.power.reservePercent, capacitySource: 'model' })
    expect(result.model.atBudgetMeanWatts).toBeCloseTo(51.8 * 3600 / plan.longestSeconds, 10)
    expect(result.result).toBe(sites === 7 ? 'above-budget' : 'below-budget')
    expect(result.atBudgetCapacityWh).toBeCloseTo(266 * plan.longestSeconds / 3600 / .7, 10)
    const aged = compareSurveyEnergy('whole-pack', series, true, sites, 73.5)
    expect(aged).toMatchObject({ result: 'above-budget', capacityVerified: false, missionEquivalenceVerified: false,
      model: { nominalWh: 74, availableWh: 73.5, capacitySource: 'declared' } })
    expect(aged.window).toEqual(result.window)
    expect(aged.marginWh).toBeCloseTo(result.marginWh! - .35, 10)
  }
  for (const bad of [NaN, Infinity, -1, 0, 74.001]) expect(() => compareSurveyEnergy('whole-pack', series, true, 12, bad)).toThrow()
  series[1]!.offsetUs = 697000000
  const narrow = compareSurveyEnergy('whole-pack', series, true, 12)
  expect(compareSurveyEnergy('whole-pack', series, true, 12, narrow.atBudgetCapacityWh!).result).toBe('at-budget')
  expect(compareSurveyEnergy('whole-pack', series, true, 7).result).toBe('insufficient-duration')
  for (const scope of ['branch', 'unknown'])
    expect(compareSurveyEnergy(scope, series, true, 12)).toMatchObject({ result: 'scope-unverified', atBudgetCapacityWh: null })
  expect(compareSurveyEnergy('whole-pack', series, false, 12)).toMatchObject({ result: 'incomplete-trace', atBudgetCapacityWh: null })
  series[1]!.offsetUs--
  expect(compareSurveyEnergy('whole-pack', series, true, 12)).toMatchObject({ result: 'insufficient-duration', atBudgetCapacityWh: null })
})
