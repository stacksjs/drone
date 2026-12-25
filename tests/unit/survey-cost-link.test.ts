import { expect, test } from 'bun:test'
import { runTestSpawnSync as spawnSync } from '../helpers/spawn-isolated'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { analyzeFarmCosts } from '../../resources/functions/drone/agriculture/cost-ledger'
import { linkSurveyCosts } from '../../resources/functions/drone/agriculture/survey-cost-link'

const read = (path: string) => JSON.parse(readFileSync(path, 'utf8'))
const config = read('examples/survey-74wh.json'), base = read('examples/visit/survey-packs.json')
// One visit of this 960 square metre plot needs 7,815 s, 131 whole minutes, and eight 5,500 cent packs.
const packs = { ...base, windowSeconds: 7815 }
function ledger({ area = 960, minutes = 131, travel = 1200, shared = 44000, hourly = 3000, other = 0 } = {}) {
  return ['farm-costs-v1,forecast,mapping,USD', 'option,aircraft,eachCents,sharedCents,seasons,fixedCents,hourlyCents',
    `drone,1,110000,${shared},4,0,${hourly}`, 'service,0,0,0,1,0,2400', 'work,quantity', `plot,${area}`,
    'attempt,option,work,outcome,crewMinutes,travelCents,serviceCents,otherCents',
    `lost,drone,plot,rejected,131,1200,0,${other}`, `flown,drone,plot,accepted,${minutes},${travel},0,${other}`, 'bought,service,plot,accepted,10,0,900000,0', ''].join('\n')
}
const link = (text: string, change: object = {}) => linkSurveyCosts(analyzeFarmCosts(text), { option: 'drone', config, packs, ...change })

test('a ledger that pays for the whole computed visit is checked and still lists simulator blockers', () => {
  const result = link(ledger())
  expect(result).toMatchObject({ status: 'checked', unsupported: [], physicalFlightEnabled: false,
    plan: { areaM2: 960, flights: 8, packs: 8, packInventoryCents: 44000, visit: { totalSeconds: 7815 } } })
  expect(result.simulatorBlockers).toContain('combined-image-budget')
})

test('each understated cost names itself and the trip it belongs to', () => {
  const reasons = (text: string, change = {}) => link(text, change).unsupported
  expect(reasons(ledger({ minutes: 130 }))).toEqual([{ reason: 'crew-time-below-plan', detail: 'flown', planned: 131, ledger: 130 }])
  expect(reasons(ledger({ travel: 1199 }))).toEqual([{ reason: 'travel-below-plan', detail: 'flown', planned: 1200, ledger: 1199 }])
  expect(reasons(ledger({ shared: 43999 }))).toEqual([{ reason: 'pack-inventory-not-covered', planned: 44000, ledger: 43999 }])
  expect(reasons(ledger({ hourly: 2999 }))).toEqual([{ reason: 'crew-rate-below-plan', planned: 3000, ledger: 2999 }])
  expect(reasons(ledger({ area: 100000 }))).toEqual([{ reason: 'area-differs-from-plan', detail: 'plot', planned: 960, ledger: 100000 }])
  // A longer window lets six packs recharge under supervision, which each trip must then pay for.
  const recharging = { packs: { ...base, windowSeconds: 14000, visits: 1 } }
  expect(reasons(ledger({ minutes: 10000 }).replace('rejected,131', 'rejected,10000'), recharging)).toEqual(
    ['lost', 'flown'].map(detail => ({ reason: 'supervision-not-covered', detail, planned: 5400, ledger: 0 })))
  expect(reasons(ledger({ minutes: 10000, other: 5400 }).replace('rejected,131', 'rejected,10000'), recharging)).toEqual([])
})

test('a visit outside its window and a survey with no schedule keep their reasons', () => {
  expect(link(ledger(), { packs: { ...packs, windowSeconds: 7814 } })).toMatchObject({ status: 'unsupported', plan: { packs: null }, unsupported: [{ reason: 'no-pack-schedule-fits-the-visit' }] })
  const weak = { ...config, power: { ...config.power, hoverW: 2000 } }
  const result = link(ledger(), { config: weak })
  expect(result).toMatchObject({ status: 'unsupported', plan: null, unsupported: [{ reason: 'survey-cannot-be-scheduled' }], inputs: { roundTripCents: 1200, setupSeconds: 600 } })
  expect(result.unsupported[0]!.detail).toBeTruthy()
})

test('only an aircraft option of a USD mapping ledger with full visit times can be linked', () => {
  expect(() => link(ledger(), { option: 'service' })).toThrow('aircraft')
  expect(() => link(ledger(), { option: 'other' })).toThrow('aircraft')
  expect(() => link(ledger().replace('USD', 'EUR'))).toThrow('USD')
  expect(() => link(ledger().replace(',mapping,', ',pest,'))).toThrow('mapping')
  const { visit: _visit, ...without } = packs
  expect(() => link(ledger(), { packs: { ...without, profile: 'survey-packs-v1' } })).toThrow('travel, setup')
})

test('the command withholds an aircraft price when its plan does not support the costs', () => {
  const root = mkdtempSync(join(tmpdir(), 'survey-costs-'))
  try {
    const path = join(root, 'ledger.csv'), pack = join(root, 'packs.json')
    writeFileSync(pack, JSON.stringify(packs))
    const run = (text: string, ...extra: string[]) => {
      writeFileSync(path, text)
      const result = spawnSync(process.execPath, ['--no-install', '--config=bin/bunfig.toml', 'bin/drone.ts', 'farming:costs', path, ...extra], { encoding: 'utf8' })
      return { status: result.status, stderr: result.stderr, report: result.stdout ? JSON.parse(result.stdout) : null }
    }
    const survey = ['--survey', 'examples/survey-74wh.json', '--survey-option', 'drone', '--survey-packs', pack]
    const forecast = run(ledger())
    expect(forecast).toMatchObject({ status: 0, report: { survey: { status: 'not-linked' } } })
    expect(forecast.report.purchaseLimits).toHaveLength(1)
    const checked = run(ledger(), ...survey)
    expect(checked).toMatchObject({ status: 0, report: { survey: { status: 'checked' } } })
    expect(checked.report.purchaseLimits).toEqual(forecast.report.purchaseLimits)
    const short = run(ledger({ minutes: 60 }), ...survey)
    expect(short).toMatchObject({ status: 2, report: { status: 'complete', purchaseLimits: [], survey: { status: 'unsupported' } } })
    const incomplete = run(ledger(), '--survey-option', 'drone')
    expect(incomplete).toMatchObject({ status: 1, report: null })
    expect(incomplete.stderr).not.toContain(root)
  }
  finally { rmSync(root, { recursive: true, force: true }) }
}, 30_000)
