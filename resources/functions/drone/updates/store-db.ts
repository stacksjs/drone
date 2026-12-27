import { Database } from 'bun:sqlite'
import { randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { parseJsonText } from '@stacksjs/router/json'
import { inspectRuntimeTrust } from './enrollment'
import type { RuntimeTrustSummary } from './enrollment'
import { directory, imageLimit, metadataLimit, regularFile, safePath, sha256, syncDirectory, writeExclusive } from './files'
import { declaredKeys, object, validateMetadata } from './metadata'
import type { RuntimeFirmwareStage } from './staging'
import { verifyRuntimeHostTranscript } from './host-evidence'
import { timeAuthorityKey, verifyRuntimeTime } from './time'
import {
  applicationId, closingPages, formatSchema, formatSchemas, maximumAttempts, maximumCandidates,
  maximumDatabaseBytes, maximumGeneration, maximumPages, maximumSlots, schema, writerSchema,
} from './store-types'
import type {
  Attempt, Binding, CandidateRow, HostSlotHealth, HostSlotRow, InputRow, MetadataRow,
  ProgressObserver, RuntimeFirmwareCandidate, RuntimeFirmwareCandidates, RuntimeFirmwareSlots,
  RuntimeHostSlot, RuntimeStoreCarried, RuntimeStorePredecessor, RuntimeStoreSuccessor,
  RuntimeTrustStoreSummary, RuntimeUpdateAttemptSummary, State, StateFormat, StoreCarry,
  StoreReference, TrustReference,
} from './store-types'

const activeStores = new Set<string>()
const minimumRepairedClockFloorMs = Date.parse('2020-01-01T00:00:00Z')
function strictJson(bytes: Buffer | Uint8Array): unknown {
  return parseJsonText(Buffer.from(bytes).toString('utf8'), { rejectDuplicateKeys: true })
}

export function protectedFile(path: string, limit: number, allowEmpty = false) {
  const stat = lstatSync(path)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.uid !== process.getuid?.() || (stat.mode & 0o777) !== 0o600 || stat.size > limit || (!allowEmpty && stat.size === 0)) throw new Error('Invalid protected update-store file')
  return stat
}
export function protectedDirectory(path: string) {
  directory(dirname(path)); directory(path)
  if ((lstatSync(path).mode & 0o777) !== 0o700) throw new Error('Update-store directory must be private')
}
function configure(db: Database) {
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA page_size=4096;')
  db.exec(`PRAGMA max_page_count=${maximumPages}`)
  for (const [name, expected] of [['trusted_schema', 0], ['foreign_keys', 1], ['busy_timeout', 0], ['journal_mode', 'delete'], ['synchronous', 2], ['fullfsync', 1], ['page_size', 4096]] as const) {
    const result = db.query(`PRAGMA ${name}`).get() as Record<string, unknown> | null
    if (!result || Object.values(result)[0] !== expected) throw new Error('Required SQLite update-store configuration unavailable')
  }
  const pages = db.query<{ max_page_count: number }, []>('PRAGMA max_page_count').get()!.max_page_count
  if (pages < maximumPages || pages > maximumPages + closingPages) throw new Error('Required SQLite update-store configuration unavailable')
}
export function databaseVersion(db: Database) { return db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version }
export function checkSchema(db: Database, expected: string[], version = 1) {
  const definitions = db.query<{ sql: string }, []>('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL ORDER BY name').all().map(row => row.sql).sort()
  if (JSON.stringify(definitions) !== JSON.stringify([...expected].sort())) throw new Error('Unexpected update-store schema')
  const values = db.query<{ application_id: number }, []>('PRAGMA application_id').get()
  if (values?.application_id !== applicationId || databaseVersion(db) !== version || Object.values(db.query('PRAGMA quick_check').get() as Record<string, unknown>)[0] !== 'ok' || db.query('PRAGMA foreign_key_check').all().length) throw new Error('Invalid update-store database integrity or version')
}
/** Only call this inside a transaction. A format never goes down. */
export function upgradeFormat(db: Database, version: StateFormat) {
  for (let from = databaseVersion(db); from < version; from++) {
    for (const sql of formatSchemas[from]!) db.exec(sql)
    if (from === 2) db.exec('INSERT INTO host_roles VALUES(1, NULL, NULL)')
    db.exec(`PRAGMA user_version=${from + 1}`)
  }
}
export function checkCurrentSchema(db: Database) { checkSchema(db, formatSchema(databaseVersion(db)), databaseVersion(db)) }
function openDatabase(path: string, expectedSchema: string[], allowCandidates = false) {
  const before = protectedFile(path, path.endsWith('writer.sqlite') ? 1024 * 1024 : maximumDatabaseBytes)
  const db = new Database(path, { create: false, strict: true })
  try {
    const after = lstatSync(path)
    if (before.dev !== after.dev || before.ino !== after.ino) throw new Error('Update-store file replaced while opening')
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=0;')
    const version = databaseVersion(db)
    const format = allowCandidates && version >= 2 && version <= formatSchemas.length ? version : 1
    checkSchema(db, format === 1 ? expectedSchema : formatSchema(format), format)
    if (Object.values(db.query('PRAGMA journal_mode').get() as Record<string, unknown>)[0] !== 'delete') throw new Error('Unexpected update-store journal format')
    configure(db)
    return db
  }
  catch (error) { db.close(); throw error }
}
function createDatabase(path: string, statements: string[]) {
  writeExclusive(path, Buffer.alloc(0))
  const db = new Database(path, { create: false, strict: true })
  try {
    configure(db)
    db.exec(`PRAGMA application_id=${applicationId}; PRAGMA user_version=1;`)
    db.transaction(() => { for (const sql of statements) db.exec(sql) })()
    return db
  }
  catch (error) { db.close(); throw error }
}
function admitPredecessor(value: unknown): Readonly<RuntimeStorePredecessor> {
  const item = object(value), keys = ['storeId', 'storeSha256', 'enrollmentSha256', 'releaseFloor', 'clockFloorMs', 'unresolvedAttemptId']
  const id = (text: unknown, length: number) => typeof text === 'string' && text.length === length && /^[a-f0-9]+$/.test(text)
  if (Object.keys(item).length !== keys.length || !keys.every(key => Object.hasOwn(item, key)) || !id(item.storeId, 32) || !id(item.storeSha256, 64) || !id(item.enrollmentSha256, 64) || (item.unresolvedAttemptId !== null && !id(item.unresolvedAttemptId, 32)) || !Number.isSafeInteger(item.releaseFloor) || (item.releaseFloor as number) < 1 || !Number.isSafeInteger(item.clockFloorMs) || (item.clockFloorMs as number) < 0) throw new Error('Invalid replaced update-store record')
  return Object.freeze({ ...item } as unknown as RuntimeStorePredecessor)
}
function admitCarried(value: unknown): Readonly<RuntimeStoreCarried> {
  const item = object(value), keys = ['metadataRecords', 'attempts', 'candidates', 'hostSlots', 'sha256']
  if (Object.keys(item).length !== keys.length || !keys.every(key => Object.hasOwn(item, key)) || !keys.slice(0, 4).every(key => Number.isSafeInteger(item[key]) && (item[key] as number) >= 0) || typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)) throw new Error('Invalid carried update-store record')
  return Object.freeze({ ...item } as unknown as RuntimeStoreCarried)
}
function admitBinding(bytes: Buffer, trusted: Readonly<RuntimeTrustSummary>): Binding {
  const item = object(strictJson(bytes))
  const signed = item.schema === 'drone-runtime-store-v4', moved = signed ? Object.hasOwn(item, 'carried') : item.schema === 'drone-runtime-store-v3', repaired = signed && moved && Object.hasOwn(item, 'clockRepair')
  const replacement = moved || (signed ? Object.hasOwn(item, 'predecessor') : item.schema === 'drone-runtime-store-v2')
  const keys = ['schema', 'storeId', 'enrollmentId', 'enrollmentSha256', ...signed ? ['timeAuthority'] : [], ...replacement ? ['predecessor'] : [], ...moved ? ['carried'] : [], ...repaired ? ['clockRepair'] : []]
  if (Object.keys(item).length !== keys.length || !keys.every(key => Object.hasOwn(item, key)) || (!signed && !replacement && item.schema !== 'drone-runtime-store-v1') || typeof item.storeId !== 'string' || !/^[a-f0-9]{32}$/.test(item.storeId) || item.enrollmentId !== trusted.enrollmentId || item.enrollmentSha256 !== trusted.enrollmentSha256) throw new Error('Update-store binding does not match enrollment')
  const binding = { ...item, ...signed ? { timeAuthority: timeAuthorityKey(item.timeAuthority) } : {}, ...replacement ? { predecessor: admitPredecessor(item.predecessor) } : {}, ...moved ? { carried: admitCarried(item.carried) } : {} } as unknown as Binding
  clockRepair(binding)
  return binding
}
/** Verify a floor repair again on every open. The repaired floor is the earliest time the statement allows. */
function clockRepair(binding: Binding): RuntimeTrustStoreSummary['clockRepair'] {
  if (!binding.clockRepair) return null
  const { request, statement } = object(binding.clockRepair), { storeId, clockFloorMs } = binding.predecessor!
  if (typeof request !== 'string' || typeof statement !== 'string' || Object.keys(binding.clockRepair).length !== 2) throw new Error('Invalid clock floor repair')
  const { timeMs, uncertaintyMs } = verifyRuntimeTime({ authority: binding.timeAuthority!, storeId, request, statement })
  if (timeMs + uncertaintyMs >= clockFloorMs) throw new Error('Clock floor repair does not prove that the old floor was ahead')
  const floorMs = timeMs - uncertaintyMs
  if (floorMs < minimumRepairedClockFloorMs) throw new Error('Clock floor repair cannot lower the floor below minimum epoch')
  return Object.freeze({ replacedFloorMs: clockFloorMs, floorMs, timeMs, uncertaintyMs })
}
function initialClockFloor(binding: Binding) { return clockRepair(binding)?.floorMs ?? binding.predecessor?.clockFloorMs ?? 0 }
export function state(db: Database, binding: Binding) {
  const rows = db.query<State, []>('SELECT store_id, enrollment_sha256, generation, release_floor, clock_floor_ms FROM store_state').all()
  if (rows.length !== 1 || rows[0]!.store_id !== binding.storeId || rows[0]!.enrollment_sha256 !== binding.enrollmentSha256) throw new Error('Invalid update-store identity')
  return rows[0]!
}
export function reachableRoles(rows: MetadataRow[]): Set<string> {
  const byRole = new Map(rows.map(row => [row.role, row]))
  const active = new Set(['root', 'timestamp', 'snapshot', 'targets'])
  const queue = ['targets']
  while (queue.length) {
    const role = queue.shift()!
    const row = byRole.get(role)
    if (!row) continue
    const signed = object(object(strictJson(checkedMetadataBytes(row))).signed)
    const delegations = signed.delegations ? object(signed.delegations) : null
    const roles = delegations && Array.isArray(delegations.roles) ? delegations.roles : []
    for (const item of roles) {
      const name = object(item).name
      if (typeof name === 'string' && !active.has(name)) { active.add(name); queue.push(name) }
    }
  }
  return active
}
export function activeMetadata(db: Database, generation: number) {
  const root = db.query<MetadataRow, [number]>("SELECT * FROM metadata WHERE role = 'root' AND generation <= ? ORDER BY generation DESC LIMIT 1").get(generation)
  if (!root) throw new Error('Missing protected root')
  const rows = db.query<MetadataRow, [number, number]>("SELECT * FROM metadata WHERE generation IN (SELECT max(generation) FROM metadata WHERE generation <= ? AND (role NOT IN ('timestamp', 'snapshot') OR epoch = ?) GROUP BY role) ORDER BY role").all(generation, root.epoch)
  const reachable = reachableRoles(rows)
  return rows.filter(row => reachable.has(row.role))
}
export function checkedMetadataBytes(row: MetadataRow) {
  const bytes = Buffer.from(row.bytes)
  validateMetadata(bytes)
  const signed = object(object(strictJson(bytes)).signed)
  const kind = ['root', 'timestamp', 'snapshot'].includes(row.role) ? row.role : 'targets'
  if (!/^[a-z0-9][a-z0-9._-]{0,179}$/.test(row.role) || sha256(bytes) !== row.sha256 || signed.version !== row.version || signed._type !== kind) throw new Error('Protected metadata integrity mismatch')
  return bytes
}
function ownAttempts(db: Database, column = 'id') { return databaseVersion(db) >= 6 ? `AND ${column} NOT IN (SELECT id FROM carried_attempts)` : '' }
export function activeAttempts(db: Database) {
  const retained = databaseVersion(db) >= 4 ? 'AND id NOT IN (SELECT previous_attempt_id FROM maintenance_handoffs)' : ''
  return db.query<Attempt, []>(`SELECT * FROM attempts WHERE phase IN ('pending', 'maintenance') ${retained} ${ownAttempts(db)} ORDER BY rowid`).all()
}
function attemptObservation(db: Database, row: Attempt): Readonly<RuntimeUpdateAttemptSummary> {
  const inputs = db.query<InputRow, [string]>('SELECT * FROM inputs WHERE attempt_id = ? ORDER BY ordinal').all(row.id)
  if (inputs.length > 64 || inputs.some((input, index) => input.ordinal !== index || (input.status === 200 ? !input.bytes || sha256(input.bytes) !== input.sha256 : input.bytes !== null || input.sha256 !== null))) throw new Error('Invalid retained update input history')
  for (const input of inputs) safePath(input.path)
  const metadata = db.query<MetadataRow, [string]>('SELECT * FROM metadata WHERE attempt_id = ? ORDER BY ordinal').all(row.id)
  if (metadata.length > 64 || metadata.some((item, index) => item.ordinal !== index)) throw new Error('Invalid retained metadata observation history')
  for (const item of metadata) checkedMetadataBytes(item)
  const digest = sha256(Buffer.from(JSON.stringify(inputs.map(input => [input.ordinal, input.path, input.status, input.sha256]))))
  return Object.freeze({ id: row.id, phase: row.phase, clockSource: row.clock_source, startedMs: row.started_ms, inputRecords: inputs.length, inputSha256: digest, metadataRecords: metadata.length })
}
function maintenanceHandoffs(db: Database): RuntimeTrustStoreSummary['maintenanceHandoffs'] {
  if (databaseVersion(db) < 4) return Object.freeze([])
  const attempts = db.query<Attempt & { position: number }, []>('SELECT rowid AS position, * FROM attempts').all()
  if (attempts.length > maximumAttempts) throw new Error('Update attempt history budget exceeded')
  const index = new Map(attempts.map(row => [row.id, row]))
  const rows = db.query<{ previous_attempt_id: string, next_attempt_id: string, generation: number }, []>('SELECT * FROM maintenance_handoffs ORDER BY rowid').all()
  if (rows.length > 255) throw new Error('Maintenance handoff history budget exceeded')
  return Object.freeze(rows.map(row => {
    const previous = index.get(row.previous_attempt_id), next = index.get(row.next_attempt_id)
    if (!previous || !next || !['pending', 'maintenance'].includes(previous.phase) || previous.position >= next.position || previous.started_ms > next.started_ms || row.generation !== next.base_generation || row.generation < previous.base_generation) throw new Error('Invalid retained maintenance handoff')
    const preceding = db.query<{ generation: number }, [number]>('SELECT coalesce(max(m.generation), 0) AS generation FROM metadata m LEFT JOIN attempts a ON a.id = m.attempt_id WHERE m.attempt_id IS NULL OR a.rowid < ?').get(next.position)!
    if (row.generation !== preceding.generation) throw new Error('Maintenance handoff skipped committed metadata history')
    return Object.freeze({ previousAttempt: attemptObservation(db, previous), nextAttemptId: next.id, generation: row.generation })
  }))
}
export function closedBy(db: Database): Readonly<RuntimeStoreSuccessor> | null {
  if (databaseVersion(db) < 5) return null
  const rows = db.query<{ store_id: string, store_sha256: string, enrollment_sha256: string }, []>('SELECT store_id, store_sha256, enrollment_sha256 FROM successor').all()
  if (rows.length === 0 && databaseVersion(db) >= 6) return null
  if (rows.length !== 1) throw new Error('Closed update store does not name its replacement')
  return Object.freeze({ storeId: rows[0]!.store_id, storeSha256: rows[0]!.store_sha256, enrollmentSha256: rows[0]!.enrollment_sha256 })
}
function carriedRecords(db: Database): RuntimeStoreCarried {
  const metadata = db.query<MetadataRow, []>('SELECT * FROM metadata WHERE attempt_id IS NULL ORDER BY generation').all()
  const attempts = db.query<Attempt, []>('SELECT * FROM attempts WHERE id IN (SELECT id FROM carried_attempts) ORDER BY rowid').all()
  const candidates = db.query<CandidateRow, []>('SELECT * FROM candidates WHERE attempt_id IN (SELECT id FROM carried_attempts) ORDER BY rowid').all()
  const slots = db.query<HostSlotRow, []>('SELECT * FROM host_slots WHERE attempt_id IN (SELECT id FROM carried_attempts) ORDER BY rowid').all()
  const record = {
    metadata: metadata.map(row => [row.generation, row.ordinal, row.role, row.version, row.epoch, sha256(row.bytes)]),
    attempts: attempts.map(row => [row.id, row.base_generation, row.started_ms, row.clock_source, row.phase, row.accepted_release]),
    candidates: candidates.map(row => [row.id, row.attempt_id, row.generation, sha256(row.description)]),
    slots: slots.map(row => [row.id, row.candidate_id, row.attempt_id, row.generation, row.phase, sha256(row.description), row.checked_ms, row.completed_ms, row.health && sha256(row.health), hostTranscript(db, row.id).digest]),
  }
  return { metadataRecords: metadata.length, attempts: attempts.length, candidates: candidates.length, hostSlots: slots.length, sha256: sha256(Buffer.from(JSON.stringify(record))) }
}
function checkCarried(db: Database, binding: Binding) {
  if ((databaseVersion(db) >= 6) !== (binding.carried !== undefined)) throw new Error('Update-store format does not match its carried history')
  if (binding.carried ? JSON.stringify(carriedRecords(db)) !== JSON.stringify(binding.carried) : db.query<{ count: number }, []>('SELECT count(*) AS count FROM metadata WHERE attempt_id IS NULL').get()!.count !== 1) throw new Error('Carried update-store history does not match its pin')
}
function capacity(db: Database, counts: { attempts: number, metadata: number }): RuntimeTrustStoreSummary['capacity'] {
  const count = (table: string, from: number) => databaseVersion(db) < from ? 0 : db.query<{ count: number }, []>(`SELECT count(*) AS count FROM ${table}`).get()!.count
  const pages = db.query<{ pages: number }, []>('SELECT (SELECT page_count FROM pragma_page_count) - (SELECT freelist_count FROM pragma_freelist_count) AS pages').get()!.pages
  const entry = (used: number, limit: number) => Object.freeze({ used, limit })
  return Object.freeze({ attempts: entry(counts.attempts, maximumAttempts), metadata: entry(counts.metadata, maximumGeneration + 1), candidates: entry(count('candidates', 2), maximumCandidates), hostSlots: entry(count('host_slots', 3), maximumSlots), databasePages: entry(pages, maximumPages) })
}
export function summary(db: Database, binding: Binding, storeSha256: string): Readonly<RuntimeTrustStoreSummary> {
  const current = state(db, binding), metadata = activeMetadata(db, current.generation)
  const anchor = db.query<MetadataRow, []>('SELECT * FROM metadata WHERE generation = 0').get()
  if (!anchor || anchor.role !== 'root' || anchor.attempt_id !== null) throw new Error('Missing initial update-store anchor')
  for (const row of [anchor, ...metadata]) checkedMetadataBytes(row)
  const counts = db.query<{ attempts: number, metadata: number, inputs: number }, []>('SELECT (SELECT count(*) FROM attempts) AS attempts, (SELECT count(*) FROM metadata) AS metadata, (SELECT count(*) FROM inputs) AS inputs').get()!
  if (counts.attempts > maximumAttempts || counts.metadata !== current.generation + 1 || counts.metadata > maximumGeneration + 1 || counts.inputs > 16384) throw new Error('Update-store history budget exceeded or metadata history is incomplete')
  const handoffs = maintenanceHandoffs(db)
  checkCarried(db, binding)
  const started = `coalesce((SELECT max(started_ms) FROM attempts WHERE true ${ownAttempts(db)}), 0)`
  const clockQuery = databaseVersion(db) >= 3 ? `max(${started}, coalesce((SELECT max(checked_ms) FROM host_slots WHERE true ${ownAttempts(db, 'attempt_id')}), 0))` : started
  const predecessor = binding.predecessor ?? null
  const floors = db.query<{ clock: number, release: number, generation: number }, []>(`SELECT ${clockQuery} AS clock, coalesce((SELECT max(accepted_release) FROM attempts), 0) AS release, (SELECT max(generation) FROM metadata) AS generation`).get()!
  const attempt = db.query<Attempt, []>(`SELECT * FROM attempts WHERE true ${ownAttempts(db)} ORDER BY rowid DESC LIMIT 1`).get()
  const unresolved = activeAttempts(db)
  if (current.clock_floor_ms !== Math.max(floors.clock, initialClockFloor(binding)) || current.release_floor < Math.max(floors.release, predecessor?.releaseFloor ?? 0) || current.generation !== floors.generation || unresolved.length > 1 || (unresolved.length === 1 && unresolved[0]!.id !== attempt?.id)) throw new Error('Inconsistent update-store floors or attempts')
  return Object.freeze({ schema: 'drone-runtime-store-status-v1', storeId: binding.storeId, storeSha256, enrollmentSha256: binding.enrollmentSha256, generation: current.generation, epoch: metadata.find(row => row.role === 'root')!.epoch, releaseFloor: current.release_floor, clockFloorMs: current.clock_floor_ms, retainedMetadataRecords: counts.metadata, metadata: Object.freeze(metadata.map(row => Object.freeze({ role: row.role, version: row.version, sha256: row.sha256 }))), attempt: attempt ? attemptObservation(db, attempt) : null, maintenanceHandoffs: handoffs, predecessor, carried: binding.carried ?? null, timeAuthority: binding.timeAuthority ?? null, clockRepair: clockRepair(binding), capacity: capacity(db, counts), successor: closedBy(db), physicalDeploymentAllowed: false })
}

