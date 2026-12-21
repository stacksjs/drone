import { missionLimits } from '../missions/engine'
import { supportsSurveyRaster } from './capture-limits'
import type { DistanceModel, MissionPlan, MissionTask } from '../missions/plan'
import type { SensorVector } from '../sensors/types'
import type { SurveyPlan } from './types'
import { missionDistance, validateMission } from '../missions/plan'

export function landingDwellMs(model: SurveyPlan['config']['deadlineModel']) {
  return model === 'ground-settle' ? missionLimits.settleMs : 0
}

function candidate(plan: SurveyPlan, model: DistanceModel): MissionPlan {
  const { config } = plan
  const down = plan.routeModel === 'campaign' ? config.terrain.downAtOriginM - config.altitudeAglM : plan.lanes[0]!.fromM[2]
  const rallyM: SensorVector = [0, 0, down]
  const timeout = (a: SensorVector, b: SensorVector) => Math.max(2500, Math.ceil((missionDistance(a.map((n, i) => n - b[i]!), model) / config.speedMps + 2) * 1000))
  const tasks: MissionTask[] = [{ id: 'takeoff', kind: 'takeoff', positionM: [0, 0, down], timeoutMs: timeout([0, 0, 0], [0, 0, down]), next: `${plan.lanes[0]!.id}-start` }]
  let previous: SensorVector = [0, 0, down]
  for (const [index, lane] of plan.lanes.entries()) {
    tasks.push({ id: `${lane.id}-start`, kind: 'waypoint', positionM: lane.fromM, timeoutMs: timeout(previous, lane.fromM), next: `${lane.id}-end` })
    tasks.push({ id: `${lane.id}-end`, kind: 'waypoint', positionM: lane.toM, timeoutMs: timeout(lane.fromM, lane.toM), next: index + 1 < plan.lanes.length ? `${plan.lanes[index + 1]!.id}-start` : 'return' })
    previous = lane.toM
  }
  tasks.push({ id: 'return', kind: 'return', timeoutMs: timeout(previous, rallyM), next: 'land' }, { id: 'land', kind: 'land', positionM: [0, 0, 0], timeoutMs: timeout(rallyM, [0, 0, 0]) + landingDwellMs(config.deadlineModel) })
  return { version: 1, id: config.id, frame: 'LOCAL_NED', altitude: 'ORIGIN_RELATIVE_DOWN', terrain: 'FLAT_ORIGIN_PLANE', origin: config.origin, fence: { radiusM: 12, minDownM: -5 }, rallyM, power: config.power, speedMps: config.speedMps, start: 'takeoff', tasks }
}

export function validatedSurveyMission(plan: SurveyPlan, model: DistanceModel) {
  return validateMission(candidate(plan, model)).plan
}

/** Diagnostics never grant authority or return an unvalidated mission. */
export function surveyMissionBudget(plan: SurveyPlan, diskSeries = false) {
  const mission = candidate(plan, 'scaled')
  const { origin, tasks, fence } = mission
  const deadlines = tasks.map(t => 'timeoutMs' in t ? t.timeoutMs : 0)
  const deadlineMs = deadlines.reduce((a, b) => a + b, 0)
  const blockers: string[] = []
  if (plan.routeModel === 'campaign' && plan.config.terrain.downAtOriginM !== 0) blockers.push('terrain-origin')
  if (origin.latitudeDeg !== 0 || origin.longitudeDeg !== 0 || origin.ellipsoidHeightM !== 100) blockers.push('physics-origin')
  if (tasks.length > 32) blockers.push('task-count')
  if (Math.max(...deadlines) > 20000) blockers.push('task-timeout')
  if (deadlineMs > 120000) blockers.push('mission-duration')
  if (plan.lanes.some(l => [l.fromM, l.toM].some(p => Math.hypot(p[0], p[1]) > fence.radiusM))) blockers.push('radius')
  if (plan.lanes.some(l => [l.fromM, l.toM].some(p => p[2] < fence.minDownM || p[2] > -0.5))) blockers.push('altitude')
  const c = plan.config.calibration
  if (diskSeries || c.evidence !== 'synthetic' || !supportsSurveyRaster(c.output) || c.timing.clockUncertaintyMs > 5) blockers.push('camera')
  try { validateMission(mission) }
  catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError)) throw error
    blockers.push('mission-validation')
  }
  return { taskCount: tasks.length, deadlineMs, blockers }
}
