import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { command } from '@stacksjs/testing'
import { geodeticToNed } from '../../resources/functions/drone/estimation/frames'
import { planFieldFiles } from '../../resources/functions/drone/mapping/field-client'
import { collectSurveyCampaign } from '../../resources/functions/drone/mapping/campaign-collection'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { compileSurveyMission, simulateSurvey } from '../../resources/functions/drone/mapping/runtime'
import { surveyQuality } from '../../resources/functions/drone/mapping/quality'

function smallPack() {
  const c = exampleSurveyConfig()
  c.power.availableWh = 6.7
  return c
}

test('a slope changes the first lane height but the campaign climbs to AGL over home on both packs', () => {
  const config = smallPack()
  config.terrain.gradient = [.04, -.03]
  const campaign = createSurveyCampaign(config)
  expect(campaign.flights).toHaveLength(2)
  for (const [i, flight] of campaign.flights.entries()) {
    const run = simulateSurvey({ config, sortie: i + 1 })
    expect(run.status).toBe('completed')
    expect(run.mission.rallyM).toEqual([0, 0, -1.5])
    expect(run.plan.lanes[0]!.fromM[2]).not.toBe(-1.5)
    const points = [[0, 0, 0], ...run.mission.tasks.map(task => {
      if ('positionM' in task) return task.positionM
      if (task.kind === 'return') return run.mission.rallyM
      throw new Error('Unexpected task')
    })]
    let distance = 0
    for (let j = 1; j < points.length; j++)
      distance += Math.hypot(...points[j]!.map((v, k) => v - points[j - 1]![k]!))
    expect(distance).toBeCloseTo(flight.distanceM, 10)
    expect(surveyQuality(run).status).toBe('partial-collection')
    run.plan.sortie!.number = 2 - i
    expect(() => compileSurveyMission(run.plan)).toThrow()
    expect(() => surveyQuality(run)).toThrow()
  }
})

test('refuse an unknown sortie, a mismatched home or a substituted mission, and stop after a short clock', async () => {
  const config = smallPack()
  for (const sortie of [0, 1.5, 3, NaN]) expect(() => simulateSurvey({ config, sortie })).toThrow()
  const failed = simulateSurvey({ config, sortie: 2, scenario: 'camera-loss' })
  expect(failed.status).toBe('aborted')
  expect(failed.boardNeutral).toBe(true)
  expect(failed.reason).toBe('camera-ack-deadline')
  expect(failed.captures.map(c => c.laneId)).toEqual(['lane-4', 'lane-4', 'lane-4'])
  expect(surveyQuality(failed).status).toBe('partial-collection')
  const short = await collectSurveyCampaign(config, 8)
  expect(short.flightsCompleted).toBe(false)
  expect(short.flights).toHaveLength(1)
  const other = simulateSurvey({ config, sortie: 1 })
  failed.mission = other.mission
  failed.trace = other.trace
  expect(() => surveyQuality(failed)).toThrow('plan differs')
  config.terrain.downAtOriginM = .1
  expect(() => simulateSurvey({ config, sortie: 1 })).toThrow('terrain-origin')
  await expect(collectSurveyCampaign(config, 100)).rejects.toThrow('terrain-origin')
})

