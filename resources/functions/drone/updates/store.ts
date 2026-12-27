import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeCandidateOutput } from './candidate-files'
import { inspectRuntimeTrust } from './enrollment'
import { metadataLimit, regularFile, sha256, syncTree } from './files'
import { declaredKeys } from './metadata'
import { acquireRuntimeTime } from './time'
import type { RuntimeTimeExchange } from './time'
import {
  acknowledgedUnresolved, candidateIntegrity, candidateRows, candidatesSummary,
  carriedGenerations, checkedMetadataBytes, closedBy, closeStore, copyProtectedTree, hostRows,
  hostTranscript, initializeStore, ownedDescription, slotsSummary, state, summary,
  upgradeFormat, withOpenStore, withStore,
} from './store-db'
import { inspectRuntimeFirmwareSlots } from './store-slots'
import { maximumGeneration } from './store-types'
import type {
  Attempt, ClockRepair, MetadataRow, ProgressObserver, RuntimeTrustStoreSummary,
  StoreReference, TrustReference,
} from './store-types'

export type {
  PreparedRuntimeFirmware, RuntimeFirmwareCandidate, RuntimeFirmwareCandidates,
  RuntimeFirmwareSlots, RuntimeHostSlot, RuntimeStoreCarried, RuntimeStorePredecessor,
  RuntimeStoreSuccessor, RuntimeTrustStoreSummary, RuntimeUpdateAttemptSummary,
  RuntimeUpdateClock, RuntimeUpdateProgress,
} from './store-types'
export {
  continueRuntimeTrustMaintenance, prepareRuntimeFirmwareUpdate,
  recoverRuntimeTrustStore, refreshRuntimeTrustStore,
} from './store-refresh'
export {
  inspectRuntimeFirmwareCandidates, reserveRuntimeFirmwareCandidate,
  retireRuntimeFirmwareCandidate,
} from './store-candidates'
export {
  abandonRuntimeFirmwareTrial, inspectRuntimeFirmwareSlots,
  rollbackRuntimeFirmwareSlot, trialRuntimeFirmwareCandidate,
} from './store-slots'

/** Create a new host protocol store. Keep its returned pin independently; existing state is never reset. */
export async function createRuntimeTrustStore(options: TrustReference & { output: string, timeAuthority?: string }): Promise<Readonly<RuntimeTrustStoreSummary>> {
  const trusted = inspectRuntimeTrust({ directory: options.enrollmentDirectory, enrollmentSha256: options.enrollmentSha256 })
  const output = runtimeCandidateOutput(options.output, [options.enrollmentDirectory])
  return initializeStore({ ...options, output }, trusted, { timeAuthority: options.timeAuthority })
}

interface ReplaceOptions extends StoreReference {
  replacement: TrustReference
  output: string
  acknowledgeReplacedTrust: true
  /** Needed only when recovery could not finish an attempt in the old store. */
  unresolvedAttemptId?: string
  /** New time authority. Without it, the one of the old store stays required. */
  timeAuthority?: string
  onProgress?: ProgressObserver
}
/**
 * Continue under a new independently authenticated root after the old root key was lost or exposed.
 * The new enrollment is the trust decision. This keeps the old release and clock floors, starts with
 * no image or known-good slot, and closes the old store without changing its history.
 */
export async function replaceRuntimeTrustStore(options: ReplaceOptions): Promise<Readonly<RuntimeTrustStoreSummary>> {
  options = { ...options, replacement: { ...options.replacement } }
  if (options.acknowledgeReplacedTrust !== true) throw new Error('Explicit acknowledgement of replaced trust required')
  const next = inspectRuntimeTrust({ directory: options.replacement.enrollmentDirectory, enrollmentSha256: options.replacement.enrollmentSha256 })
  const output = runtimeCandidateOutput(options.output, [options.directory, options.enrollmentDirectory, options.replacement.enrollmentDirectory])
  return withOpenStore(options, async (db, binding, trusted) => {
    if (next.policy.platform !== trusted.policy.platform) throw new Error('A replacement store must be for the same platform')
    const unresolvedAttemptId = acknowledgedUnresolved(db, options.unresolvedAttemptId)
    const root = regularFile(join(options.replacement.enrollmentDirectory, 'root.json'), metadataLimit)
    if (sha256(root) !== next.policy.trustedRootSha256) throw new Error('Replacement root changed after inspection')
    const keys = declaredKeys(root)
    for (const { generation } of db.query<{ generation: number }, []>("SELECT generation FROM metadata WHERE role NOT IN ('timestamp', 'snapshot') ORDER BY generation").all()) {
      const row = db.query<MetadataRow, [number]>('SELECT * FROM metadata WHERE generation = ?').get(generation)!
      for (const key of declaredKeys(checkedMetadataBytes(row))) if (keys.has(key)) throw new Error('Replacement root reuses a key of the replaced store')
    }
    const current = state(db, binding)
    const created = await initializeStore({ ...options.replacement, output }, next, { timeAuthority: options.timeAuthority ?? binding.timeAuthority, predecessor: { storeId: binding.storeId, storeSha256: options.storeSha256, enrollmentSha256: binding.enrollmentSha256, releaseFloor: current.release_floor, clockFloorMs: current.clock_floor_ms, unresolvedAttemptId } })
    try { await closeStore(db, created, options.onProgress) }
    catch (error) {
      if (closedBy(db)?.storeSha256 !== created.storeSha256) {
        try { rmSync(output, { recursive: true, force: true }) } catch {}
      }
      throw error
    }
    return created
  })
}

