import { createHash } from 'node:crypto'
import type { CargoFleetScenario } from './fleet'
import { cargoFleetScenarios, openCargoFleetWorld } from './fleet'
import { utf8ByteLength } from '../shared/utf8'

type World = ReturnType<typeof openCargoFleetWorld>
/** Everything that led to one moment of a two-carrier world, and a digest of the state it led to. */
export interface CargoFleetCheckpoint {
  version: 1
  evidence: 'owned-cargo-fleet-checkpoint'
  scenario: CargoFleetScenario
  atMs: number
  contextId: string
  decisions: { atMs: number, sequence: number, action: 'cancel' | 'resume' }[]
  stateSha256: string
}
export const cargoFleetCheckpointLimits = Object.freeze({ bytes: 16384, decisions: 32, lastMs: 181000 })

function recorded(world: World): CargoFleetCheckpoint {
  const { state, ...inputs } = world.record()
  const text = JSON.stringify(state, (_key, value: unknown) => typeof value === 'bigint' ? `${value}n` : value)
  return { version: 1, evidence: 'owned-cargo-fleet-checkpoint', ...inputs, stateSha256: createHash('sha256').update(text).digest('hex') }
}
/** One line of JSON for the current moment of an active world. */
export function saveCargoFleet(world: World): string { return `${JSON.stringify(recorded(world))}\n` }

function parse(text: string): CargoFleetCheckpoint {
  const invalid = (): never => { throw new TypeError('cargo-fleet-checkpoint-invalid') }
  if (typeof text !== 'string' || utf8ByteLength(text) > cargoFleetCheckpointLimits.bytes) invalid()
  let c: CargoFleetCheckpoint
  try { c = JSON.parse(text) as CargoFleetCheckpoint }
  catch { return invalid() }
  const fields = (value: unknown, names: string[]) => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).sort().join() === [...names].sort().join()
  const epoch = (n: unknown, last: number) => Number.isSafeInteger(n) && (n as number) >= 0 && (n as number) <= last && (n as number) % 4 === 0
  if (!fields(c, ['version', 'evidence', 'scenario', 'atMs', 'contextId', 'decisions', 'stateSha256']) || c.version !== 1 || c.evidence !== 'owned-cargo-fleet-checkpoint' || !cargoFleetScenarios.includes(c.scenario) || !epoch(c.atMs, cargoFleetCheckpointLimits.lastMs)
    || typeof c.contextId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(c.contextId) || typeof c.stateSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(c.stateSha256) || !Array.isArray(c.decisions) || c.decisions.length > cargoFleetCheckpointLimits.decisions) invalid()
  c.decisions.forEach((d, i) => {
    if (!fields(d, ['atMs', 'sequence', 'action']) || !epoch(d.atMs, c.atMs) || d.sequence !== i + 1 || i > 0 && d.atMs < c.decisions[i - 1]!.atMs || !['cancel', 'resume'].includes(d.action)) invalid()
  })
  return c
}
/**
 * Opens a saved world again. It replays the whole run from its start with the same decisions, and returns it only when
 * the state it reaches is the saved one. The next step is 4 ms after the checkpoint.
 */
export function restoreCargoFleet(text: string): World {
  const saved = parse(text), world = openCargoFleetWorld(saved.scenario, saved.contextId)
  try {
    const decisions = [...saved.decisions]
    for (let nowMs = 0; nowMs <= saved.atMs; nowMs += 4) {
      world.step(nowMs)
      while (decisions[0]?.atMs === nowMs) {
        const { sequence, action } = decisions.shift()!, state = world.snapshot()
        if (!state.receiver || !state.stationSourceEventId) throw new Error()
        world.decide({ version: 1, evidence: 'modeled-cargo-transport-decision-v1', contextId: saved.contextId, bootId: 102n, sessionId: 202n, sequence, issuedAtMs: nowMs, reference: state.receiver.reference, sourceEventId: state.stationSourceEventId, action })
      }
    }
    if (recorded(world).stateSha256 !== saved.stateSha256) throw new Error()
    return world
  }
  catch { world.close(); throw new Error('cargo-fleet-checkpoint-mismatch') }
}
