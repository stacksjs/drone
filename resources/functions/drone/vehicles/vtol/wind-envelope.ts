import type { SensorVector } from '../../sensors/types'
import { runVehicleSimulation } from '../runtime'
import { vtolEnvelopeReasons } from './flight-controller'
import { createVtolTransitionProfile } from './transition-profile'

/**
 * Declared bounded wind envelope for the fictional lift-and-cruise route.
 *
 * Every cell is one actual-runtime run of the unchanged transition route with a sustained horizontal
 * LOCAL_NED wind that begins at startup or on the next plant step after an observed phase entry.
 * Wind and plant truth never reach controller inputs. The outcome is what the runtime did, not a
 * prediction. There are no retries and no substitution of a different plan or heading.
 */
export const vtolWindEnvelope = Object.freeze({
  version: 'vtol-wind-envelope-v1',
  speedsMps: Object.freeze([1, 2, 3] as const),
  /** Direction the air moves toward, degrees clockwise from north. 0 is a tailwind on the north route. */
  directionsDeg: Object.freeze([0, 45, 90, 135, 180, 225, 270, 315] as const),
  onsets: Object.freeze(['startup', 'front', 'cruise', 'back', 'landing'] as const),
  /** north keeps the route's 0 rad back-hover heading; wind-facing points the back hover into the wind. */
  backHeadings: Object.freeze(['north', 'wind-facing'] as const),
  startupOnsetMs: 1000,
  seconds: 160,
})

export type VtolWindOnset = typeof vtolWindEnvelope.onsets[number]
export type VtolBackHeadingPlan = typeof vtolWindEnvelope.backHeadings[number]
export interface VtolWindCell { speedMps: number, directionDeg: number, onset: VtolWindOnset, backHeading: VtolBackHeadingPlan }
export type VtolWindOutcome = 'completed-route' | 'envelope-stop' | 'other-stop' | 'onset-unreached'

const onsetTask: Record<Exclude<VtolWindOnset, 'startup'>, string> = { front: 'front', cruise: 'cruise-leg', back: 'back', landing: 'land' }

export function vtolWindVector(speedMps: number, directionDeg: number): SensorVector {
  const radians = directionDeg * Math.PI / 180
  // Exact zeros on the axes keep the declaration and world comparison free of 1e-16 residue.
  const component = (n: number) => Math.abs(n) < 1e-12 ? 0 : n
  return [component(speedMps * Math.cos(radians)), component(speedMps * Math.sin(radians)), 0]
}

/** Back-hover heading for a plan: north, or pointing into the wind (toward where it comes from). */
export function vtolBackHeadingRad(cell: Pick<VtolWindCell, 'directionDeg' | 'backHeading'>): number {
  if (cell.backHeading === 'north') return 0
  const into = (cell.directionDeg + 180) % 360
  return (into > 180 ? into - 360 : into) * Math.PI / 180
}

export function vtolWindCellKey(cell: VtolWindCell): string {
  return `${cell.speedMps}mps-${cell.directionDeg}deg-${cell.onset}-${cell.backHeading}`
}

export function vtolWindCells(): VtolWindCell[] {
  const cells: VtolWindCell[] = []
  for (const backHeading of vtolWindEnvelope.backHeadings)
    for (const speedMps of vtolWindEnvelope.speedsMps)
      for (const directionDeg of vtolWindEnvelope.directionsDeg)
        for (const onset of vtolWindEnvelope.onsets) cells.push({ speedMps, directionDeg, onset, backHeading })
  return cells
}

function validCell(cell: VtolWindCell): boolean {
  return !!cell && (vtolWindEnvelope.speedsMps as readonly number[]).includes(cell.speedMps) && (vtolWindEnvelope.directionsDeg as readonly number[]).includes(cell.directionDeg)
    && (vtolWindEnvelope.onsets as readonly string[]).includes(cell.onset) && (vtolWindEnvelope.backHeadings as readonly string[]).includes(cell.backHeading)
}