test('Buddy exports each confirmed image once, with separate flight evidence and common geolocation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'survey-packs-'))
  try {
    const config = join(root, 'field.json'), dir = join(root, 'result')
    await writeFile(config, JSON.stringify(smallPack()))
    const invoke = (...args: string[]) => command(['mapping:simulate', '--config', config, ...args]).withTimeout(60000)
    const result = await invoke('--sorties', '--output', dir)
    expect(result.exitCode).toBe(0)
    const report = JSON.parse(result.stdout)
    expect(report).toMatchObject({ flightsCompleted: true, physicalFlightEnabled: false, captures: 32,
      coverage: { coveredSamples: 4096, overlappingSamples: 4096 } })
    const digest = async (path: string) => createHash('sha256').update(await readFile(join(dir, path))).digest('hex')
    expect(await digest('manifest.json')).toBe(report.dataset.manifestSha256)
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'))
    expect(await digest('geo.txt')).toBe(manifest.geoSha256)
    expect(manifest.map).toMatchObject({ mapped: 4096, multiple: 4096, missing: 0, excluded: 0 })
    expect(manifest.map).toEqual(report.map)
    expect(manifest.map.files.map((f: { path: string }) => f.path)).toEqual(['map.png', 'map.pgw', 'map.csv', 'map.svg', 'map-gaps.geojson'])
    expect(JSON.parse(await readFile(join(dir, 'map-gaps.geojson'), 'utf8'))).toEqual({ type: 'FeatureCollection', features: [] })
    for (const file of manifest.map.files) expect(await digest(file.path)).toBe(file.sha256)
    const names = new Set<string>()
    for (const flight of manifest.flights) {
      expect(await digest(flight.evidence.path)).toBe(flight.evidence.sha256)
      expect(await digest('flights/' + flight.number + '-quality.json')).toBe(flight.evidence.qualitySha256)
      const record = JSON.parse(await readFile(join(dir, flight.evidence.path), 'utf8'))
      expect(record.plan.sortie.number).toBe(flight.number)
      expect(record.boardNeutral).toBe(true)
      for (const image of record.images) {
        expect(image.sessionId).toBe('mapping-sortie-' + flight.number)
        expect(await digest('images/' + image.filename)).toBe(image.sha256)
        names.add(image.filename)
      }
    }
    expect(names.size).toBe(32)
    const pixels = new Map<string, Awaited<ReturnType<typeof decode>>>()
    for (const name of names) pixels.set(name, await decode(await readFile(join(dir, 'images', name))))
    const map = await decode(await readFile(join(dir, 'map.png')))
    const sources = (await readFile(join(dir, 'map.csv'), 'utf8')).trim().split('\n').slice(1)
    expect(sources.length).toBe(4096)
    const expected = new Uint8ClampedArray(map.data.length)
    const selected = new Set<string>()
    for (const [index, line] of sources.entries()) {
      const fields = line.split(',')
      const [flight, name, x, y] = fields.slice(6)
      const photo = pixels.get(name!)!
      if (Number(fields[0]) * 64 + Number(fields[1]) !== index || !name!.startsWith('sortie-' + flight + '-'))
        throw new Error('Wrong source address')
      selected.add(flight!)
      const start = (Number(y) * photo.width + Number(x)) * 4
      expected.set(photo.data.subarray(start, start + 4), index * 4)
    }
    expect([...selected].sort()).toEqual(['1', '2'])
    expect(map.data).toEqual(expected)
    const centre = (32 * 64 + 32) * 4
    expect([...map.data.slice(centre, centre + 4)]).toEqual([240, 40, 30, 255])
    const landmark = (12 * 64 + 12) * 4
    expect([...map.data.slice(landmark, landmark + 4)]).toEqual([30, 80, 240, 255])
    const geo = (await readFile(join(dir, 'geo.txt'), 'utf8')).trim().split('\n')
    expect(geo.shift()).toBe('EPSG:4326')
    expect(geo.map(line => line.split(' ')[0])).toEqual([...names])
    const one = await invoke('--sortie', '2')
    expect(one.exitCode).toBe(0)
    expect(JSON.parse(one.stdout)).toMatchObject({ captures: 13, sortie: { firstLane: 'lane-4', lastLane: 'lane-5' } })
    expect((await invoke('--sorties', '--sortie', '1')).exitCode).toBe(1)
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 190000)

test('interrupted mapping leaves gaps and exclusions transparent and preserves the north-up grid', async () => {
  const root = await mkdtemp(join(tmpdir(), 'map-gaps-'))
  try {
    const c = smallPack()
    c.holes = [[[-.1, -.1], [.1, -.1], [.1, .1], [-.1, .1]]]
    const dir = join(root, 'attempt')
    const result = await collectSurveyCampaign(c, 12, undefined, dir)
    expect(result.flightsCompleted).toBe(false)
    expect(result.flights).toHaveLength(1)
    expect(result.map).toMatchObject({ mapped: 2826, missing: 1206, excluded: 64, single: 731 })
    expect(result.flights[0]).toMatchObject({ status: 'incomplete', reason: 'simulation-time-limit', boardNeutral: true })
    const grid = (await readFile(join(dir, 'map.pgw'), 'utf8')).trim().split('\n').map(Number)
    expect(grid.slice(0, 4)).toEqual([.025, 0, 0, -.025])
    expect(grid[4]).toBeCloseTo(-.7875, 10)
    expect(grid[5]).toBeCloseTo(.7875, 10)
    const map = await decode(await readFile(join(dir, 'map.png')))
    const rows = (await readFile(join(dir, 'map.csv'), 'utf8')).trim().split('\n').slice(1)
    const transparent = rows.filter((_, i) => map.data[i * 4 + 3] === 0)
    expect(transparent.length).toBe(1270)
    expect(transparent.filter(row => row.endsWith(',0,excluded,,,,'))).toHaveLength(64)
    expect(transparent.filter(row => row.endsWith(',0,missing,,,,'))).toHaveLength(1206)
    const gaps = JSON.parse(await readFile(join(dir, 'map-gaps.geojson'), 'utf8'))
    expect(gaps.type).toBe('FeatureCollection')
    const weak = rows.filter(row => /,(missing|single),/.test(row))
    expect(gaps.features).toHaveLength(1937)
    expect(gaps.features).toHaveLength(weak.length)
    for (const [index, line] of weak.entries()) {
      const [row, column, north, east, views, status, flight, photo] = line.split(',')
      const { geometry, properties } = gaps.features[index]
      const [longitudeDeg, latitudeDeg] = geometry.coordinates
      const [n, e] = geodeticToNed({ ...c.origin, longitudeDeg, latitudeDeg }, c.origin)
      if (geometry.type !== 'Point' || Math.hypot(n - Number(north), e - Number(east)) > .0001
        || properties.row !== Number(row) || properties.column !== Number(column)
        || properties.views !== Number(views) || properties.status !== status
        || properties.photo !== (photo || null) || properties.flight !== (flight ? Number(flight) : null)
        || properties.flightsCompleted !== false || properties.evidence !== 'simulated-projections')
        throw new Error('Wrong simulated gap at ' + row + ',' + column)
    }
    const svg = await readFile(join(dir, 'map.svg'), 'utf8')
    expect(svg).toContain('INCOMPLETE FLIGHTS')
    expect(svg.match(/<a href=/g)).toHaveLength(2826)
    expect(svg).not.toContain('sortie-2-')
  }
  finally { await rm(root, { recursive: true, force: true }) }
})

test('saved field preview runs the best simulator candidate without changing the original ranking', async () => {
  const root = await mkdtemp(join(tmpdir(), 'simulation-preview-'))
  try {
    const files = await Promise.all(['field-simulation.json', 'field-simulation.geojson'].map(async name =>
      new File([await Bun.file('examples/' + name).text()], name)))
    const source = await planFieldFiles(files)
    const { best, simulatorCandidate } = await source.compare()
    expect(best).toMatchObject({ headingDeg: 0, flights: 1, simulatorBlockers: ['mission-duration', 'mission-validation'] })
    expect(simulatorCandidate).toMatchObject({ headingDeg: 165, flights: 2, simulatorBlockers: [], eligible: true })
    const config = join(root, 'survey-settings.json')
    await writeFile(config, source.preview(simulatorCandidate!.headingDeg).settings)
    expect(source.original?.headingDeg).toBe(0)
    const args = ['mapping:simulate', '--field', 'examples/field-simulation.geojson', '--config', config]
    const result = await command([...args, '--sorties', '--seconds', '120']).withTimeout(60000)
    expect(result.exitCode).toBe(0)
    expect(JSON.parse(result.stdout)).toMatchObject({
      flightsCompleted: true, plannedFlights: 2, physicalFlightEnabled: false, physicalAccuracyVerified: false,
      map: { multiple: 4096, missing: 0 },
      flights: [
        { mapAfterFlight: { multiple: 3908, missing: 146, single: 42 } },
        { mapAfterFlight: { multiple: 4096, missing: 0, single: 0 } },
      ],
    })
    expect((await command(args).withTimeout(60000)).exitCode).toBe(1)
    expect((await command([...args.slice(0, 3), '--sorties', '--config', 'examples/survey-two-packs.json']).withTimeout(60000)).exitCode).toBe(1)
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 120000)