export function candidateRows(db: Database) {
  if (databaseVersion(db) === 1) return []
  const rows = db.query<CandidateRow, []>('SELECT * FROM candidates ORDER BY rowid LIMIT 129').all()
  if (rows.length > maximumCandidates) throw new Error('Candidate history budget exceeded')
  return rows
}
export function ownedDescription(db: Database, row: CandidateRow, trusted: Readonly<RuntimeTrustSummary>): Readonly<RuntimeFirmwareStage> {
  const bytes = Buffer.from(row.description)
  if (!/^[a-f0-9]{32}$/.test(row.id) || sha256(bytes) !== row.sha256) throw new Error('Invalid owned candidate record')
  const value = object(strictJson(bytes))
  const keys = ['schema', 'target', 'platform', 'trustedRootSha256', 'rootVersion', 'releaseSequence', 'protocolVersion', 'sourceRevision', 'signerDeclaredProfile', 'length', 'sha256', 'trustStatePersisted', 'physicalDeploymentAllowed']
  const root = activeMetadata(db, row.generation).find(item => item.role === 'root')!
  checkedMetadataBytes(root)
  const attempt = db.query<Attempt, [string]>('SELECT * FROM attempts WHERE id = ?').get(row.attempt_id)
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key)) || value.schema !== 'drone-runtime-stage-v1' || value.target !== trusted.policy.target || value.platform !== trusted.policy.platform || value.trustedRootSha256 !== root.sha256 || value.rootVersion !== root.version || !Number.isSafeInteger(value.releaseSequence) || (value.releaseSequence as number) < trusted.policy.minimumReleaseSequence || value.protocolVersion !== 1 || typeof value.sourceRevision !== 'string' || !/^[a-f0-9]{40}$/.test(value.sourceRevision) || value.signerDeclaredProfile !== 'neutral-bench' || !Number.isSafeInteger(value.length) || (value.length as number) < 1 || (value.length as number) > imageLimit || typeof value.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(value.sha256) || value.trustStatePersisted !== false || value.physicalDeploymentAllowed !== false || !attempt || attempt.accepted_release !== value.releaseSequence || row.generation < attempt.base_generation) throw new Error('Owned candidate does not match protected selection')
  return Object.freeze(value as unknown as RuntimeFirmwareStage)
}
export function candidateIntegrity(db: Database, generation: number, path: string, description: Readonly<RuntimeFirmwareStage>): RuntimeFirmwareCandidate['integrity'] {
  try {
    protectedDirectory(path)
    const rows = activeMetadata(db, generation), root = rows.find(row => row.role === 'root')!
    const rootBytes = checkedMetadataBytes(root), consistent = object(object(strictJson(rootBytes)).signed).consistent_snapshot === true
    const imagePath = consistent ? description.target.replace(/([^/]+)$/, `${description.sha256}.$1`) : description.target
    const expected = new Map<string, Buffer>([['trust-root.json', rootBytes], ['stage.json', Buffer.from(`${JSON.stringify(description, null, 2)}\n`)]])
    for (const row of rows) {
      if (row.role !== 'root') expected.set(`repository/metadata/${row.role === 'timestamp' || !consistent ? '' : `${row.version}.`}${row.role}.json`, checkedMetadataBytes(row))
    }
    const imageFiles = new Set(['image.bin', `repository/targets/${imagePath}`])
    const directories = new Set<string>()
    for (const name of [...expected.keys(), ...imageFiles]) {
      for (let parent = dirname(name); parent !== '.'; parent = dirname(parent)) directories.add(parent)
    }
    const seen = new Set<string>()
    let mismatch = false
    const visit = (relative: string): boolean => {
      const base = relative ? join(path, relative) : path
      protectedDirectory(base)
      const names = readdirSync(base)
      if (names.length > 64) { mismatch = true; return false }
      for (const name of names) {
        const child = relative ? `${relative}/${name}` : name
        if (directories.has(child)) {
          if (!visit(child)) return false
          continue
        }
        const address = join(path, child)
        if (imageFiles.has(child)) {
          protectedFile(address, imageLimit)
          const bytes = regularFile(address, imageLimit)
          if (bytes.length !== description.length || sha256(bytes) !== description.sha256) { mismatch = true; return false }
          seen.add(child)
          continue
        }
        const bytes = expected.get(child)
        if (!bytes) { mismatch = true; return false }
        protectedFile(address, metadataLimit)
        if (!regularFile(address, Math.max(bytes.length, 1)).equals(bytes)) { mismatch = true; return false }
        seen.add(child)
      }
      return true
    }
    if (!visit('') || mismatch) return 'mismatch'
    if (seen.size !== expected.size + imageFiles.size) return 'unavailable'
    return 'recorded-bytes-match'
  }
  catch { return 'unavailable' }
}
export function candidatesSummary(db: Database, binding: Binding, trusted: Readonly<RuntimeTrustSummary>, path: string, storeSha256: string): Readonly<RuntimeFirmwareCandidates> {
  const rows = candidateRows(db), active = rows.filter(row => row.phase !== 'retired')
  if (active.length > 1) throw new Error('Multiple active candidate records')
  let candidate: Readonly<RuntimeFirmwareCandidate> | null = null
  const history: Array<Readonly<Omit<RuntimeFirmwareCandidate, 'integrity' | 'currentTrustValidated'>>> = []
  for (const row of rows) {
    const description = ownedDescription(db, row, trusted)
    const directory = join(path, 'candidates', row.id)
    const recorded = Object.freeze({ id: row.id, attemptId: row.attempt_id, generation: row.generation, phase: row.phase, directory, description })
    history.push(recorded)
    if (row === active[0]) {
      candidate = Object.freeze({ ...recorded, integrity: row.phase === 'reserved' ? 'incomplete' : candidateIntegrity(db, row.generation, directory, description), currentTrustValidated: false })
    }
  }
  return Object.freeze({ schema: 'drone-runtime-candidates-v1', stateFormat: databaseVersion(db) as StateFormat, store: summary(db, binding, storeSha256), retainedCandidates: rows.length, history: Object.freeze(history), candidate, physicalDeploymentAllowed: false })
}

