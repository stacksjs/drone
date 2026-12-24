import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { runtimeCandidateOutput } from './candidate-files'
import { sha256, syncDirectory } from './files'
import {
  candidateIntegrity, candidateRows, candidatesSummary, checkSchema, databaseVersion,
  protectedDirectory, state, upgradeFormat, withOpenStore, withStore,
} from './store-db'
import { candidateDescription, refreshAndComplete, writePreparedCandidate } from './store-refresh'
import { formatSchema, maximumCandidates } from './store-types'
import type { ProgressObserver, RefreshOptions, RuntimeFirmwareCandidates, StoreReference } from './store-types'

/** Inspect owned host candidates. Recorded-byte integrity is not fresh selection or boot authorization. */
export async function inspectRuntimeFirmwareCandidates(options: StoreReference): Promise<Readonly<RuntimeFirmwareCandidates>> {
  return withStore(options, (db, binding, trusted, path) => candidatesSummary(db, binding, trusted, path, options.storeSha256))
}

/** Release only the exact active candidate reservation. Retain its records and bytes; never reset trust floors. */
export async function retireRuntimeFirmwareCandidate(options: StoreReference & { candidateId: string, onProgress?: ProgressObserver }): Promise<Readonly<RuntimeFirmwareCandidates>> {
  options = { ...options }
  if (typeof options.candidateId !== 'string' || !/^[a-f0-9]{32}$/.test(options.candidateId)) throw new Error('Exact active candidate identity required')
  return withOpenStore(options, async (db, binding, trusted, path) => {
    const current = candidatesSummary(db, binding, trusted, path, options.storeSha256)
    if (current.store.attempt?.phase === 'pending' || current.store.attempt?.phase === 'maintenance') throw new Error('Resolve the metadata attempt before candidate retirement')
    if (!current.candidate || current.candidate.id !== options.candidateId) throw new Error('Exact active candidate identity required')
    db.query("UPDATE candidates SET phase = 'retired' WHERE id = ? AND phase IN ('reserved', 'prepared')").run(options.candidateId)
    await options.onProgress?.(Object.freeze({ phase: 'candidate-retired', ordinal: 0 }))
    return candidatesSummary(db, binding, trusted, path, options.storeSha256)
  })
}

/** Reserve one owned candidate and prepare signed bytes. No installed slot or health confirmation is changed. */
export async function reserveRuntimeFirmwareCandidate(options: RefreshOptions): Promise<Readonly<RuntimeFirmwareCandidates>> {
  options = { ...options }
  runtimeCandidateOutput(options.directory, [options.repository, options.enrollmentDirectory])
  const result = await refreshAndComplete(options, async selection => {
    const { db, binding, trusted, path, attempt } = selection
    if (databaseVersion(db) === 1) {
      db.transaction(() => upgradeFormat(db, 2))()
      checkSchema(db, formatSchema(2), 2)
    }
    const id = randomBytes(16).toString('hex'), description = candidateDescription(selection)
    const bytes = Buffer.from(`${JSON.stringify(description)}\n`), generation = state(db, binding).generation
    db.query("INSERT INTO candidates VALUES(?, ?, ?, 'reserved', ?, ?)").run(id, attempt, generation, bytes, sha256(bytes))
    await options.onProgress?.(Object.freeze({ phase: 'candidate-reserved', ordinal: 0 }))
    const parent = join(path, 'candidates')
    if (!readdirSync(path).includes('candidates')) { mkdirSync(parent, { mode: 0o700 }); syncDirectory(path) }
    protectedDirectory(parent)
    const output = join(parent, id)
    await writePreparedCandidate(selection, output, options.onProgress)
    if (candidateIntegrity(db, generation, output, description) !== 'recorded-bytes-match') throw new Error('Owned candidate file readback failed')
    db.query("UPDATE candidates SET phase = 'prepared' WHERE id = ? AND phase = 'reserved'").run(id)
    await options.onProgress?.(Object.freeze({ phase: 'candidate-recorded', ordinal: 0 }))
    return candidatesSummary(db, binding, trusted, path, options.storeSha256)
  }, db => {
    const rows = candidateRows(db)
    if (rows.some(row => row.phase !== 'retired')) throw new Error('An active candidate requires explicit retirement or slot transition')
    if (rows.length >= maximumCandidates) throw new Error('Candidate history budget reached. Move the store to continue')
  })
  return Object.freeze({ ...result.value, store: result.store })
}
