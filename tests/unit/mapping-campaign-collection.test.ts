import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { command } from '@stacksjs/testing'
import { geodeticToNed } from '../../resources/functions/drone/estimation/frames'
import { planFieldFiles } from '../../resources/functions/drone/mapping/field-client'
import { simulatedVisit } from '../../resources/functions/drone/mapping/simulated-visit'
import { collectSurveyCampaign } from '../../resources/functions/drone/mapping/campaign-collection'
import { exampleSurveyConfig } from '../../resources/functions/drone/mapping/fixtures'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { compileSurveyMission, simulateSurvey } from '../../resources/functions/drone/mapping/runtime'
import { footprintCoverage, surveyGrid, surveyQuality } from '../../resources/functions/drone/mapping/quality'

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
    expect(manifest.map.files.map((f: { path: string }) => f.path)).toEqual(['map.png', 'map.pgw', 'map.csv', 'map.svg', 'map-gaps.geojson', 'map-edges.geojson'])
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

test('centres on diagonal outer edges stay in the survey in both winding orders', () => {
  const c = smallPack()
  for (const opposite of [false, true]) {
    const boundary = c.boundary.filter((_, i) => i !== (opposite ? 1 : 2))
    for (const ring of [boundary, [...boundary].reverse()]) {
      const config = { ...c, boundary: ring }
      const plan = createSurveyCampaign(config)
      const { centres } = surveyGrid(plan.config)
      // Columns increase east, rows south. The two diagonals each contain 64 centres.
      const expected = centres.map(({ row, column }) => opposite ? row + column >= 63 : row >= column)
      expect(centres.map(cell => cell.included)).toEqual(expected)
      expect(plan.coverage.areaSamples).toBe(2080)
      expect(footprintCoverage(plan.config, []).areaSamples).toBe(2080)
    }
  }
})

