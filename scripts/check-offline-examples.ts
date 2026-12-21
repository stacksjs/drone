import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { farmCommandResult } from './farm-command-result'

export const offlineExamples = [
  'tests/fixtures/px4-current.csv', 'tests/fixtures/px4-compass.csv',
  'tests/fixtures/px4-source-export.txt', 'tests/fixtures/px4-imu.csv', 'tests/fixtures/px4-position.csv', 'tests/fixtures/px4-gps.csv',
  'examples/herd/labels.csv', 'examples/herd/predictions.csv', 'examples/farming-x500-costs.csv',
  'examples/herd/split.csv', 'examples/herd/split-protocol.txt',
]

// Run from the installed directory with relative paths, as the offline operator does.
export function checkOfflineExamples(installed: string) {
  function check(expected: 0 | 2, ...args: string[]) {
    const start = performance.now()
    const result = spawnSync('./drone', args, { cwd: installed, encoding: 'utf8', timeout: 90000 })
    return farmCommandResult('drone', args[0]!, expected, result, performance.now() - start)
  }
  function hash(path: string) {
    return createHash('sha256').update(readFileSync(join(installed, path))).digest('hex')
  }
  const source = 'tests/fixtures/px4-source-export.txt'
  const pilot = check(2, 'telemetry:inspect-px4', source)
  assert.equal(pilot.sha256, hash(source))
  assert.equal(pilot.pilotAuthorityVerified, false)
  assert.deepEqual(pilot.concerns, ['manual-source-is-not-rc-only', 'usb-waits-for-host-bytes'])
  const power = check(2, 'telemetry:inspect-px4', source, '--pm02')
  assert.equal(power.sha256, pilot.sha256)
  assert.deepEqual(power.concerns, [...pilot.concerns, 'missing-BAT1_SOURCE', 'missing-BAT1_V_CHANNEL',
    'missing-BAT1_N_CELLS', 'missing-BAT1_CAPACITY', 'missing-BAT1_V_DIV', 'missing-BAT1_A_PER_V',
    'missing-BAT_V_OFFS_CURR', 'missing-BAT1_I_OVERWRITE'])
  assert.equal(power.battery.powerPathVerified, false)
  assert.equal(power.battery.usableEnergyVerified, false)
  assert.equal(power.battery.calibrationVerified, false)
  const current = 'tests/fixtures/px4-current.csv'
  const load = check(2, 'telemetry:inspect-current', current, '200000')
  assert.equal(load.sha256, hash(current))
  assert.deepEqual(load.peak, { row: 3, currentA: 65.48 })
  assert.equal(load.usableRows, 3)
  assert.deepEqual(load.concerns, [
    { reason: 'above-continuous-rating', count: 2, firstRow: 2 },
    { reason: 'above-burst-rating', count: 1, firstRow: 3 },
    { reason: 'unavailable-discharge-current', count: 1, firstRow: 4 },
  ])
  assert.equal(load.powerPathVerified, false)
  const imu = 'tests/fixtures/px4-imu.csv'
  const sensors = check(0, 'telemetry:inspect-imu', imu)
  assert.equal(sensors.sha256, hash(imu))
  assert.equal(sensors.matchingRows, 3)
  assert.equal(sensors.boardVerified, false)
  const compass = 'tests/fixtures/px4-compass.csv'
  const mag = check(0, 'telemetry:inspect-compass', compass, '12040')
  assert.equal(mag.sha256, hash(compass))
  assert.equal(mag.matchingIds, 3)
  assert.equal(mag.headingVerified, false)
  assert.deepEqual(check(2, 'telemetry:inspect-compass', compass, '12093').concerns,
    [{ reason: 'other-m10-profile', count: 3, firstRow: 1 }])
  const position = 'tests/fixtures/px4-position.csv'
  for (const [limit, expected] of [['2500', 0], ['2499', 2]] as const) {
    const time = check(expected, 'telemetry:inspect-position', position, limit)
    assert.equal(time.sha256, hash(position))
    assert.equal(time.sampleToPublication.maxObservedUs, 2500)
    assert.equal(time.flaggedRows, expected === 0 ? 0 : 1)
    assert.equal(time.positionHealthy, false)
    assert.equal(time.physicalCommands, false)
  }
  const gps = 'tests/fixtures/px4-gps.csv'
  for (const [limit, expected] of [['105000', 0], ['104999', 2]] as const) {
    const time = check(expected, 'telemetry:inspect-position', position, '2500', '--gps', gps, '--gps-limit-us', limit)
    assert.equal(time.sha256, hash(position))
    assert.equal(time.gps.sha256, hash(gps))
    assert.deepEqual(time.gps.updates.largest, { positionRow: 2, gpsRow: 1, differenceUs: 105000 })
    assert.equal(time.gps.updates.overLimit, expected === 0 ? 0 : 1)
    assert.equal(time.gps.needsReview, expected === 2)
    assert.equal(time.gps.observationAgeVerified, false)
    assert.equal(time.sourceAgeUpperBoundMs, null)
    assert.equal(time.positionHealthy, false)
    assert.equal(time.physicalCommands, false)
  }
  const labels = 'examples/herd/labels.csv', predictions = 'examples/herd/predictions.csv'
  const herd = check(0, 'farming:herd-boxes', labels, predictions)
  assert.equal(herd.labelsSha256, hash(labels))
  assert.equal(herd.predictionsSha256, hash(predictions))
  assert.equal(herd.total.iou50.matched, 2)
  assert.equal(herd.total.suggestionsOnZeroLabelFrames, 1)
  assert.equal(herd.physicalCountVerified, false)
  const inventory = 'examples/herd/split.csv'
  const split = ['farming:herd-split', inventory]
  const review = check(0, ...split)
  assert.equal(review.protocolSha256, hash('examples/herd/split-protocol.txt'))
  assert.equal(review.inventorySha256, hash(inventory))
  split.push('--inventory-sha256', review.inventorySha256, '--predictions', predictions)
  const receipt = check(0, ...split)
  assert.equal(receipt.predictionsSha256, herd.predictionsSha256)
  const scored = check(0, ...split, '--predictions-sha256', receipt.predictionsSha256, '--labels', labels)
  assert.deepEqual(scored.comparison, herd)
  const costs = check(0, 'farming:costs', 'examples/farming-x500-costs.csv')
  assert.equal(costs.evidence, 'forecast')
  assert.equal(costs.status, 'complete')
  assert.equal(costs.results.find((row: { name: string }) => row.name === 'split-aluminum')?.seasonalCents, 82259)
}
