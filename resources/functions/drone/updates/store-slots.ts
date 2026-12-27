import { randomBytes } from 'node:crypto'
import { mkdirSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { parseJsonText } from '@stacksjs/router/json'
import { encodeRuntimeFrame } from '../runtime/protocol'
import { imageLimit, regularFile, sha256, syncDirectory } from './files'
import { verifyRuntimeHostTranscript } from './host-evidence'
import { observeRuntimeHostImage, runtimeHostBuildProject } from './host-runtime'
import { object } from './metadata'
import {
  activeMetadata, candidateIntegrity, candidateRows, checkedMetadataBytes, checkSchema,
  databaseVersion, hostRows, hostTranscript, ownedDescription, protectedDirectory,
  slotsSummary, state, summary, upgradeFormat, withOpenStore, withStore,
} from './store-db'
import { candidateDescription, clockReading, reachableRoles, refreshAndComplete } from './store-refresh'
import { formatSchema, maximumSlots } from './store-types'
import type { HostSlotHealth, RefreshOptions, RuntimeFirmwareSlots, StoreReference } from './store-types'

/** Historical host role/evidence inspection. This never authorizes use under current trust. */
export async function inspectRuntimeFirmwareSlots(options: StoreReference): Promise<Readonly<RuntimeFirmwareSlots>> {
  return withStore(options, (db, binding, trusted, path) => slotsSummary(db, binding, trusted, path, options.storeSha256))
}

/** Abandon only the exact interrupted host trial after metadata recovery. Retain every artifact and known-good role. */
export async function abandonRuntimeFirmwareTrial(options: StoreReference & { trialId: string }): Promise<Readonly<RuntimeFirmwareSlots>> {
  options = { ...options }
  if (typeof options.trialId !== 'string' || !/^[a-f0-9]{32}$/.test(options.trialId)) throw new Error('Exact interrupted host trial identity required')
  return withOpenStore(options, (db, binding, trusted, path) => {
    const current = summary(db, binding, options.storeSha256)
    if (current.attempt?.phase === 'pending' || current.attempt?.phase === 'maintenance') throw new Error('Resolve metadata before abandoning a host trial')
    const row = hostRows(db).find(item => item.id === options.trialId && (item.phase === 'selected' || item.phase === 'running'))
    if (!row) throw new Error('Exact interrupted host trial identity required')
    const changed = db.query("UPDATE host_slots SET phase = 'abandoned' WHERE id = ? AND phase IN ('selected', 'running')").run(row.id)
    if (changed.changes !== 1) throw new Error('Host trial abandonment did not commit')
    return slotsSummary(db, binding, trusted, path, options.storeSha256)
  })
}

/** Fresh signed selection and actual owned host health. No caller health receipt is accepted. */
export async function trialRuntimeFirmwareCandidate(options: RefreshOptions & { candidateId: string, project: string }): Promise<Readonly<RuntimeFirmwareSlots>> {
  options = { ...options }
  if (typeof options.candidateId !== 'string' || !/^[a-f0-9]{32}$/.test(options.candidateId)) throw new Error('Exact owned candidate identity required')
  return runHostTrial(options, options.candidateId)
}

/** Rollback re-verifies current policy and observes a new actual health session for the retained good image. */
export async function rollbackRuntimeFirmwareSlot(options: RefreshOptions & { project: string }): Promise<Readonly<RuntimeFirmwareSlots>> {
  return runHostTrial(options)
}

async function runHostTrial(options: RefreshOptions & { project: string }, candidateId?: string): Promise<Readonly<RuntimeFirmwareSlots>> {
  options = { ...options }
  const isRollback = candidateId === undefined
  let resolvedCandidateId = candidateId
  let rollbackSlotId: string | undefined
  if (typeof options.project !== 'string' || !options.project) throw new Error('Trusted local source project required')
  options = { ...options, project: runtimeHostBuildProject(options.project, [options.directory, options.enrollmentDirectory, options.repository]) }
  const result = await refreshAndComplete(options, async selection => {
    const { db, binding, trusted, path, attempt } = selection
    if (rollbackSlotId) {
      const retained = slotsSummary(db, binding, trusted, path, options.storeSha256).knownGood
      if (!retained || retained.id !== rollbackSlotId || retained.integrity !== 'recorded-bytes-match') throw new Error('Retained known-good integrity failed before rollback')
    }
    const row = candidateRows(db).find(item => item.id === resolvedCandidateId)
    if (!row || (isRollback ? row.phase === 'reserved' : row.phase !== 'prepared')) throw new Error('A complete owned candidate is required for host trial')
    const description = candidateDescription(selection), original = ownedDescription(db, row, trusted)
    const sequenceMatches = rollbackSlotId
      ? description.releaseSequence >= original.releaseSequence
      : original.releaseSequence === description.releaseSequence
    if (description.platform !== 'host-neutral-bench-v1' || original.sha256 !== description.sha256 || original.length !== description.length || original.sourceRevision !== description.sourceRevision || !sequenceMatches) throw new Error('Owned candidate is not the currently authorized host image')
    const candidatePath = join(path, 'candidates', row.id)
    if (candidateIntegrity(db, row.generation, candidatePath, original) !== 'recorded-bytes-match') throw new Error('Host trial candidate integrity failed')
    const image = regularFile(join(candidatePath, 'image.bin'), imageLimit)
    await selection.info.verify(Readable.from(image))
    if (databaseVersion(db) === 2) {
      db.transaction(() => upgradeFormat(db, 3))()
      checkSchema(db, formatSchema(3), 3)
    }
    const id = randomBytes(16).toString('hex'), bytes = Buffer.from(`${JSON.stringify(description)}\n`)
    db.query("INSERT INTO host_slots VALUES(?, ?, ?, ?, 'selected', ?, ?, NULL, NULL, NULL)").run(id, row.id, attempt, state(db, binding).generation, bytes, sha256(bytes))
    try {
      await options.onProgress?.(Object.freeze({ phase: 'slot-selected', ordinal: 0 }))
      const parent = join(path, 'host-slots')
      if (!readdirSync(path).includes('host-slots')) { mkdirSync(parent, { mode: 0o700 }); syncDirectory(path) }
      protectedDirectory(parent)
      const slotDirectory = join(parent, id)
      mkdirSync(slotDirectory, { mode: 0o700 }); syncDirectory(parent)
      let ordinal = 0
      const append = (kind: 'tx' | 'rx', data: Buffer) => {
        if (ordinal >= 256 || data.length < 1 || data.length > 160) throw new Error('Host trial input budget exceeded')
        const committed = ordinal
        db.query('INSERT INTO host_inputs VALUES(?, ?, ?, ?)').run(id, ordinal, kind, data)
        ordinal++
        return committed
      }
      const report = await observeRuntimeHostImage({ project: options.project, description, candidateImage: join(candidatePath, 'image.bin'), slotDirectory, protectedDirectories: [path, options.enrollmentDirectory, options.repository],
        async onReady() {
          await options.onProgress?.(Object.freeze({ phase: 'slot-image-written', ordinal: 0 }))
          db.transaction(() => {
            const changed = db.query("UPDATE host_slots SET phase = 'running' WHERE id = ? AND phase = 'selected'").run(id)
            if (changed.changes !== 1) throw new Error('Selected host slot changed before runtime launch')
            db.query('UPDATE host_roles SET installed_id = ? WHERE id = 1').run(id)
          })()
          await options.onProgress?.(Object.freeze({ phase: 'runtime-started', ordinal: 0 }))
        },
        async onRequest(line) { const seq = append('tx', Buffer.from(line)); await options.onProgress?.(Object.freeze({ phase: 'runtime-input-committed', ordinal: seq })) },
        async onStatus(status) { const seq = append('rx', Buffer.from(encodeRuntimeFrame(status))); await options.onProgress?.(Object.freeze({ phase: 'runtime-input-committed', ordinal: seq })) },
      })
      const clockStarted = performance.now(), completed = clockReading(selection.clock, state(db, binding).clock_floor_ms)
      db.transaction(() => {
        const changed = db.query('UPDATE host_slots SET checked_ms = ? WHERE id = ?').run(completed.time.getTime(), id)
        if (changed.changes !== 1) throw new Error('Host clock observation lost its owned slot')
        db.query('UPDATE store_state SET clock_floor_ms = ? WHERE id = 1').run(completed.time.getTime())
      })()
      await options.onProgress?.(Object.freeze({ phase: 'final-clock-committed', ordinal: 0 }))
      const elapsed = performance.now() - clockStarted
      if (elapsed > 1000) throw new Error('Host confirmation clock sample became stale')
      const active = activeMetadata(db, state(db, binding).generation)
      const reachable = reachableRoles(active)
      for (const metadata of active) {
        if (!reachable.has(metadata.role)) continue
        const expires = object(object(parseJsonText(checkedMetadataBytes(metadata).toString('utf8'), { rejectDuplicateKeys: true })).signed).expires
        if (typeof expires !== 'string' || !Number.isFinite(Date.parse(expires)) || completed.time.getTime() + Math.ceil(elapsed) >= Date.parse(expires)) throw new Error('Host trial metadata expired before confirmation')
      }
      const transcript = hostTranscript(db, id)
      const health: HostSlotHealth = { bootId: report.bootId, sessionId: report.sessionId, ticks: report.ticks, cleanProcessExit: true, transcriptItems: transcript.inputs.length, transcriptSha256: transcript.digest }
      if (health.transcriptItems !== 214) throw new Error('Host trial transcript is incomplete')
      verifyRuntimeHostTranscript(transcript.inputs, health)
      db.transaction(() => {
        const confirmed = db.query("UPDATE host_slots SET phase = 'confirmed', completed_ms = ?, health = ? WHERE id = ? AND phase = 'running'").run(completed.time.getTime(), Buffer.from(JSON.stringify(health)), id)
        if (confirmed.changes !== 1) throw new Error('Running host slot changed before confirmation')
        db.query('UPDATE host_roles SET good_id = ? WHERE id = 1').run(id)
        db.query('UPDATE store_state SET clock_floor_ms = ? WHERE id = 1').run(completed.time.getTime())
        const retired = db.query("UPDATE candidates SET phase = 'retired' WHERE id = ? AND phase = 'prepared'").run(row.id)
        if (retired.changes !== (isRollback ? (row.phase === 'prepared' ? 1 : 0) : 1)) throw new Error('Owned candidate reservation changed before confirmation')
      })()
      await options.onProgress?.(Object.freeze({ phase: 'runtime-confirmed', ordinal: 0 }))
      return slotsSummary(db, binding, trusted, path, options.storeSha256)
    }
    catch (error) {
      try { db.query("UPDATE host_slots SET phase = 'failed' WHERE id = ? AND phase IN ('selected', 'running')").run(id) }
      catch (persistence) { throw new AggregateError([error, persistence], 'Host trial failed and its failure state could not be recorded') }
      throw error
    }
  }, db => {
    if (hostRows(db).some(row => row.phase === 'selected' || row.phase === 'running')) throw new Error('Interrupted host trial requires explicit recovery')
    if (hostRows(db).length >= maximumSlots) throw new Error('Host slot history budget reached. Move the store to continue')
    if (isRollback) {
      if (databaseVersion(db) < 3) throw new Error('No retained known-good host image for rollback')
      const role = db.query<{ good_id: string | null }, []>('SELECT good_id FROM host_roles WHERE id = 1').get()
      const previous = hostRows(db).find(row => row.id === role?.good_id && row.phase === 'confirmed')
      if (!previous) throw new Error('No retained known-good host image for rollback')
      resolvedCandidateId = previous.candidate_id
      rollbackSlotId = previous.id
    }
  })
  return Object.freeze({ ...result.value, store: result.store })
}
