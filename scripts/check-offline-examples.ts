import assert from 'node:assert/strict'
import { runSpawnSync as spawnSync } from './lib/bounded-spawn'
import { createHash } from 'node:crypto'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { farmCommandResult } from './farm-command-result'

export const offlineExamples = [
  'examples/survey-strip.json', 'examples/survey-strip-east.json', 'examples/survey-strip-packs.json',
  'tests/fixtures/installed-mass.csv', 'tests/fixtures/px4-current.csv', 'tests/fixtures/px4-compass.csv',
  'tests/fixtures/px4-source-export.txt', 'tests/fixtures/px4-imu.csv', 'tests/fixtures/px4-position.csv', 'tests/fixtures/px4-gps.csv',
  'examples/herd/labels.csv', 'examples/herd/predictions.csv', 'examples/farming-x500-costs.csv', 'examples/farming-airframes.csv',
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
  const mass = 'tests/fixtures/installed-mass.csv'
  const weighed = check(2, 'payloads:inspect-mass', mass)
  assert.equal(weighed.sha256, hash(mass))
  assert.equal(weighed.source, 'synthetic')
  assert.deepEqual(weighed.concerns, ['increase-exceeds-module'])
  assert.deepEqual(weighed.residual, { minMg: 7500, maxMg: 11500 })
  assert.equal(weighed.physicalFlightEnabled, false)
  const current = 'tests/fixtures/px4-current.csv'
  const load = check(2, 'telemetry:inspect-current', current, '200000')
  assert.equal(load.sha256, hash(current))
  assert.deepEqual(load.peak, { row: 3, currentA: 65.48 })
  assert.equal(load.usableRows, 3)
  assert.equal(load.sampledLoad.coveredUs, 400000)
  assert.equal(load.sampledLoad.omittedUs, 200000)
  assert.equal(load.sampledLoad.completeSpan, false)
  assert.deepEqual(load.sampledLoad.peak, { row: 3, watts: 1047.68 })
  assert.equal(load.sampledLoad.estimate.meanWatts, 635.36)
  assert(Math.abs(load.sampledLoad.estimate.energyWh - 254.144 / 3600) < 1e-12)
  assert.equal(load.sampledLoad.reportedCharge, null)
  assert.equal(load.sampledLoad.wiringTemperatureVerified, false)
  assert.equal(load.sampledLoad.usableEnergyVerified, false)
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
  for (const [limit, expected] of [['107500', 0], ['107499', 2]] as const) {
    const time = check(expected, 'telemetry:inspect-position', position, '2500', '--gps', gps,
      '--gps-limit-us', '105000', '--gps-publication-limit-us', limit)
    assert.equal(time.gps.updates.overLimit, 0)
    assert.equal(time.gps.publications.compared, 3)
    assert.equal(time.gps.publications.overLimit, expected === 0 ? 0 : 1)
    assert.deepEqual(time.gps.publications.largest, {
      positionRow: 2, gpsRow: 1, differenceUs: 107500, sampleToGpsStampUs: 5000,
      gpsStampToUpdateUs: 100000, updateToPublicationUs: 2500,
    })
    assert.equal(time.gps.needsReview, expected === 2)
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
  const quotes = check(0, 'farming:costs', 'examples/farming-x500-costs.csv', '--airframes', 'examples/farming-airframes.csv')
  assert.equal(quotes.airframes.s500SavingsCents, -701)
  assert.equal(quotes.airframes.listingPricesChecked, false)
  assert.equal(costs.evidence, 'forecast')
  assert.equal(costs.status, 'complete')
  assert.equal(costs.results.find((row: { name: string }) => row.name === 'split-aluminum')?.seasonalCents, 82259)

  const root = mkdtempSync(join(tmpdir(), 'offline-survey-'))
  try {
    const trace = join(root, 'synthetic-pack.csv')
    const header = 'timestamp,id,source,priority,connected,cell_count,voltage_v,current_a,warning,faults,is_powering_off'
    const rows = Array.from({ length: 8131 }, (_, i) =>
      [1000000 + i * 100000, 1, 0, 0, 1, 4, 14, i >= 500 && i <= 7630 ? 19.5 : 0, 0, 0, 0].join(','))
    writeFileSync(trace, [header, ...rows].join('\n'))
    const energy = check(2, 'telemetry:inspect-current', trace, '100000', '--survey', 'whole-pack')
    assert.deepEqual(energy.concerns, [])
    assert(energy.sampledLoad.estimate.meanWatts < 259)
    assert.equal(energy.surveyEnergy.result, 'above-budget')
    assert.equal(energy.surveyEnergy.window.startOffsetUs, 50000000)
    assert.equal(energy.surveyEnergy.window.meanWatts, 273)
    assert.equal(energy.surveyEnergy.physicalFlightEnabled, false)
    writeFileSync(trace, [header, ...rows.map(row => row.replace(',19.5,', ',19,'))].join('\n'))
    const both = check(2, 'telemetry:inspect-current', trace, '100000', '--survey', 'whole-pack', '--sites', 'both')
    assert.deepEqual(both.surveyLayouts.map((row: { result: string }) => row.result), ['above-budget', 'below-budget'])
    const narrow = check(0, 'telemetry:inspect-current', trace, '100000', '--survey', 'whole-pack', '--sites', '12')
    assert.deepEqual(narrow.surveyEnergy, both.surveyLayouts[1])
    const reduced = check(2, 'telemetry:inspect-current', trace, '100000', '--survey', 'whole-pack', '--sites', '12', '--capacity-wh', '73.5')
    assert.equal(reduced.surveyEnergy.result, 'above-budget')
    assert.equal(reduced.surveyEnergy.capacityVerified, false)
    for (const east of [false, true]) {
      const dir = join(root, east ? 'east' : 'north')
      const read = (path: string) => readFileSync(join(dir, path))
      const digest = (path: string) => createHash('sha256').update(read(path)).digest('hex')
      const json = (path: string) => JSON.parse(read(path).toString())
      const config = east ? 'examples/survey-strip-east.json' : 'examples/survey-strip.json'
      const report = check(east ? 0 : 2, 'mapping:simulate', '--sorties', '--seconds', '120', '--config', config,
        '--packs', 'examples/survey-strip-packs.json', '--output', dir)
      assert.equal(report.dataset.manifestSha256, digest('manifest.json'))
      const manifest = json('manifest.json')
      assert.equal(manifest.physicalFlightEnabled, false)
      assert.equal(manifest.physicalAccuracyVerified, false)
      assert.equal(manifest.flightsCompleted, true)
      assert.deepEqual(manifest.visit, report.visit)
      assert.equal(report.visit.fieldAcceptanceVerified, false)
      assert.deepEqual(report.visit.blockers, east ? [] : ['planned-edge', 'simulated-edge'])
      if (east) {
        assert.equal(report.visit.selected.totalCents, 69217)
        assert.equal(report.visit.oneFullRemap.totalCents, 74489)
        assert.equal(report.visit.oneFullRemap.extraCents, 5272)
        assert.equal(report.visit.selected.visit.totalSeconds, 4886)
      }
      else {
        assert.equal(report.visit.selected, null)
        assert.equal(report.visit.oneFullRemap, null)
      }
      assert.equal(manifest.flights.length, 3)
      for (const flight of manifest.flights) assert.equal(flight.boardNeutral, true)
      assert.equal(manifest.captures, east ? 160 : 154)
      assert.deepEqual(manifest.map, report.map)
      assert.equal(manifest.map.multiple, 2560)
      assert.deepEqual(manifest.map.edge, { samples: 256, missing: east ? 0 : 67, single: east ? 0 : 2, multiple: east ? 256 : 187, maxSpacingM: 0.1875 })
      const maps = ['map.png', 'map.pgw', 'map.csv', 'map.svg', 'map-gaps.geojson', 'map-edges.geojson']
      assert.deepEqual(manifest.map.files, maps.map(path => ({ path, sha256: digest(path) })))
      assert.deepEqual(json('map-gaps.geojson').features, [])
      const edges = json('map-edges.geojson').features
      assert.equal(edges.length, 256)
      const singles = []
      let missed = 0
      for (const { properties: point } of edges) {
        if (point.status === 'missing') missed++
        else if (point.status === 'single') singles.push([point.flight, point.photo, point.pixelX, point.pixelY])
        else assert.equal(point.status, 'multiple')
      }
      assert.equal(missed, manifest.map.edge.missing)
      const photo = 'sortie-2-photo-0001.png'
      assert.deepEqual(singles, east ? [] : [[2, photo, 47, 70], [2, photo, 47, 70]])
      if (!east) {
        assert.equal(digest('flights/2.json'), manifest.flights[1].evidence.sha256)
        const first = json('flights/2.json').images[0]
        assert.equal(first.filename, photo)
        assert.equal(digest('images/' + photo), first.sha256)
      }
    }
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}