interface MoveOptions extends StoreReference {
  output: string
  acknowledgeClosedStore: true
  /** Needed only when recovery could not finish an attempt in the full store. */
  unresolvedAttemptId?: string
  /** Needed only when a retained image is already missing or damaged. Its record moves without its bytes. */
  acknowledgeLostImages?: true
  /** New time authority. Without it, the one of the old store stays required. */
  timeAuthority?: string
  /** Replace a clock floor that is ahead of the actual time. Fails unless fresh signed time proves it. */
  repairClock?: RuntimeTimeExchange
  onProgress?: ProgressObserver
}
/**
 * Continue a full store in a new one under the same enrollment. Every root, the current metadata, both
 * floors, every accepted key and the installed, known-good and prepared images carry over. The old store
 * closes and keeps the complete history. A repaired clock floor is the only value that may go down.
 */
export async function moveRuntimeTrustStore(options: MoveOptions): Promise<Readonly<RuntimeTrustStoreSummary>> {
  options = { ...options }
  if (options.acknowledgeClosedStore !== true) throw new Error('Explicit acknowledgement that the old store closes required')
  const output = runtimeCandidateOutput(options.output, [options.directory, options.enrollmentDirectory])
  let preacquiredRepair: { storeId: string, authority: string, time: Awaited<ReturnType<typeof acquireRuntimeTime>> } | null = null
  if (options.repairClock) {
    const preflight = await withOpenStore(options, (db, binding, trusted, path) => {
      acknowledgedUnresolved(db, options.unresolvedAttemptId)
      const roles = slotsSummary(db, binding, trusted, path, options.storeSha256), active = candidatesSummary(db, binding, trusted, path, options.storeSha256).candidate
      if (roles.trial?.phase === 'selected' || roles.trial?.phase === 'running') throw new Error('Abandon the interrupted host trial before moving its store')
      if (active?.phase === 'reserved') throw new Error('Retire the incomplete candidate before moving its store')
      if (binding.timeAuthority && options.timeAuthority !== undefined && options.timeAuthority !== binding.timeAuthority) {
        throw new Error('Cannot change a pinned time authority while repairing the clock floor')
      }
      const repairAuthority = binding.timeAuthority ?? options.timeAuthority
      if (!repairAuthority) throw new Error('A clock floor repair needs a time authority')
      return { storeId: binding.storeId, authority: repairAuthority }
    })
    const time = await acquireRuntimeTime({ authority: preflight.authority, storeId: preflight.storeId, exchange: options.repairClock.exchange })
    preacquiredRepair = { ...preflight, time }
  }
  return withOpenStore(options, async (db, binding, trusted, path) => {
    const unresolvedAttemptId = acknowledgedUnresolved(db, options.unresolvedAttemptId)
    const roles = slotsSummary(db, binding, trusted, path, options.storeSha256), active = candidatesSummary(db, binding, trusted, path, options.storeSha256).candidate
    if (roles.trial?.phase === 'selected' || roles.trial?.phase === 'running') throw new Error('Abandon the interrupted host trial before moving its store')
    if (active?.phase === 'reserved') throw new Error('Retire the incomplete candidate before moving its store')
    const kept = [roles.installed, roles.knownGood].filter(slot => slot !== null)
    const slots = hostRows(db).filter(row => kept.some(slot => slot.id === row.id))
    const candidates = candidateRows(db).filter(row => row.id === active?.id || slots.some(slot => slot.candidate_id === row.id))
    const lost = new Set(kept.filter(slot => slot.integrity !== 'recorded-bytes-match').map(slot => slot.id))
    for (const row of candidates) if (candidateIntegrity(db, row.generation, join(path, 'candidates', row.id), ownedDescription(db, row, trusted)) !== 'recorded-bytes-match') lost.add(row.id)
    if (lost.size && options.acknowledgeLostImages !== true) throw new Error('A retained image is missing or damaged. Restore it, or acknowledge the loss')
    const current = state(db, binding), generations = carriedGenerations(db, [current.generation, ...slots.map(row => row.generation), ...candidates.map(row => row.generation)])
    if (generations.length + 64 > maximumGeneration) throw new Error('Retained root history leaves no room in a new store')
    const position = (generation: number) => generations.findLastIndex(item => item <= generation)
    const attempts = [...new Set([...candidates, ...slots].map(row => row.attempt_id))]
    const timeAuthority = options.timeAuthority ?? binding.timeAuthority
    let repair: ClockRepair | undefined
    if (options.repairClock) {
      if (binding.timeAuthority && options.timeAuthority !== undefined && options.timeAuthority !== binding.timeAuthority) {
        throw new Error('Cannot change a pinned time authority while repairing the clock floor')
      }
      const repairAuthority = binding.timeAuthority ?? timeAuthority
      if (!repairAuthority) throw new Error('A clock floor repair needs a time authority')
      if (!preacquiredRepair || preacquiredRepair.storeId !== binding.storeId || preacquiredRepair.authority !== repairAuthority) {
        throw new Error('Update-store binding changed during clock floor repair')
      }
      const { time } = preacquiredRepair
      if (time.read().getTime() >= current.clock_floor_ms) throw new Error('The clock floor is not ahead of the signed time')
      if (time.timeMs - time.uncertaintyMs < Date.parse('2020-01-01T00:00:00Z')) throw new Error('Clock floor repair cannot lower the floor below minimum epoch')
      repair = { request: time.request, statement: time.statement }
    }
    const created = await initializeStore({ ...options, output }, trusted, { timeAuthority, clockRepair: repair, predecessor: { storeId: binding.storeId, storeSha256: options.storeSha256, enrollmentSha256: binding.enrollmentSha256, releaseFloor: current.release_floor, clockFloorMs: current.clock_floor_ms, unresolvedAttemptId } }, {
      records(next) {
        upgradeFormat(next, 6)
        for (const [index, generation] of generations.entries()) {
          if (index === 0) continue
          const row = db.query<MetadataRow, [number]>('SELECT * FROM metadata WHERE generation = ?').get(generation)!
          next.query('INSERT INTO metadata VALUES(?, NULL, 0, ?, ?, ?, ?, ?)').run(index, row.role, row.version, row.epoch, checkedMetadataBytes(row), row.sha256)
        }
        next.query('UPDATE store_state SET generation = ? WHERE id = 1').run(generations.length - 1)
        for (const row of db.query<Attempt, []>('SELECT * FROM attempts ORDER BY rowid').all()) {
          if (!attempts.includes(row.id)) continue
          next.query('INSERT INTO attempts VALUES(?, ?, ?, ?, ?, ?)').run(row.id, position(row.base_generation), row.started_ms, row.clock_source, row.phase, row.accepted_release)
          next.query('INSERT INTO carried_attempts VALUES(?)').run(row.id)
        }
        for (const row of candidates) next.query('INSERT INTO candidates VALUES(?, ?, ?, ?, ?, ?)').run(row.id, row.attempt_id, position(row.generation), row.phase, row.description, row.sha256)
        for (const row of slots) {
          next.query('INSERT INTO host_slots VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(row.id, row.candidate_id, row.attempt_id, position(row.generation), row.phase, row.description, row.sha256, row.checked_ms, row.completed_ms, row.health)
          for (const input of hostTranscript(db, row.id).inputs) next.query('INSERT INTO host_inputs VALUES(?, ?, ?, ?)').run(row.id, input.ordinal, input.kind, input.bytes)
        }
        next.query('UPDATE host_roles SET installed_id = ?, good_id = ? WHERE id = 1').run(roles.installed?.id ?? null, roles.knownGood?.id ?? null)
      },
      files(next, directory) {
        for (const [parent, rows] of [['candidates', candidates], ['host-slots', slots]] as const) {
          if (!rows.length) continue
          mkdirSync(join(directory, parent), { mode: 0o700 })
          for (const row of rows) if (!lost.has(row.id)) copyProtectedTree(join(path, parent, row.id), join(directory, parent, row.id))
          syncTree(join(directory, parent))
        }
        for (const row of candidates) if (!lost.has(row.id) && candidateIntegrity(next, position(row.generation), join(directory, 'candidates', row.id), ownedDescription(next, { ...row, generation: position(row.generation) }, trusted)) !== 'recorded-bytes-match') throw new Error('Moved candidate readback failed')
      },
    })
    try {
      const moved = await inspectRuntimeFirmwareSlots({ ...options, directory: output, storeSha256: created.storeSha256 })
      for (const [before, after] of [[roles.installed, moved.installed], [roles.knownGood, moved.knownGood]]) if (before?.id !== after?.id || (before && !lost.has(before.id) && after?.integrity !== 'recorded-bytes-match')) throw new Error('Moved host image readback failed')
    }
    catch (error) {
      try { rmSync(output, { recursive: true, force: true }) } catch {}
      throw error
    }
    try { await closeStore(db, created, options.onProgress) }
    catch (error) {
      if (closedBy(db)?.storeSha256 !== created.storeSha256) {
        try { rmSync(output, { recursive: true, force: true }) } catch {}
      }
      throw error
    }
    return created
  })
}

/** Inspect protected host state under the same writer exclusion used by update operations. */
export async function inspectRuntimeTrustStore(options: StoreReference): Promise<Readonly<RuntimeTrustStoreSummary>> {
  return withStore(options, (db, binding) => summary(db, binding, options.storeSha256))
}
