import type { Database } from 'bun:sqlite'
import type { TargetFile } from 'tuf-js'
import type { RuntimeTrustSummary } from './enrollment'
import type { admitSignedRuntime } from './manifest'
import type { RuntimeFirmwareStage } from './staging'
import type { RuntimeTimeExchange } from './time'

export const applicationId = 0x44525453
export const maximumGeneration = 10000
export const maximumAttempts = 256
export const maximumCandidates = 128
export const maximumSlots = 128
export const maximumPages = 32768
/** Only closing a store may use these. A full database must still be able to name its successor. */
export const closingPages = 64
export const maximumDatabaseBytes = (maximumPages + closingPages) * 4096
export const writerSchema = 'CREATE TABLE writer (id INTEGER PRIMARY KEY CHECK(id = 1), store_id TEXT NOT NULL CHECK(length(store_id) = 32)) STRICT'

export const metadataLimitBytes = 256 * 1024

export const schema = [
  `CREATE TABLE store_state (id INTEGER PRIMARY KEY CHECK(id = 1), store_id TEXT NOT NULL CHECK(length(store_id) = 32), enrollment_sha256 TEXT NOT NULL CHECK(length(enrollment_sha256) = 64), generation INTEGER NOT NULL CHECK(generation BETWEEN 0 AND ${maximumGeneration}), release_floor INTEGER NOT NULL CHECK(release_floor BETWEEN 1 AND 9007199254740991), clock_floor_ms INTEGER NOT NULL CHECK(clock_floor_ms BETWEEN 0 AND 253402300799000), FOREIGN KEY(generation) REFERENCES metadata(generation)) STRICT`,
  `CREATE TABLE attempts (id TEXT PRIMARY KEY CHECK(length(id) = 32), base_generation INTEGER NOT NULL, started_ms INTEGER NOT NULL CHECK(started_ms BETWEEN 1 AND 253402300799000), clock_source TEXT NOT NULL CHECK(length(clock_source) BETWEEN 1 AND 128), phase TEXT NOT NULL CHECK(phase IN ('pending', 'verified', 'recovered', 'maintenance')), accepted_release INTEGER CHECK(accepted_release BETWEEN 1 AND 9007199254740991), CHECK(phase != 'verified' OR accepted_release IS NOT NULL), FOREIGN KEY(base_generation) REFERENCES metadata(generation)) STRICT`,
  `CREATE TABLE inputs (attempt_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 63), path TEXT NOT NULL CHECK(length(path) BETWEEN 1 AND 256), status INTEGER NOT NULL CHECK(status IN (200, 404)), bytes BLOB, sha256 TEXT, PRIMARY KEY(attempt_id, ordinal), FOREIGN KEY(attempt_id) REFERENCES attempts(id), CHECK((status = 404 AND bytes IS NULL AND sha256 IS NULL) OR (status = 200 AND bytes IS NOT NULL AND sha256 IS NOT NULL AND length(bytes) BETWEEN 1 AND ${metadataLimitBytes} AND length(sha256) = 64))) STRICT`,
  `CREATE TABLE metadata (generation INTEGER PRIMARY KEY CHECK(generation BETWEEN 0 AND ${maximumGeneration}), attempt_id TEXT, ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 63), role TEXT NOT NULL CHECK(length(role) BETWEEN 1 AND 180), version INTEGER NOT NULL CHECK(version BETWEEN 1 AND 9007199254740991), epoch INTEGER NOT NULL CHECK(epoch BETWEEN 0 AND generation), bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND ${metadataLimitBytes}), sha256 TEXT NOT NULL CHECK(length(sha256) = 64), UNIQUE(attempt_id, ordinal), FOREIGN KEY(attempt_id) REFERENCES attempts(id)) STRICT`,
]
export const candidateSchema = [
  'CREATE TABLE candidates (id TEXT PRIMARY KEY CHECK(length(id) = 32), attempt_id TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL, phase TEXT NOT NULL CHECK(phase IN (\'reserved\', \'prepared\', \'retired\')), description BLOB NOT NULL CHECK(length(description) BETWEEN 1 AND 16384), sha256 TEXT NOT NULL CHECK(length(sha256) = 64), FOREIGN KEY(attempt_id) REFERENCES attempts(id), FOREIGN KEY(generation) REFERENCES metadata(generation)) STRICT',
  "CREATE UNIQUE INDEX candidate_active ON candidates ((1)) WHERE phase IN ('reserved', 'prepared')",
]
export const slotSchema = [
  "CREATE TABLE host_slots (id TEXT PRIMARY KEY CHECK(length(id) = 32), candidate_id TEXT NOT NULL, attempt_id TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL, phase TEXT NOT NULL CHECK(phase IN ('selected', 'running', 'confirmed', 'failed', 'abandoned')), description BLOB NOT NULL CHECK(length(description) BETWEEN 1 AND 16384), sha256 TEXT NOT NULL CHECK(length(sha256) = 64), checked_ms INTEGER CHECK(checked_ms BETWEEN 1 AND 253402300799000), completed_ms INTEGER CHECK(completed_ms BETWEEN 1 AND 253402300799000), health BLOB CHECK(length(health) BETWEEN 1 AND 16384), FOREIGN KEY(candidate_id) REFERENCES candidates(id), FOREIGN KEY(attempt_id) REFERENCES attempts(id), FOREIGN KEY(generation) REFERENCES metadata(generation), CHECK((phase = 'confirmed') = (completed_ms IS NOT NULL AND health IS NOT NULL)), CHECK(phase != 'confirmed' OR (checked_ms IS NOT NULL AND completed_ms = checked_ms))) STRICT",
  "CREATE UNIQUE INDEX host_trial_active ON host_slots ((1)) WHERE phase IN ('selected', 'running')",
  'CREATE TABLE host_roles (id INTEGER PRIMARY KEY CHECK(id = 1), installed_id TEXT, good_id TEXT, FOREIGN KEY(installed_id) REFERENCES host_slots(id), FOREIGN KEY(good_id) REFERENCES host_slots(id)) STRICT',
  "CREATE TABLE host_inputs (slot_id TEXT NOT NULL, ordinal INTEGER NOT NULL CHECK(ordinal BETWEEN 0 AND 255), kind TEXT NOT NULL CHECK(kind IN ('tx', 'rx')), bytes BLOB NOT NULL CHECK(length(bytes) BETWEEN 1 AND 160), PRIMARY KEY(slot_id, ordinal), FOREIGN KEY(slot_id) REFERENCES host_slots(id)) STRICT",
]
export const maintenanceSchema = [
  'CREATE TABLE maintenance_handoffs (previous_attempt_id TEXT PRIMARY KEY, next_attempt_id TEXT NOT NULL UNIQUE, generation INTEGER NOT NULL, CHECK(previous_attempt_id != next_attempt_id), FOREIGN KEY(previous_attempt_id) REFERENCES attempts(id), FOREIGN KEY(next_attempt_id) REFERENCES attempts(id), FOREIGN KEY(generation) REFERENCES metadata(generation)) STRICT',
]
export const successorSchema = [
  'CREATE TABLE successor (id INTEGER PRIMARY KEY CHECK(id = 1), store_id TEXT NOT NULL CHECK(length(store_id) = 32), store_sha256 TEXT NOT NULL CHECK(length(store_sha256) = 64), enrollment_sha256 TEXT NOT NULL CHECK(length(enrollment_sha256) = 64)) STRICT',
]
/** Attempts that were settled in the closed store before this one. They only support carried images. */
export const carriedSchema = [
  'CREATE TABLE carried_attempts (id TEXT PRIMARY KEY, FOREIGN KEY(id) REFERENCES attempts(id)) STRICT',
]
/** Tables that each state format adds to the one before it. */
export const formatSchemas = [schema, candidateSchema, slotSchema, maintenanceSchema, successorSchema, carriedSchema]
export type StateFormat = 1 | 2 | 3 | 4 | 5 | 6
export const formatSchema = (version: number) => formatSchemas.slice(0, version).flat()