test('an exclusion rim crossing sample centres stays masked through the plan, quality report and photo export', async () => {
  const root = await mkdtemp(join(tmpdir(), 'survey-rim-'))
  try {
    const c = smallPack()
    c.holes = [[[-.1125, -.1125], [.1125, -.1125], [.1125, .1125], [-.1125, .1125]]]
    const plan = createSurveyCampaign(c)
    const dir = join(root, 'rim')
    const report = await collectSurveyCampaign(c, 100, undefined, dir)
    expect(report.flightsCompleted).toBe(true)
    expect(plan.coverage.areaSamples).toBe(3996)
    expect(report.coverage.areaSamples).toBe(3996)
    expect(report.map).toMatchObject({ mapped: 3996, excluded: 100, missing: 0 })
    for (const flight of report.flights) {
      const quality = await Bun.file(join(dir, 'flights', flight.number + '-quality.json')).json()
      expect(quality.observed.coverage.areaSamples).toBe(3996)
    }
    const rows = (await readFile(join(dir, 'map.csv'), 'utf8')).trim().split('\n').slice(1)
    const png = await decode(await readFile(join(dir, 'map.png')))
    const masked: number[] = [], transparent: number[] = [], expected: number[] = []
    for (const [index, line] of rows.entries()) {
      const row = Math.floor(index / 64), col = index % 64
      // 8 by 8 interior plus the 36 centres exactly on the rim.
      if (row >= 27 && row <= 36 && col >= 27 && col <= 36) expected.push(index)
      if (line.endsWith(',0,excluded,,,,')) masked.push(index)
      if (png.data[index * 4 + 3] === 0) transparent.push(index)
    }
    expect(masked).toEqual(expected)
    expect(transparent).toEqual(expected)
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 30000)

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
    const edges = JSON.parse(await readFile(join(dir, 'map-edges.geojson'), 'utf8'))
    expect(edges.features).toHaveLength(256)
    for (const [i, feature] of edges.features.entries()) {
      const ring = i < 128 ? 0 : 1
      const vertices = ring ? c.holes[0]! : c.boundary
      const segment = Math.floor(i / 32) % 4, step = i % 32
      const [n, e] = vertices[segment]!, [endN, endE] = vertices[(segment + 1) % 4]!
      const { properties, geometry } = feature
      expect(properties).toMatchObject({ ring, segment, step, flightsCompleted: false,
        northM: n + (endN - n) * step / 32, eastM: e + (endE - e) * step / 32 })
      const [longitudeDeg, latitudeDeg] = geometry.coordinates
      const [north, east] = geodeticToNed({ ...c.origin, longitudeDeg, latitudeDeg }, c.origin)
      expect(Math.hypot(north - properties.northM, east - properties.eastM)).toBeLessThan(.0001)
      expect(properties.flight).toBe(properties.views ? 1 : null)
    }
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

test('split for simulation keeps the requested sweep and recomputes each flight at replay', async () => {
  const files = await Promise.all(['field-simulation.json', 'field-simulation.geojson'].map(async name =>
    new File([await readFile(join('examples', name))], name)))
  const source = await planFieldFiles(files)
  expect(source.original).toMatchObject({ canSplit: true, simulatorSplit: false, flights: 1, photos: 138 })
  const split = source.split(0)
  expect(split.original).toMatchObject({ canSplit: false, simulatorSplit: true, headingDeg: 0, flights: 2, photos: 138, simulatorBlockers: [] })
  expect(JSON.parse(split.original!.settings)).toEqual({ ...JSON.parse(source.original!.settings), simulatorSplit: true })
  const reopened = await planFieldFiles([new File([split.original!.settings], 'saved.json'), files[1]!])
  expect(reopened.original).toEqual(split.original)
  const comparison = await reopened.compare()
  expect(comparison.best).toEqual(comparison.simulatorCandidate)
  expect(comparison.best).toMatchObject({ headingDeg: 0, flights: 2, simulatorBlockers: [] })
  const inventory = await Bun.file('examples/limited-visit/survey-packs.json').json()
  const priced = await planFieldFiles([...files, new File([JSON.stringify({ ...inventory, packWh: 15 })], 'survey-packs.json')])
  expect(priced.original).toMatchObject({ flights: 1, eligible: true, totalCents: 53817 })
  const constrained = priced.split(0)
  expect(constrained.original).toMatchObject({ flights: 2, eligible: false, totalCents: null, minimumPacksInWindow: 2,
    chargedPackLimit: 1, simulatorBlockers: [] })
  expect(constrained.original!.cost).not.toContain('$')
  expect((await constrained.compare()).simulatorCandidate).toBeNull()

  const base = exampleSurveyConfig()
  base.boundary = [[-3, -1], [3, -1], [3, 1], [-3, 1]]
  base.power.availableWh = 15
  const config = { ...base, simulatorSplit: true as const }
  const original = createSurveyCampaign(base), proposed = createSurveyCampaign(config)
  expect(proposed.lanes).toEqual(original.lanes)
  expect(proposed.requiredWh).toBeGreaterThan(original.requiredWh)
  expect(proposed.flights.map(f => [f.firstLane, f.lastLane])).toEqual([['lane-1', 'lane-3'], ['lane-4', 'lane-6']])
  for (const flight of proposed.flights) {
    expect(flight.ownedSimulator.blockers).toEqual([])
    expect(flight.marginAboveReserveWh).toBeGreaterThan(0)
  }
  const run = simulateSurvey({ config, seconds: 120, sortie: 1 })
  expect(run.status).toBe('completed')
  expect(surveyQuality(run).status).toBe('partial-collection')
  delete run.plan.config.simulatorSplit
  expect(() => compileSurveyMission(run.plan)).toThrow()
  expect(() => surveyQuality(run)).toThrow()
}, 30000)

test('simulator splits cannot bypass mission, configuration or reserve checks', () => {
  const config = { ...exampleSurveyConfig(), simulatorSplit: true }
  expect(() => simulateSurvey({ config })).toThrow('simulatorSplit')
  expect(() => createSurveyCampaign(config, {})).toThrow('simulatorSplit')
  for (const value of [false, 'true', 1, null, undefined])
    expect(() => createSurveyCampaign({ ...config, simulatorSplit: value })).toThrow('simulatorSplit')
  expect(() => createSurveyCampaign({ ...config, power: { ...config.power, availableWh: 1 } })).toThrow('single-flight budget')
  expect(() => createSurveyCampaign({ ...config, origin: { ...config.origin, latitudeDeg: 1 } })).toThrow('physics-origin')
  expect(() => createSurveyCampaign({ ...config, boundary: [[-4, -1], [4, -1], [4, 1], [-4, 1]] })).toThrow('task-timeout')
})

test('an unseen strip between grid columns stays visible in edge evidence until a different sweep covers it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'map-strip-'))
  try {
    const config = await Bun.file('examples/survey-strip.json').json()
    const plan = createSurveyCampaign(config)
    expect(plan.coverage.edge.missingM).toHaveLength(69)
    const dir = join(root, 'north')
    const packs = await Bun.file('examples/survey-strip-packs.json').json()
    const report = await collectSurveyCampaign(config, 120, undefined, dir, packs)
    expect(report.visit).toMatchObject({ selected: null, blockers: ['planned-edge', 'simulated-edge'] })
    expect((await Bun.file(join(dir, 'manifest.json')).json()).visit).toEqual(report.visit)
    expect(report).toMatchObject({ flightsCompleted: true, captures: 154, physicalFlightEnabled: false,
      map: { missing: 0, single: 0, multiple: 2560, edge: { missing: 67, single: 2, multiple: 187, samples: 256 } } })
    expect(report.flights.map(row => row.mapAfterFlight.edge.missing)).toEqual([127, 116, 67])
    expect((await Bun.file(join(dir, 'map-gaps.geojson')).json()).features).toHaveLength(0)
    const edges = (await Bun.file(join(dir, 'map-edges.geojson')).json()).features
    expect(edges).toHaveLength(256)
    const singles = []
    for (const { properties: p } of edges) {
      if (!p.views) expect(p).toMatchObject({ status: 'missing', photo: null, pixelX: null, pixelY: null, flight: null })
      if (p.views === 1) singles.push([p.segment, p.flight, p.photo, p.pixelX, p.pixelY])
      if (p.segment === 3) expect(p.views).toBe(0)
    }
    // Neighbouring edge points can share the same exposure and pixel.
    expect(singles).toEqual([[2, 2, 'sortie-2-photo-0001.png', 47, 70], [4, 2, 'sortie-2-photo-0001.png', 47, 70]])
    const rotated = await collectSurveyCampaign({ ...config, headingDeg: 90 }, 120, undefined, undefined, packs)
    expect(rotated.visit).toMatchObject({ blockers: [], fieldAcceptanceVerified: false,
      selected: { packs: 3, visit: { totalSeconds: 4886, travelCents: 12000 }, inventoryCents: 16500, crewCents: 40717, totalCents: 69217 } })
    expect(rotated).toMatchObject({ flightsCompleted: true, captures: 160,
      map: { multiple: 2560, edge: { missing: 0, single: 0, multiple: 256 } } })
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 90000)

test('rehearsal and export both reject excess aggregate flight metadata before publishing', async () => {
  const root = await mkdtemp(join(tmpdir(), 'map-budget-'))
  try {
    const config = { ...await Bun.file('examples/survey-strip.json').json(), headingDeg: 45 }
    const dir = join(root, 'rejected')
    for (const output of [undefined, dir])
      await expect(collectSurveyCampaign(config, 120, undefined, output)).rejects.toThrow('combined metadata budget at flight 3')
    expect(await Bun.file(join(dir, 'manifest.json')).exists()).toBe(false)
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 90000)

test('simulated visit prices the full clock and charged inventory or withholds the comparison', async () => {
  const config = smallPack()
  const packs = { ...await Bun.file('examples/survey-strip-packs.json').json(), packWh: 6.7, windowSeconds: 4480, chargedPackLimit: 2 }
  const collect = (input: unknown, seconds = 120) => collectSurveyCampaign(config, seconds, undefined, undefined, input)
  const visit = (await collect(packs)).visit!
  expect(visit).toMatchObject({ blockers: [], fastestSeconds: 4480, minimumPacksInWindow: 2,
    selected: { packs: 2, visit: { totalSeconds: 4480 } } })
  expect(visit.timing.map(t => Math.ceil(t.seconds))).toEqual([54, 46])
  expect((await collect({ ...packs, windowSeconds: 4479 })).visit).toMatchObject({
    selected: null, minimumPacksInWindow: null, fastestSeconds: 4480, blockers: ['visit-window'],
  })
  expect((await collect({ ...packs, chargedPackLimit: 1 })).visit).toMatchObject({
    selected: null, minimumPacksInWindow: 2, blockers: ['charged-inventory'],
  })
  const short = await collect(packs, 8)
  expect(short.visit?.blockers).toContain('incomplete-campaign')
  expect(short.visit).toMatchObject({ selected: null, minimumPacksInWindow: null, fastestSeconds: null })
  await expect(collect({ ...packs, packWh: 74 })).rejects.toThrow()
  const { chargedPackLimit, ...withoutInventory } = packs
  expect(chargedPackLimit).toBe(2)
  await expect(collect({ ...withoutInventory, profile: 'survey-packs-v2' })).rejects.toThrow('charged inventory')
  expect(await collect(undefined)).not.toHaveProperty('visit')
}, 30000)

test('simulator evidence can veto a clean plan independently of modeled costs', async () => {
  const config = smallPack(), plan = createSurveyCampaign(config)
  const inventory = { ...await Bun.file('examples/survey-strip-packs.json').json(), packWh: 6.7 }
  const { map, coverage } = await collectSurveyCampaign(config, 120)
  const flights = plan.flights.map((_, i) => {
    const run = simulateSurvey({ config, seconds: 120, sortie: i + 1 })
    return { endMs: run.trace.rows.at(-1)!.observation.nowMs, observed: surveyQuality(run).observed }
  })
  const check = (clock: number) => simulatedVisit(plan, inventory, true,
    flights.with(0, { ...flights[0]!, endMs: clock }), map, coverage)
  expect(check(54001).selected?.visit?.totalSeconds).toBe(4481)
  expect(check(71000)).toMatchObject({ blockers: ['energy-reserve'], selected: null })
  const gap = { ...map, edge: { ...map.edge, multiple: map.edge.multiple - 1, single: 1 } }
  expect(simulatedVisit(plan, inventory, true, flights, gap, coverage)).toMatchObject({
    blockers: ['simulated-edge'], selected: null,
  })
  flights[0]!.observed.missingFromEstimate = 1
  flights[0]!.observed.lanes[0]!.plannedSpacingExceeded = true
  flights[0]!.observed.maximumTranslationMotionAtPlannedGsdPx = 1.001
  expect(simulatedVisit(plan, inventory, true, flights, map, coverage)).toMatchObject({
    blockers: ['capture-shortfall', 'lane-spacing', 'image-motion'], selected: null,
  })
})
