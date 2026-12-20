import { expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { validateAgricultureRun } from '../../resources/functions/drone/agriculture/evidence'
import { createAgriculturePlan } from '../../resources/functions/drone/agriculture/planner'
import { simulateAgriculture } from '../../resources/functions/drone/agriculture/runtime'
import { replayMission } from '../../resources/functions/drone/missions/engine'
import type { SensorVector } from '../../resources/functions/drone/sensors/types'

test('v1 farm replay requires one exact distance calculation across plan and every target', () => {
  const request = JSON.parse(readFileSync('examples/farming-collection.json', 'utf8'))
  const run = simulateAgriculture({ config: request.config, ...request.simulation })
  const { trace, path } = run.survey
  const digest = () => createHash('sha256').update(JSON.stringify(trace.rows.map(row => row.result.targetM))).digest('hex')
  expect(run.plan.survey.routeModel).toBe('vertical')
  expect(run.plan.survey.distanceM).toBeCloseTo(14.328999756, 8)
  expect(validateAgricultureRun(run).status).toBe('completed')
  delete run.plan.survey.routeModel
  expect(() => validateAgricultureRun(run)).toThrow()
  run.plan = createAgriculturePlan(request.config, 'legacy-scaled')
  run.survey.plan = run.plan.survey
  expect(run.plan.survey.distanceM).toBe(12.912960225491052)
  expect(digest()).toBe('10169f89ded659d25bc456f9c0685a949d2d705267fedf244f7341e2f3c0aa08')
  expect(validateAgricultureRun(run).status).toBe('completed')

  // The two original traces differ only at these retained macOS targets.
  const changes: [number, SensorVector][] = JSON.parse(readFileSync('tests/fixtures/agriculture/mac-v1-targets.json', 'utf8'))
  const original = trace.rows[changes[1]![0]]!.result.targetM
  for (const [index, target] of changes) {
    trace.rows[index]!.result.targetM = target
    const point = path.find(row => row.atMs === trace.rows[index]!.observation.nowMs)
    if (point) point.targetM = target
  }
  expect(digest()).toBe('d28c07625ef17a4a9e35c6b6b1984759e91dbbfd49cdfe5c89f548eb85eff313')
  expect(() => validateAgricultureRun(run)).toThrow('Mission trace decision mismatch')
  run.plan = createAgriculturePlan(request.config, 'direct')
  run.survey.plan = run.plan.survey
  expect(run.plan.survey.distanceM).toBe(12.912960225491053)
  expect(validateAgricultureRun(run).status).toBe('completed')
  expect(replayMission(trace).snapshot().state).toBe('completed')

  const [index] = changes[1]!
  trace.rows[index]!.result.targetM = original
  expect(() => replayMission(trace)).toThrow('Mission trace decision mismatch')
})