export interface TrustReference { enrollmentDirectory: string, enrollmentSha256: string }
export interface StoreReference extends TrustReference { directory: string, storeSha256: string }
/** What a replacement store keeps from the closed store before it. The store pin covers this record. */
export interface RuntimeStorePredecessor {
  storeId: string
  storeSha256: string
  enrollmentSha256: string
  releaseFloor: number
  clockFloorMs: number
  unresolvedAttemptId: string | null
}
export interface RuntimeStoreSuccessor { storeId: string, storeSha256: string, enrollmentSha256: string }
/** Records copied from a full store under the same enrollment. The store pin covers this digest. */
export interface RuntimeStoreCarried { metadataRecords: number, attempts: number, candidates: number, hostSlots: number, sha256: string }
/** Proof that the floor of the store before this one was ahead of the actual time. */
export interface ClockRepair { request: string, statement: string }
export interface Binding {
  /** Version 4 adds a time authority to any of the earlier shapes. */
  schema: 'drone-runtime-store-v1' | 'drone-runtime-store-v2' | 'drone-runtime-store-v3' | 'drone-runtime-store-v4'
  storeId: string
  enrollmentId: string
  enrollmentSha256: string
  timeAuthority?: string
  predecessor?: RuntimeStorePredecessor
  carried?: RuntimeStoreCarried
  clockRepair?: ClockRepair
}
export interface State { store_id: string, enrollment_sha256: string, generation: number, release_floor: number, clock_floor_ms: number }
export interface MetadataRow { generation: number, attempt_id: string | null, ordinal: number, role: string, version: number, epoch: number, bytes: Uint8Array, sha256: string }
export interface Attempt { id: string, base_generation: number, started_ms: number, clock_source: string, phase: 'pending' | 'verified' | 'recovered' | 'maintenance', accepted_release: number | null }
export interface InputRow { ordinal: number, path: string, status: 200 | 404, bytes: Uint8Array | null, sha256: string | null }
export interface CandidateRow { id: string, attempt_id: string, generation: number, phase: 'reserved' | 'prepared' | 'retired', description: Uint8Array, sha256: string }
export interface HostSlotHealth { bootId: string, sessionId: string, ticks: number, cleanProcessExit: true, transcriptItems: number, transcriptSha256: string }
export interface HostSlotRow { id: string, candidate_id: string, attempt_id: string, generation: number, phase: 'selected' | 'running' | 'confirmed' | 'failed' | 'abandoned', description: Uint8Array, sha256: string, checked_ms: number | null, completed_ms: number | null, health: Uint8Array | null }