/** Run one declared cell through the actual runtime and classify what happened. */
export function runVtolWindCell(cell: VtolWindCell) {
  if (!validCell(cell)) throw new RangeError('VTOL wind cell is outside the declared envelope')
  const windMps = vtolWindVector(cell.speedMps, cell.directionDeg)
  const headingRad = vtolBackHeadingRad(cell)
  const profile = createVtolTransitionProfile({ electrical: true })
  const back = profile.mission.tasks.find(task => task.id === 'back')
  if (!back || back.kind !== 'vtol-mode') throw new TypeError('Missing VTOL back-hover task')
  back.headingRad = headingRad
  // Mission ids are limited to 40 characters: speed, direction, onset and plan initial.
  profile.mission.id = `vtol-wind-${cell.speedMps}-${cell.directionDeg}-${cell.onset}-${cell.backHeading === 'north' ? 'n' : 'f'}`
  let beginsAtMs: number | null = cell.onset === 'startup' ? vtolWindEnvelope.startupOnsetMs : null
  let phaseEnteredAtMs: number | null = null
  const exposure = { calmSteps: 0, appliedSteps: 0, mismatchSteps: 0, firstAppliedAtMs: null as number | null }
  profile.faults = (_scenario, atMs) => ({ windMps: beginsAtMs !== null && atMs >= beginsAtMs ? [...windMps] as SensorVector : [0, 0, 0] })
  const factory = profile.createSession
  const task = cell.onset === 'startup' ? null : onsetTask[cell.onset]
  profile.createSession = () => {
    const session = factory()
    return { ...session, createController() {
      const controller = session.createController()
      return { step(context) {
        if (task && phaseEnteredAtMs === null && context.enabled && context.mission.state === 'running' && context.mission.taskId === task) {
          phaseEnteredAtMs = context.nowMs
          beginsAtMs = context.nowMs + 4
        }
        return controller.step(context)
      } }
    }, createPlant() {
      const plant = session.createPlant()
      let atMs = 600
      return { snapshot: () => plant.snapshot(), step(actuators, dtS, world) {
        atMs += dtS * 1000
        const windy = beginsAtMs !== null && atMs >= beginsAtMs
        if (!world.windMps.every((value, i) => value === (windy ? windMps[i] : 0))) exposure.mismatchSteps++
        else if (windy) { exposure.appliedSteps++; exposure.firstAppliedAtMs ??= atMs }
        else exposure.calmSteps++
        return plant.step(actuators, dtS, world)
      } }
    } }
  }
  const result = runVehicleSimulation(profile, { seconds: vtolWindEnvelope.seconds })
  const { trace, path } = result
  const confirmed = trace.rows.flatMap(row => row.observation.transition?.outcome === 'confirmed' ? [row.observation.transition.taskId] : [])
  const landingContact = path.at(-1)?.measurement?.values.onSurface === true
  const boardNeutral = result.board.actuators.every(n => n === 0) && result.board.expiresAtMs === null
  const completed = result.status === 'completed' && result.fault === null && result.mission.taskId === 'land' && result.mission.reason === 'landed'
    && confirmed.join(',') === 'initial-hover,front,back' && landingContact && boardNeutral
  const outcome: VtolWindOutcome = exposure.appliedSteps === 0 ? 'onset-unreached'
    : completed ? 'completed-route'
      : result.status === 'blocked' && vtolEnvelopeReasons.some(reason => reason === result.fault) ? 'envelope-stop' : 'other-stop'
  const lastAtMs = trace.rows.at(-1)?.observation.nowMs ?? null
  return {
    version: vtolWindEnvelope.version,
    key: vtolWindCellKey(cell),
    cell: { ...cell },
    windMps,
    backHeadingRad: headingRad,
    outcome,
    status: result.status,
    fault: result.fault,
    taskId: result.mission.taskId,
    missionState: result.mission.state,
    missionReason: result.mission.reason,
    confirmedTransitions: confirmed,
    landingContact,
    boardNeutral,
    phaseEnteredAtMs,
    windBeginsAtMs: beginsAtMs,
    exposure: { ...exposure },
    endedAtMs: lastAtMs,
    /** A stop must never claim contact or leave live outputs; a completion needs both transitions and contact. */
    consistent: exposure.mismatchSteps === 0 && boardNeutral && (outcome === 'completed-route' || !landingContact || result.status === 'completed'),
    physicalFlightEnabled: false as const,
  }
}

export type VtolWindCellReport = ReturnType<typeof runVtolWindCell>

/** Compact recorded form used by the retained envelope evidence. */
export function summarizeVtolWindCell(report: VtolWindCellReport) {
  return { key: report.key, outcome: report.outcome, status: report.status, fault: report.fault, taskId: report.taskId, landingContact: report.landingContact, boardNeutral: report.boardNeutral, phaseEnteredAtMs: report.phaseEnteredAtMs, windBeginsAtMs: report.windBeginsAtMs, endedAtMs: report.endedAtMs, consistent: report.consistent }
}
