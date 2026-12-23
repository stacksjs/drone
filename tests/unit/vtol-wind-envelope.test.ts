import { expect, test } from 'bun:test'
import recorded from '../../docs/vtol-wind-envelope.json'
import { vtolEnvelopeReasons } from '../../resources/functions/drone/vehicles/vtol/flight-controller'
import { createVtolSimulationCase } from '../../resources/functions/drone/vehicles/vtol/simulation'
import { runVtolWindCell, summarizeVtolWindCell, vtolBackHeadingRad, vtolWindCellKey, vtolWindCells, vtolWindEnvelope, vtolWindVector } from '../../resources/functions/drone/vehicles/vtol/wind-envelope'
import type { VtolWindCell } from '../../resources/functions/drone/vehicles/vtol/wind-envelope'

const outcomes = ['completed-route', 'envelope-stop', 'other-stop', 'onset-unreached']
const rows = new Map(recorded.cells.map(row => [row.key, row]))

test('the declared envelope covers every speed, direction, onset and back-heading plan once', () => {
  const cells = vtolWindCells()
  expect(cells).toHaveLength(3 * 8 * 5 * 2)
  expect(new Set(cells.map(vtolWindCellKey)).size).toBe(cells.length)
  expect(recorded.version).toBe(vtolWindEnvelope.version)
  expect(recorded.declaration).toEqual(JSON.parse(JSON.stringify(vtolWindEnvelope)))
  expect(recorded.cells.map(row => row.key)).toEqual(cells.map(vtolWindCellKey))
  expect(recorded.physicalFlightEnabled).toBe(false)
  expect(vtolWindVector(2, 90)).toEqual([0, 2, 0])
  expect(vtolWindVector(2, 180)).toEqual([-2, 0, 0])
  expect(vtolBackHeadingRad({ directionDeg: 90, backHeading: 'wind-facing' })).toBeCloseTo(-Math.PI / 2, 12)
  expect(vtolBackHeadingRad({ directionDeg: 270, backHeading: 'wind-facing' })).toBeCloseTo(Math.PI / 2, 12)
  expect(vtolBackHeadingRad({ directionDeg: 0, backHeading: 'wind-facing' })).toBeCloseTo(Math.PI, 12)
  expect(vtolBackHeadingRad({ directionDeg: 135, backHeading: 'north' })).toBe(0)
  expect(() => runVtolWindCell({ speedMps: 4, directionDeg: 0, onset: 'startup', backHeading: 'north' })).toThrow('outside the declared envelope')
  expect(() => runVtolWindCell({ speedMps: 2, directionDeg: 10, onset: 'startup', backHeading: 'north' })).toThrow('outside the declared envelope')
})

test('every recorded cell has a closed outcome and a stop never claims contact or live outputs', () => {
  expect(recorded.inconsistent).toEqual([])
  for (const row of recorded.cells) {
    expect(outcomes).toContain(row.outcome)
    expect(row.consistent).toBe(true)
    expect(row.boardNeutral).toBe(true)
    if (row.outcome === 'completed-route') expect(row).toMatchObject({ status: 'completed', fault: null, taskId: 'land', landingContact: true })
    else expect(row.landingContact).toBe(false)
    if (row.outcome === 'envelope-stop') {
      expect(row.status).toBe('blocked')
      expect(vtolEnvelopeReasons as readonly string[]).toContain(row.fault!)
    }
    // Startup wind is declared; phase wind begins on the plant step after the observed entry.
    if (row.key.includes('-startup-')) expect(row).toMatchObject({ phaseEnteredAtMs: null, windBeginsAtMs: vtolWindEnvelope.startupOnsetMs })
    else if (row.outcome !== 'onset-unreached') expect(row.windBeginsAtMs).toBe(row.phaseEnteredAtMs! + 4)
  }
  const counted = recorded.cells.reduce<Record<string, number>>((all, row) => ({ ...all, [row.outcome]: (all[row.outcome] ?? 0) + 1 }), {})
  expect(recorded.counts as Record<string, number>).toEqual(counted)
})

test('the six named wind cases agree with their envelope cells for every onset', () => {
  const named = [
    { name: 'headwind-2mps', directionDeg: 180, backHeading: 'north' },
    { name: 'tailwind-2mps', directionDeg: 0, backHeading: 'north' },
    { name: 'east-crosswind-limit-2mps', directionDeg: 90, backHeading: 'north' },
    { name: 'west-crosswind-limit-2mps', directionDeg: 270, backHeading: 'north' },
    { name: 'east-crosswind-2mps', directionDeg: 90, backHeading: 'wind-facing' },
    { name: 'west-crosswind-2mps', directionDeg: 270, backHeading: 'wind-facing' },
  ] as const
  for (const entry of named) for (const onset of vtolWindEnvelope.onsets) {
    const declared = createVtolSimulationCase(entry.name, { phase: onset }).wind!
    const cell: VtolWindCell = { speedMps: 2, directionDeg: entry.directionDeg, onset, backHeading: entry.backHeading }
    expect(vtolWindVector(2, entry.directionDeg)).toEqual(declared.windMps)
    const row = rows.get(vtolWindCellKey(cell))!
    // A heading limit is a closed other-stop: the back request expires with no hover confirmation.
    if (declared.expectedOutcome === 'heading-limit') expect(row).toMatchObject({ outcome: 'other-stop', fault: 'vtol-transition-outcome-uncertain', taskId: 'back' })
    else expect(row.outcome).toBe('completed-route')
  }
})

test('rerunning one cell of each recorded outcome reproduces its retained row exactly', () => {
  const sample = outcomes.flatMap(outcome => {
    const row = recorded.cells.find(cell => cell.outcome === outcome)
    return row ? [row] : []
  })
  expect(sample.length).toBeGreaterThanOrEqual(2)
  for (const row of sample) {
    const cell = vtolWindCells().find(candidate => vtolWindCellKey(candidate) === row.key)!
    expect(summarizeVtolWindCell(runVtolWindCell(cell)) as unknown).toEqual(row)
  }
}, 120000)