export interface RuntimeUpdateAttemptSummary {
  id: string
  phase: Attempt['phase']
  clockSource: string
  startedMs: number
  inputRecords: number
  inputSha256: string
  metadataRecords: number
}
export interface RuntimeTrustStoreSummary {
  schema: 'drone-runtime-store-status-v1'
  storeId: string
  storeSha256: string
  enrollmentSha256: string
  generation: number
  epoch: number
  releaseFloor: number
  clockFloorMs: number
  retainedMetadataRecords: number
  metadata: ReadonlyArray<Readonly<{ role: string, version: number, sha256: string }>>
  attempt: Readonly<RuntimeUpdateAttemptSummary> | null
  maintenanceHandoffs: ReadonlyArray<Readonly<{ previousAttempt: Readonly<RuntimeUpdateAttemptSummary>, nextAttemptId: string, generation: number }>>
  /** The closed store whose floors this one started from. */
  predecessor: Readonly<RuntimeStorePredecessor> | null
  /** What this store copied from a full store under the same enrollment. */
  carried: Readonly<RuntimeStoreCarried> | null
  /** Public key whose signed time every refresh needs. Null means the caller's own clock is trusted. */
  timeAuthority: string | null
  /** Set when this store replaced a clock floor that signed time proved to be ahead. */
  clockRepair: Readonly<{ replacedFloorMs: number, floorMs: number, timeMs: number, uncertaintyMs: number }> | null
  /** Used and allowed history. Move the store before one of these is used up. */
  capacity: Readonly<Record<'attempts' | 'metadata' | 'candidates' | 'hostSlots' | 'databasePages', Readonly<{ used: number, limit: number }>>>
  /** Set once this store is closed. Only inspection is possible from then on. */
  successor: Readonly<RuntimeStoreSuccessor> | null
  physicalDeploymentAllowed: false
}