export function hostRows(db: Database) {
  if (databaseVersion(db) < 3) return []
  const rows = db.query<HostSlotRow, []>('SELECT * FROM host_slots ORDER BY rowid LIMIT 129').all()
  if (rows.length > maximumSlots) throw new Error('Host slot history budget exceeded')
  return rows
}
export function hostTranscript(db: Database, id: string) {
  const inputs = db.query<{ ordinal: number, kind: 'tx' | 'rx', bytes: Uint8Array }, [string]>('SELECT ordinal, kind, bytes FROM host_inputs WHERE slot_id = ? ORDER BY ordinal LIMIT 257').all(id)
  if (inputs.length > 256 || inputs.some((item, index) => item.ordinal !== index || item.kind !== (index % 2 ? 'rx' : 'tx') || (item.kind === 'rx' && item.bytes.length !== 64))) throw new Error('Invalid host health input history')
  return { inputs, digest: sha256(Buffer.from(JSON.stringify(inputs.map(item => ({ kind: item.kind, hex: Buffer.from(item.bytes).toString('hex') }))))) }
}
function slotHealth(db: Database, row: HostSlotRow): Readonly<HostSlotHealth> | null {
  const attempt = db.query<Attempt, [string]>('SELECT * FROM attempts WHERE id = ?').get(row.attempt_id)
  if (!attempt || (row.checked_ms !== null && row.checked_ms < attempt.started_ms)) throw new Error('Invalid retained host clock observation')
  if (row.phase !== 'confirmed') {
    if (row.health !== null || row.completed_ms !== null) throw new Error('Incomplete host slot has a health confirmation')
    hostTranscript(db, row.id)
    return null
  }
  if (!row.health || row.completed_ms === null || row.checked_ms !== row.completed_ms) throw new Error('Confirmed host slot lacks health or clock evidence')
  const value = object(strictJson(row.health))
  const keys = ['bootId', 'sessionId', 'ticks', 'cleanProcessExit', 'transcriptItems', 'transcriptSha256']
  const transcript = hostTranscript(db, row.id)
  if (Object.keys(value).length !== keys.length || !keys.every(key => Object.hasOwn(value, key))
    || ![value.bootId, value.sessionId].every(id => typeof id === 'string' && /^[1-9][0-9]{0,19}$/.test(id) && BigInt(id) <= 0xFFFFFFFFFFFFFFFFn)
    || value.ticks !== 100 || value.cleanProcessExit !== true || value.transcriptItems !== 214 || transcript.inputs.length !== value.transcriptItems || value.transcriptSha256 !== transcript.digest) throw new Error('Invalid retained host health confirmation')
  verifyRuntimeHostTranscript(transcript.inputs, { bootId: value.bootId as string, sessionId: value.sessionId as string })
  return Object.freeze(value as unknown as HostSlotHealth)
}
export function slotsSummary(db: Database, binding: Binding, trusted: Readonly<RuntimeTrustSummary>, path: string, storeSha256: string, options: { checkSlotImages?: boolean } = {}): Readonly<RuntimeFirmwareSlots> {
  const rows = hostRows(db), slots = new Map<string, Readonly<RuntimeHostSlot>>()
  const candidatesById = new Map(candidateRows(db).map(item => [item.id, item]))
  const checkSlotImages = options.checkSlotImages !== false
  for (const row of rows) {
    const description = ownedDescription(db, { ...row, phase: 'prepared' }, trusted)
    const candidate = candidatesById.get(row.candidate_id)
    if (!candidate) throw new Error('Host slot candidate is missing')
    const original = ownedDescription(db, candidate, trusted)
    if (description.platform !== 'host-neutral-bench-v1' || original.sha256 !== description.sha256 || original.length !== description.length || original.sourceRevision !== description.sourceRevision || original.releaseSequence !== description.releaseSequence) throw new Error('Host slot does not match its owned candidate')
    let integrity: RuntimeHostSlot['integrity'] = 'unavailable'
    if (checkSlotImages) {
      try {
        const directory = join(path, 'host-slots', row.id), file = join(directory, 'image.bin')
        protectedDirectory(directory)
        if (readdirSync(directory).length !== 1) integrity = 'mismatch'
        else {
          const stat = protectedFile(file, imageLimit)
          const image = regularFile(file, imageLimit)
          integrity = stat.size === description.length && image.length === description.length && sha256(image) === description.sha256 ? 'recorded-bytes-match' : 'mismatch'
        }
      }
      catch { integrity = 'unavailable' }
    }
    slots.set(row.id, Object.freeze({ id: row.id, candidateId: row.candidate_id, phase: row.phase, clockCheckedMs: row.checked_ms, confirmedClockMs: row.completed_ms, description, health: slotHealth(db, row), integrity, currentTrustValidated: false }))
  }
  let installed: Readonly<RuntimeHostSlot> | null = null, knownGood: Readonly<RuntimeHostSlot> | null = null
  if (databaseVersion(db) >= 3) {
    const roles = db.query<{ id: number, installed_id: string | null, good_id: string | null }, []>('SELECT * FROM host_roles').all()
    if (roles.length !== 1 || roles[0]!.id !== 1) throw new Error('Invalid host slot roles')
    const role = roles[0]!
    installed = role.installed_id ? slots.get(role.installed_id) ?? null : null
    knownGood = role.good_id ? slots.get(role.good_id) ?? null : null
    if ((role.installed_id && !installed) || (role.good_id && (!knownGood || knownGood.phase !== 'confirmed')) || installed?.phase === 'selected') throw new Error('Invalid installed or known-good host role')
  }
  return Object.freeze({ schema: 'drone-runtime-host-slots-v1', stateFormat: databaseVersion(db) as StateFormat, store: summary(db, binding, storeSha256), installed, knownGood, trial: rows.length ? slots.get(rows.at(-1)!.id)! : null, retainedSlots: rows.length, physicalDeploymentAllowed: false })
}

