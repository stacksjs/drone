import { expect, test } from 'bun:test'
import { advanceDemo, chapters, duration, startDemo } from '../../resources/functions/drone/agriculture/demo'
import seed from '../../resources/functions/drone/agriculture/demo-seed.json'
import { seedFarmDemo } from '../../scripts/seed-farm-demo'

test('presentation matches all eight synthetic workflows with no discharge', async () => {
  expect(seed).toEqual(await seedFarmDemo())
  expect(seed.water.emitted).toBe(0)
  expect(seed.roots.sites.map(site => site.decision)).toEqual(['review-irrigation', 'below-trigger', 'recheck', 'unavailable'])
  expect(seed.harvest.map(plot => plot.decision)).toEqual(['ready', 'hold', 'unknown', 'unknown'])
  expect(chapters.map(scene => scene.tiles.length)).toEqual([5, 4, 4, 96, 640, 8, 112, 3])
  for (const scene of chapters)
    expect(scene.tiles.every(t => t.fill && t.x >= 0 && t.y >= 0 && t.x + t.w <= 600 && t.y + t.h <= 360)).toBe(true)
}, 30000)

test('pause, scene repetition and tour completion preserve the chosen mode', () => {
  const idle = startDemo()
  expect(advanceDemo(idle, 1, false)).toBe(idle)
  const scene = { ...startDemo(3, false, true), tick: duration - 1 }
  expect(advanceDemo(scene, 4, false)).toEqual({ ...scene, tick: duration, playing: false })
  expect(advanceDemo(scene, 4, true)).toEqual(startDemo(3, false, true))
  let p = startDemo(0, true, true)
  for (let i = 0; i < duration * chapters.length / 2 - 1; i++) p = advanceDemo(p, 2, false)
  expect(advanceDemo(p, 2, true)).toEqual(startDemo(0, true, true))
  expect(advanceDemo(p, 2, false)).toEqual({ ...startDemo(7), tick: duration })
})

test('season changes repeat failed work but charge equipment and seasonal overhead once', () => {
  expect(seed.costs.map(s => s.hectares)).toEqual([10, 20, 40, 50, 60])
  for (const scenario of seed.costs) {
    const jobs = scenario.jobs
    const one = scenario.options.find(o => o.name === 'one')!
    const service = scenario.options.find(o => o.name === 'service')!
    expect(one.retries).toBe(jobs)
    expect(one.first).toBe(110000 + 5000 + jobs * 8100)
    expect(service.first).toBe(jobs * 30800)
    expect(scenario.cashCeiling).toBe(jobs * 22700 - 5000)
    expect(scenario.ceiling).toBe(scenario.cashCeiling * 4)
    expect(scenario.hectares).toBe(10 * jobs)
  }
})