export interface RuntimeUpdateClock {
  /** Audit label for an independently trusted clock. The label itself is not attestation. */
  source: string
  read: () => Date
}

export interface RuntimeUpdateProgress {
  phase: 'input-committed' | 'metadata-committed' | 'image-written' | 'candidate-completed' | 'candidate-reserved' | 'candidate-recorded' | 'candidate-retired' | 'slot-selected' | 'slot-image-written' | 'runtime-started' | 'runtime-input-committed' | 'final-clock-committed' | 'runtime-confirmed' | 'maintenance-handoff-committed' | 'replacement-created' | 'predecessor-closed'
  ordinal: number
}
export type ProgressObserver = (event: Readonly<RuntimeUpdateProgress>) => void | Promise<void>

export interface RefreshOptions extends StoreReference { repository: string, clock: RuntimeUpdateClock | RuntimeTimeExchange, onProgress?: ProgressObserver }
export interface VerifiedSelection {
  clock: RuntimeUpdateClock
  db: Database
  binding: Binding
  trusted: Readonly<RuntimeTrustSummary>
  source: string
  info: TargetFile
  runtime: ReturnType<typeof admitSignedRuntime>
  attempt: string
  path: string
}

export interface PreparedRuntimeFirmware {
  schema: 'drone-runtime-prepared-image-v1'
  store: Readonly<RuntimeTrustStoreSummary>
  candidate: Readonly<RuntimeFirmwareStage>
  trustStatePersisted: true
  physicalDeploymentAllowed: false
}

export interface RuntimeFirmwareCandidate {
  id: string
  attemptId: string
  generation: number
  phase: CandidateRow['phase']
  directory: string
  description: Readonly<RuntimeFirmwareStage>
  integrity: 'incomplete' | 'recorded-bytes-match' | 'mismatch' | 'unavailable'
  currentTrustValidated: false
}
export interface RuntimeFirmwareCandidates {
  schema: 'drone-runtime-candidates-v1'
  stateFormat: StateFormat
  store: Readonly<RuntimeTrustStoreSummary>
  retainedCandidates: number
  /** Owned declarations only. Retired file integrity is not inspected or authenticated for current use. */
  history: ReadonlyArray<Readonly<Omit<RuntimeFirmwareCandidate, 'integrity' | 'currentTrustValidated'>>>
  candidate: Readonly<RuntimeFirmwareCandidate> | null
  physicalDeploymentAllowed: false
}

export interface RuntimeHostSlot {
  id: string
  candidateId: string
  phase: HostSlotRow['phase']
  clockCheckedMs: number | null
  confirmedClockMs: number | null
  description: Readonly<RuntimeFirmwareStage>
  health: Readonly<HostSlotHealth> | null
  integrity: 'recorded-bytes-match' | 'mismatch' | 'unavailable'
  currentTrustValidated: false
}
export interface RuntimeFirmwareSlots {
  schema: 'drone-runtime-host-slots-v1'
  stateFormat: StateFormat
  store: Readonly<RuntimeTrustStoreSummary>
  installed: Readonly<RuntimeHostSlot> | null
  knownGood: Readonly<RuntimeHostSlot> | null
  trial: Readonly<RuntimeHostSlot> | null
  retainedSlots: number
  physicalDeploymentAllowed: false
}

export interface StoreCarry {
  /** Runs in the transaction that creates the store, after its anchor and floors exist. */
  records: (db: Database) => void
  /** Copies images once the records are committed. The store has no pin yet, so nobody can use it. */
  files: (db: Database, output: string) => void
}