export async function withStore<T>(options: StoreReference, operation: (db: Database, binding: Binding, trusted: Readonly<RuntimeTrustSummary>, path: string) => T | Promise<T>): Promise<T> {
  const trusted = inspectRuntimeTrust({ directory: options.enrollmentDirectory, enrollmentSha256: options.enrollmentSha256 })
  const path = resolve(options.directory)
  protectedDirectory(path)
  if (typeof options.storeSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(options.storeSha256)) throw new Error('Independent update-store pin required')
  protectedFile(join(path, 'store.json'), 16384)
  const bytes = regularFile(join(path, 'store.json'), 16384)
  if (sha256(bytes) !== options.storeSha256) throw new Error('Update-store pin mismatch')
  const binding = admitBinding(bytes, trusted), key = realpathSync(path)
  if (activeStores.has(key)) throw new Error('Update-store writer already active')
  activeStores.add(key)
  let writer: Database | undefined, db: Database | undefined
  try {
    writer = openDatabase(join(path, 'writer.sqlite'), [writerSchema])
    writer.exec('BEGIN IMMEDIATE')
    const owner = writer.query<{ store_id: string }, []>('SELECT store_id FROM writer').all()
    if (owner.length !== 1 || owner[0]!.store_id !== binding.storeId) throw new Error('Invalid update-store writer identity')
    const entries = readdirSync(path)
    for (const name of entries) {
      if (!['store.json', 'writer.sqlite', 'state.sqlite', 'writer.sqlite-journal', 'state.sqlite-journal', 'candidates', 'host-slots'].includes(name)) throw new Error('Unexpected update-store entry')
      if (name.endsWith('-journal')) protectedFile(join(path, name), maximumDatabaseBytes, true)
    }
    db = openDatabase(join(path, 'state.sqlite'), schema, true)
    if (entries.includes('candidates')) {
      if (databaseVersion(db) < 2) throw new Error('Candidate files require an owned format2 or later store')
      protectedDirectory(join(path, 'candidates'))
    }
    const initial = db.query<MetadataRow, []>('SELECT * FROM metadata WHERE generation = 0').get()
    if (initial?.sha256 !== trusted.policy.trustedRootSha256 || initial.version !== trusted.rootVersion || state(db, binding).release_floor < trusted.policy.minimumReleaseSequence) throw new Error('Update-store anchor or floor mismatch')
    summary(db, binding, options.storeSha256)
    for (const row of candidateRows(db)) ownedDescription(db, row, trusted)
    if (entries.includes('host-slots')) {
      if (databaseVersion(db) < 3) throw new Error('Host slot files require an owned format3 or later store')
      protectedDirectory(join(path, 'host-slots'))
    }
    if (databaseVersion(db) >= 3) slotsSummary(db, binding, trusted, path, options.storeSha256, { checkSlotImages: false })
    return await operation(db, binding, trusted, path)
  }
  finally {
    try { db?.close() }
    finally {
      try { if (writer?.inTransaction) writer.exec('ROLLBACK') }
      finally { try { writer?.close() } finally { activeStores.delete(key) } }
    }
  }
}

