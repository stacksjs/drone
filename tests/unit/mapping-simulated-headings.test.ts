import { test, expect } from 'bun:test'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { createSurveyCampaign } from '../../resources/functions/drone/mapping/planner'
import { budgetSurveyPacks, fullRemapCost } from '../../resources/functions/drone/mapping/packs'
import { compareSimulatedHeadings } from '../../resources/functions/drone/mapping/simulated-headings'
import { collectSurveyCampaign } from '../../resources/functions/drone/mapping/campaign-collection'

const config = await Bun.file('examples/survey-two-packs.json').json()
const packs = { ...await Bun.file('examples/survey-strip-packs.json').json(), packWh: 6.7, windowSeconds: 4480 }
const digest = (text: string) => createHash('sha256').update(text).digest('hex')

test('the sweep keeps tied headings in request order and saves independent replay inputs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'survey-direction-'))
  try {
    const output = join(root, 'choice')
    const request = { ...config, headingDeg: 15 }
    const report = await compareSimulatedHeadings(request, packs, 120, undefined, output)
    expect(request.headingDeg).toBe(15)
    expect(report).toMatchObject({ requested: 15, physicalFlightEnabled: false, fieldAcceptanceVerified: false,
      plannedCandidate: 90, best: { headingDeg: 90, selected: { totalCents: 60334, packs: 2 } } })
    expect(report.best?.oneFullRemap).toEqual({
      attempts: 11, inventoryCents: 11000, crewCents: 41067, travelCents: 13200, supervisionCents: 0,
      totalCents: 65267, extraCents: 4933,
    })
    expect(report.skipped).toHaveLength(20)
    expect(report.results.map(row => row.headingDeg)).toEqual([90, 180, -90, 0])
    const read = (file: string) => readFile(join(output, file), 'utf8')
    expect(JSON.parse(await read('manifest.json'))).toEqual(report)
    const selected = await read('selected.json'), inventory = await read('survey-packs.json')
    expect(digest(await read('requested.json'))).toBe(report.requestedSha256)
    if (!report.best || !report.selectedSha256) throw new Error('Expected a replayable selection')
    expect(digest(selected)).toBe(report.selectedSha256)
    expect(digest(inventory)).toBe(report.packsSha256)
    expect(JSON.parse(selected)).toEqual({ ...request, headingDeg: 90 })
    const replay = await collectSurveyCampaign(JSON.parse(selected), report.seconds, undefined, undefined, JSON.parse(inventory))
    expect(replay.visit?.selected).toEqual(report.best?.selected)
    expect(replay.captures).toEqual(report.best.captures)
    expect(replay.map.edge).toEqual(report.best.edge)
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 60000)

test('a planning candidate never becomes a selection after an interrupted simulation', async () => {
  const report = await compareSimulatedHeadings(config, packs, 8)
  expect(report.plannedCandidate).toBe(0)
  expect(report.eligible).toBe(0)
  expect(report.best).toBeNull()
  expect(report.selectedSha256).toBeNull()
  expect(report.results).toHaveLength(4)
  for (const row of report.results) {
    expect(row.selected).toBeNull()
    expect(row.oneFullRemap).toBeNull()
    expect(row.blockers).toContain('incomplete-campaign')
    expect(row.stopped).not.toBeNull()
  }
}, 30000)

test('an impossible window still validates the clock, inventory and exposure', async () => {
  const impossible = { ...packs, windowSeconds: 1 }
  const report = await compareSimulatedHeadings(config, impossible, 120)
  expect(report.skipped).toHaveLength(24)
  expect(report.skipped.every(item => item.noSchedule)).toBe(true)
  expect(report.best).toBeNull()
  await expect(compareSimulatedHeadings(config, impossible, 121)).rejects.toThrow()
  await expect(compareSimulatedHeadings(config, impossible, 120, 40000)).rejects.toThrow()
  await expect(compareSimulatedHeadings(config, { ...impossible, packWh: 74 }, 120)).rejects.toThrow()
})

test('Buddy keeps an empty comparison for review without publishing settings for a winner', async () => {
  const root = await mkdtemp(join(tmpdir(), 'survey-no-direction-'))
  try {
    const output = join(root, 'empty')
    const args = ['mapping:simulate', '--compare-headings', '--sorties', '--config', 'examples/survey-two-packs.json']
    const call = (...options: string[]) => spawnSync('./buddy', [...args, ...options], { encoding: 'utf8', timeout: 30000 })
    expect(call().status).toBe(1)
    const file = join(root, 'packs.json')
    await Bun.write(file, JSON.stringify({ ...packs, chargedPackLimit: 0 }))
    const result = call('--packs', file, '--output', output)
    expect(result.status).toBe(2)
    const manifest = await Bun.file(join(output, 'manifest.json')).json()
    expect(manifest).toEqual(JSON.parse(result.stdout))
    expect(manifest.best).toBeNull()
    expect(await Bun.file(join(output, 'selected.json')).exists()).toBe(false)
    expect(call('--packs', file, '--output', output).status).toBe(1)
  }
  finally { await rm(root, { recursive: true, force: true }) }
}, 100000)

test('a second trip bills supervised charging again without buying the same pack twice', () => {
  const plan = createSurveyCampaign(config)
  const limited = { ...packs, windowSeconds: 9000, chargedPackLimit: 1 }
  const schedule = budgetSurveyPacks(plan, limited)
  expect(schedule.selected?.totalCents).toBe(122334)
  expect(fullRemapCost(schedule)).toEqual({
    attempts: 11, inventoryCents: 5500, crewCents: 82317, travelCents: 13200,
    supervisionCents: 33000, totalCents: 134017, extraCents: 11683,
  })
  expect(fullRemapCost(budgetSurveyPacks(plan, { ...limited, visits: 1000 }))).toBeNull()
  expect(fullRemapCost(budgetSurveyPacks(plan, { ...limited, windowSeconds: 8979 }))).toBeNull()
})
