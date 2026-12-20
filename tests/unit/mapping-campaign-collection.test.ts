import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { command } from '@stacksjs/testing'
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