/** Every change goes through here. A replaced store keeps its history but can never act again. */
export function withOpenStore<T>(options: StoreReference, operation: (db: Database, binding: Binding, trusted: Readonly<RuntimeTrustSummary>, path: string) => T | Promise<T>): Promise<T> {
  return withStore(options, (db, binding, trusted, path) => {
    if (closedBy(db)) throw new Error('This update store was replaced and is closed')
    return operation(db, binding, trusted, path)
  })
}

export async function initializeStore(options: TrustReference & { output: string }, trusted: Readonly<RuntimeTrustSummary>, origin: Pick<Binding, 'timeAuthority' | 'predecessor' | 'clockRepair'>, carry?: StoreCarry) {
  const { predecessor, timeAuthority } = origin
  if (timeAuthority !== undefined) timeAuthorityKey(timeAuthority)
  const output = resolve(options.output)
  directory(dirname(output)); mkdirSync(output, { mode: 0o700 })
  try {
    const identity = { storeId: randomBytes(16).toString('hex'), enrollmentId: trusted.enrollmentId, enrollmentSha256: trusted.enrollmentSha256 }
    const shape = timeAuthority ? 'v4' : carry ? 'v3' : predecessor ? 'v2' : 'v1'
    let binding: Binding = { schema: `drone-runtime-store-${shape}`, ...identity, ...timeAuthority ? { timeAuthority } : {}, ...predecessor ? { predecessor } : {} }
    const writer = createDatabase(join(output, 'writer.sqlite'), [writerSchema])
    try { writer.query('INSERT INTO writer VALUES(1, ?)').run(identity.storeId) }
    finally { writer.close() }
    const db = createDatabase(join(output, 'state.sqlite'), schema)
    try {
      const root = regularFile(join(options.enrollmentDirectory, 'root.json'), metadataLimit)
      if (sha256(root) !== trusted.policy.trustedRootSha256) throw new Error('Enrolled root changed during store initialization')
      db.transaction(() => {
        db.query("INSERT INTO metadata VALUES(0, NULL, 0, 'root', ?, 0, ?, ?)").run(trusted.rootVersion, root, sha256(root))
        db.query('INSERT INTO store_state VALUES(1, ?, ?, 0, ?, ?)').run(identity.storeId, identity.enrollmentSha256, Math.max(trusted.policy.minimumReleaseSequence, predecessor?.releaseFloor ?? 1), initialClockFloor({ ...binding, clockRepair: origin.clockRepair }))
        carry?.records(db)
      })()
      if (carry) {
        checkCurrentSchema(db)
        carry.files(db, output)
        binding = { ...binding, carried: carriedRecords(db), ...origin.clockRepair ? { clockRepair: origin.clockRepair } : {} }
      }
    }
    finally { db.close() }
    syncDirectory(output)
    const bytes = Buffer.from(`${JSON.stringify(binding)}\n`), storeSha256 = sha256(bytes)
    writeExclusive(join(output, 'store.json'), bytes); syncDirectory(output); syncDirectory(dirname(output))
    return await withStore({ ...options, directory: output, storeSha256 }, (openedDb, openedBinding) => summary(openedDb, openedBinding, storeSha256))
  }
  catch (error) {
    try { rmSync(output, { recursive: true, force: true }) }
    catch { /* preserve original error */ }
    throw error
  }
}

export function acknowledgedUnresolved(db: Database, id: string | undefined): string | null {
  const unresolved = activeAttempts(db)[0]
  if (unresolved?.phase === 'pending') throw new Error('Recover the pending update attempt before closing its store')
  if ((unresolved?.id ?? undefined) !== id) throw new Error('Exact unresolved update attempt required to close its store')
  return unresolved?.id ?? null
}

export async function closeStore(db: Database, created: Readonly<RuntimeTrustStoreSummary>, onProgress?: ProgressObserver) {
  await onProgress?.(Object.freeze({ phase: 'replacement-created', ordinal: 0 }))
  db.exec(`PRAGMA max_page_count=${maximumPages + closingPages}`)
  db.transaction(() => {
    upgradeFormat(db, 5)
    db.query('INSERT INTO successor VALUES(1, ?, ?, ?)').run(created.storeId, created.storeSha256, created.enrollmentSha256)
  })()
  checkCurrentSchema(db)
  if (closedBy(db)?.storeSha256 !== created.storeSha256) throw new Error('Replaced update store did not close')
  await onProgress?.(Object.freeze({ phase: 'predecessor-closed', ordinal: 0 }))
}

export function carriedGenerations(db: Database, views: number[]) {
  const kept = new Set(db.query<{ generation: number }, []>("SELECT generation FROM metadata WHERE role = 'root'").all().map(row => row.generation))
  for (const view of new Set(views)) for (const row of activeMetadata(db, view)) kept.add(row.generation)
  const keys = new Set<string>()
  const declared = (generation: number) => declaredKeys(checkedMetadataBytes(db.query<MetadataRow, [number]>('SELECT * FROM metadata WHERE generation = ?').get(generation)!))
  for (const generation of kept) for (const key of declared(generation)) keys.add(key)
  for (const { generation } of db.query<{ generation: number }, []>("SELECT generation FROM metadata WHERE role NOT IN ('root', 'timestamp', 'snapshot') ORDER BY generation").all()) {
    const found = [...declared(generation)].filter(key => !keys.has(key))
    if (!found.length) continue
    kept.add(generation)
    for (const key of found) keys.add(key)
  }
  return [...kept].sort((a, b) => a - b)
}

export function copyProtectedTree(from: string, to: string, depth = 0, budget = { entries: 0 }) {
  if (depth > 8) throw new Error('Protected tree nesting depth exceeded')
  protectedDirectory(from)
  mkdirSync(to, { mode: 0o700 })
  for (const name of readdirSync(from)) {
    if (++budget.entries > 512) throw new Error('Protected tree entry budget exceeded')
    const sourcePath = join(from, name)
    const stat = lstatSync(sourcePath)
    if (stat.isSymbolicLink()) throw new Error('Protected tree cannot contain symbolic links')
    if (stat.isDirectory()) copyProtectedTree(sourcePath, join(to, name), depth + 1, budget)
    else if (stat.isFile()) writeExclusive(join(to, name), regularFile(sourcePath, imageLimit))
    else throw new Error('Protected tree contains unsupported special file')
  }
}
