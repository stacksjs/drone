import { Database } from 'bun:sqlite'
import { createHash, randomBytes } from 'node:crypto'
import { lstatSync, mkdirSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { directory, regularFile, syncDirectory, writeExclusive } from '../updates/files'
import type { MavlinkSigningOptions } from './signing'
import { signingStreamLimit } from './signing'

/** Ticks are 10 microseconds since 2015-01-01 UTC, the MAVLink signing epoch. */
const ticksPerSecond = 100_000
const epochMs = Date.UTC(2015, 0, 1)
const maximumTicks = 2 ** 48 - 1
/** Reserved ahead of use, so ordinary traffic does not wait for one sync per packet. */
export const outgoingLeaseTicks = 10 * ticksPerSecond
export const incomingLeaseTicks = 2 * ticksPerSecond
/** Peers admit one minute, so a larger wall clock step cannot be used anyway. */
const maximumStepTicks = 60 * ticksPerSecond
const applicationId = 0x4D535347
const schema = [
  'CREATE TABLE signing_key (slot INTEGER PRIMARY KEY CHECK (slot = 1), generation INTEGER NOT NULL CHECK (generation > 0), fingerprint TEXT NOT NULL, secret BLOB NOT NULL CHECK (length(secret) = 32), created_at INTEGER NOT NULL, clock_floor INTEGER NOT NULL CHECK (clock_floor >= created_at)) STRICT',
  'CREATE TABLE outgoing (link INTEGER PRIMARY KEY CHECK (link BETWEEN 0 AND 255), floor INTEGER NOT NULL CHECK (floor >= 0)) STRICT',
  'CREATE TABLE incoming (stream TEXT PRIMARY KEY, floor INTEGER NOT NULL CHECK (floor >= 0)) STRICT, WITHOUT ROWID',
  'CREATE TABLE retired_key (fingerprint TEXT PRIMARY KEY, generation INTEGER NOT NULL UNIQUE, retired_at INTEGER NOT NULL) STRICT, WITHOUT ROWID',
]

export interface SigningStoreStatus {
  schema: 'drone-signing-store-v1'
  generation: number
  /** A one-way identifier. It cannot be used to sign. Null after retirement. */
  fingerprint: string | null
  createdAt: string | null
  clockFloor: string | null
  outgoingLinks: number[]
  incomingStreams: string[]
  retiredKeys: number
  physicalCommands: false
}
interface KeyMetaRow { generation: number, fingerprint: string, created_at: number, clock_floor: number }
interface KeyRow extends KeyMetaRow { secret: Uint8Array }
interface StoreClock { wallMs?: () => number, monotonicMs?: () => number }

const iso = (ticks: number) => new Date(epochMs + ticks / 100).toISOString()
export const signingFingerprint = (key: Uint8Array) => createHash('sha256').update('drone-mavlink-signing-key-v1\0').update(key).digest('hex').slice(0, 16)

function admitKey(key: Uint8Array) {
  if (!(key instanceof Uint8Array) || key.length !== 32) throw new TypeError('A signing key is exactly 32 bytes')
  // The conformance vector is published, and a repeated byte is a placeholder.
  if (key.every((byte, i) => byte === i) || key.every(byte => byte === key[0])) throw new Error('Refusing a published or placeholder signing key')
  return Uint8Array.from(key)
}

/** Reads a 32-byte key saved as raw bytes or 64 hexadecimal digits in a private file. */
export function readSigningKey(path: string) {
  const bytes = regularFile(path, 66, { ownerOnly: true, ownerError: 'The signing key file must be private to its owner' })
  try {
    if (bytes.length === 32) return admitKey(bytes)
    const text = bytes.toString('latin1').trim()
    if (!/^[a-f0-9]{64}$/i.test(text)) throw new Error('A signing key file holds 32 bytes or 64 hexadecimal digits')
    return admitKey(Uint8Array.fromHex(text))
  }
  finally { bytes.fill(0) }
}

/** Creates a new private directory. An existing path is never adopted. */
export function createSigningStore(path: string, key: Uint8Array = randomBytes(32), clock: StoreClock = {}) {
  const secret = admitKey(key)
  directory(dirname(path))
  mkdirSync(path, { mode: 0o700 })
  let db: Database | undefined
  try {
    const file = join(path, 'signing.sqlite')
    writeExclusive(file, new Uint8Array())
    db = new Database(file, { create: false, strict: true })
    configure(db)
    db.transaction(() => {
      db!.exec(`PRAGMA application_id=${applicationId}; PRAGMA user_version=1;`)
      for (const sql of schema) db!.exec(sql)
      insertKey(db!, secret, 1, wallTicks(clock.wallMs ?? Date.now))
    }).immediate()
    db.close(); db = undefined
    syncDirectory(path)
    syncDirectory(dirname(path))
  }
  catch (error) {
    try { db?.close() }
    catch {}
    try { rmSync(path, { recursive: true, force: true }) }
    catch {}
    throw error
  }
  finally { secret.fill(0) }
}

function configure(db: Database) {
  db.exec('PRAGMA trusted_schema=OFF; PRAGMA busy_timeout=0; PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=DELETE; PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA secure_delete=ON;')
  const pragma = (name: string) => Object.values(db.query(`PRAGMA ${name}`).get() as Record<string, unknown>)[0]
  if (pragma('trusted_schema') !== 0
    || String(pragma('locking_mode')).toLowerCase() !== 'exclusive'
    || String(pragma('journal_mode')).toLowerCase() !== 'delete'
    || pragma('synchronous') !== 2
    || pragma('secure_delete') !== 1) {
    throw new Error('Signing store SQLite safety settings could not be verified')
  }
}
function wallTicks(wallMs: () => number) {
  const ticks = Math.floor((wallMs() - epochMs) * 100)
  if (!Number.isSafeInteger(ticks) || ticks < 0 || ticks > maximumTicks) throw new Error('The wall clock is outside the signing range')
  return ticks
}
function insertKey(db: Database, secret: Uint8Array, generation: number, at: number) {
  const fingerprint = signingFingerprint(secret)
  if (db.query('SELECT 1 FROM retired_key WHERE fingerprint = ?').get(fingerprint)) throw new Error('A retired signing key cannot be used again')
  db.query('INSERT INTO signing_key VALUES (1, ?, ?, ?, ?, ?)').run(generation, fingerprint, secret, at, at)
}
const isBusy = (error: unknown) => error instanceof Error && 'code' in error && typeof error.code === 'string' && error.code.startsWith('SQLITE_BUSY')

/**
 * One process owns the store from open to close. Two writers sharing a key and
 * link would sign duplicate timestamps, which peers reject as replays.
 */
export function openSigningStore(path: string, clock: StoreClock = {}) {
  const wallMs = clock.wallMs ?? Date.now, monotonicMs = clock.monotonicMs ?? (() => performance.now())
  directory(path)
  const file = join(path, 'signing.sqlite'), before = lstatSync(file)
  const dirStat = lstatSync(path)
  if ((dirStat.mode & 0o077) !== 0 || dirStat.uid !== process.getuid?.() || !before.isFile() || before.nlink !== 1 || before.uid !== process.getuid?.() || (before.mode & 0o777) !== 0o600)
    throw new Error('The signing store must be private to its owner')
  const db = new Database(file, { create: false, strict: true })
  try {
    const opened = lstatSync(file)
    if (opened.dev !== before.dev || opened.ino !== before.ino) throw new Error('The signing store was replaced while opening')
    configure(db)
    // Take and keep the exclusive lock before trusting any stored value.
    db.exec('BEGIN EXCLUSIVE; COMMIT;')
    const pragma = (name: string) => Object.values(db.query(`PRAGMA ${name}`).get() as Record<string, unknown>)[0]
    const found = db.query<{ sql: string }, []>('SELECT sql FROM sqlite_schema WHERE sql IS NOT NULL').all().map(row => row.sql).sort()
    if (pragma('application_id') !== applicationId || pragma('user_version') !== 1 || pragma('quick_check') !== 'ok' || JSON.stringify(found) !== JSON.stringify([...schema].sort()))
      throw new Error('Unrecognized or damaged signing store')
  }
  catch (error) {
    db.close()
    if (isBusy(error)) throw new Error('Another process is using this signing store', { cause: error })
    throw error
  }

  const links = new Map<number, () => void>()
  // Senders choose their own link IDs, so every local link shares this history.
  const floors = new Map<string, number>(), lastIncoming = new Map<string, number>()
  for (const { stream, floor } of db.query<{ stream: string, floor: number }, []>('SELECT stream, floor FROM incoming').all()) {
    floors.set(stream, floor)
    lastIncoming.set(stream, floor)
  }
  let closed = false
  const active = () => db.query<KeyRow, []>('SELECT generation, fingerprint, secret, created_at, clock_floor FROM signing_key').get()
  const activeMeta = () => db.query<KeyMetaRow, []>('SELECT generation, fingerprint, created_at, clock_floor FROM signing_key').get()
  const latestGeneration = () => db.query<{ value: number }, []>('SELECT max(value) AS value FROM (SELECT max(generation) AS value FROM signing_key UNION ALL SELECT max(generation) FROM retired_key)').get()!.value
  function idle() {
    if (closed) throw new Error('The signing store is closed')
    if (links.size) throw new Error('Close every signed session before changing its key')
  }
  function retireActive(at: number) {
    const key = activeMeta()
    if (!key) return
    db.query('INSERT INTO retired_key VALUES (?, ?, ?)').run(key.fingerprint, key.generation, at)
    // The key is erased with its timestamps. They mean nothing for another key.
    db.exec('DELETE FROM signing_key; DELETE FROM outgoing; DELETE FROM incoming;')
  }

  return {
    status(): SigningStoreStatus {
      if (closed) throw new Error('The signing store is closed')
      const key = activeMeta()
      return {
        schema: 'drone-signing-store-v1', generation: latestGeneration(), fingerprint: key?.fingerprint ?? null,
        createdAt: key ? iso(key.created_at) : null, clockFloor: key ? iso(key.clock_floor) : null,
        outgoingLinks: db.query<{ link: number }, []>('SELECT link FROM outgoing ORDER BY link').all().map(row => row.link),
        incomingStreams: db.query<{ stream: string }, []>('SELECT stream FROM incoming ORDER BY stream').all().map(row => row.stream),
        retiredKeys: db.query<{ total: number }, []>('SELECT count(*) AS total FROM retired_key').get()!.total,
        physicalCommands: false,
      }
    },
    /** Replaces the key and starts its timestamps afresh. Provision the peer separately. */
    rotate(key: Uint8Array = randomBytes(32)) {
      idle()
      const secret = admitKey(key), at = wallTicks(wallMs)
      try {
        if (activeMeta()?.fingerprint === signingFingerprint(secret)) throw new Error('Rotation requires a different key')
        db.transaction(() => {
          const generation = latestGeneration() + 1
          retireActive(at)
          insertKey(db, secret, generation, at)
        }).immediate()
        floors.clear()
        lastIncoming.clear()
      }
      finally { secret.fill(0) }
    },
    /** Erases the key. Signed sessions stay unavailable until a rotation. */
    retire() {
      idle()
      if (!activeMeta()) throw new Error('No active signing key')
      db.transaction(() => retireActive(wallTicks(wallMs))).immediate()
      floors.clear()
      lastIncoming.clear()
    },
    /** Writes the key to a new private file, for wired provisioning by an operator. */
    exportKey(target: string) {
      idle()
      const key = active()
      if (!key) throw new Error('No active signing key')
      const dir = dirname(target)
      directory(dir)
      const encoded = new TextEncoder().encode(`${Buffer.from(key.secret.buffer, key.secret.byteOffset, key.secret.byteLength).toString('hex')}\n`)
      try {
        writeExclusive(target, encoded)
        syncDirectory(dir)
      }
      finally { encoded.fill(0); key.secret.fill(0) }
    },
    /** Signing options for one adapter. Close the adapter before this session. */
    link(linkId: number): MavlinkSigningOptions & { close(): void } {
      if (closed) throw new Error('The signing store is closed')
      if (!Number.isInteger(linkId) || linkId < 0 || linkId > 255) throw new RangeError('A signing link ID is one byte')
      if (links.has(linkId)) throw new Error(`Signing link ${linkId} is already open`)
      const key = active()
      if (!key) throw new Error('No active signing key')
      let clockFloor = key.clock_floor, ended = false
      const initialWall = wallTicks(wallMs), initialMonotonic = monotonicMs()
      if (!Number.isFinite(initialMonotonic)) throw new Error('The monotonic clock is invalid when opening a signed session')
      let wall = initialWall, lastRawWall = initialWall, monotonic = initialMonotonic, lastMonotonicTicks = 0
      if (wall < clockFloor) throw new Error(`The wall clock is behind ${iso(clockFloor)}, the latest time this key was used. Set the clock before signing.`)
      const stored = db.query<{ floor: number }, [number]>('SELECT floor FROM outgoing WHERE link = ?').get(linkId)?.floor ?? -1
      let outgoingFloor = stored, lastOutgoing = stored

      function record(write: () => void) {
        if (ended || closed) throw new Error('The signing session is closed')
        db.transaction(() => {
          write()
          clockFloor = Math.max(clockFloor, wall)
          db.query('UPDATE signing_key SET clock_floor = max(clock_floor, ?)').run(clockFloor)
        }).immediate()
      }
      const saveOutgoing = (floor: number) => db.query('INSERT INTO outgoing VALUES (?, ?) ON CONFLICT (link) DO UPDATE SET floor = excluded.floor').run(linkId, floor)
      const advanceIncoming = (stream: string, floor: number) => db.query('INSERT INTO incoming VALUES (?, ?) ON CONFLICT (stream) DO UPDATE SET floor = max(floor, excluded.floor)').run(stream, floor)
      const releaseIncoming = (stream: string, floor: number) => db.query('INSERT INTO incoming VALUES (?, ?) ON CONFLICT (stream) DO UPDATE SET floor = excluded.floor').run(stream, floor)
      // The current lease end is always the stored floor, never the value in use.
      const linkKey = Uint8Array.from(key.secret)
      key.secret.fill(0)
      const release = () => {
        if (ended) return
        // A clean close returns unused leases, so an immediate restart loses nothing.
        // Another open link may still depend on the inbound lease.
        try {
          record(() => {
            if (lastOutgoing >= 0) saveOutgoing(lastOutgoing)
            if (links.size === 1) for (const [stream, floor] of lastIncoming) releaseIncoming(stream, floor)
          })
          if (links.size === 1) for (const [stream, floor] of lastIncoming) floors.set(stream, floor)
        }
        finally {
          ended = true
          links.delete(linkId)
          linkKey.fill(0)
        }
      }
      links.set(linkId, release)
      return {
        key: linkKey, linkId,
        timestamp() {
          if (ended || closed) throw new Error('The signing session is closed')
          const nextWall = wallTicks(wallMs), nextMonotonic = monotonicMs()
          if (!Number.isFinite(nextMonotonic) || nextMonotonic < monotonic) throw new Error('The monotonic clock is invalid during a signed session')
          const totalMonotonicTicks = Math.floor((nextMonotonic - initialMonotonic) * 100)
          const stepTicks = totalMonotonicTicks - lastMonotonicTicks
          const expectedStepWall = lastRawWall + stepTicks
          const expectedMonotonicWall = wall + stepTicks
          // A large forward or backward step (>60 s between monotonic samples) ends the session,
          // while routine sub-minute NTP slews remain monotonic over multi-week sessions without faulting.
          if (!(stepTicks >= 0) || !Number.isSafeInteger(expectedStepWall) || Math.abs(nextWall - expectedStepWall) > maximumStepTicks) throw new Error('The wall clock stepped during a signed session')
          const next = Math.max(wall, expectedMonotonicWall, nextWall)
          if (!Number.isSafeInteger(next) || next > maximumTicks) throw new Error('The signing timestamp range is exhausted')
          wall = next
          lastRawWall = nextWall
          monotonic = nextMonotonic
          lastMonotonicTicks = totalMonotonicTicks
          return BigInt(wall)
        },
        state: {
          // A later adapter on this link continues after the last value used.
          get outgoingFloor() { return BigInt(lastOutgoing) },
          get incomingStreams() { return lastIncoming.size },
          get latestIncoming() { return BigInt(Math.max(-1, ...lastIncoming.values())) },
          lastIncoming(stream) {
            const at = lastIncoming.get(stream)
            return at === undefined ? undefined : BigInt(at)
          },
          reserveOutgoing(timestamp) {
            const at = Number(timestamp)
            if (at <= lastOutgoing) throw new Error('An outgoing signing timestamp was reused')
            if (at > outgoingFloor) {
              const floor = Math.min(maximumTicks, at + outgoingLeaseTicks)
              record(() => saveOutgoing(floor))
              outgoingFloor = floor
            }
            lastOutgoing = at
          },
          admitIncoming(stream, timestamp) {
            const at = Number(timestamp), previous = lastIncoming.get(stream)
            if (previous !== undefined && at <= previous) throw new Error('An incoming signing timestamp was replayed')
            if (previous === undefined && lastIncoming.size >= signingStreamLimit) throw new Error('Too many signed streams')
            if (at > (floors.get(stream) ?? -1)) {
              const next = Math.min(maximumTicks, at + incomingLeaseTicks)
              record(() => advanceIncoming(stream, next))
              floors.set(stream, next)
            }
            lastIncoming.set(stream, at)
          },
        },
        close: release,
      }
    },
    close() {
      if (closed) return
      const errors: unknown[] = []
      try {
        for (const release of [...links.values()]) {
          try { release() }
          catch (error) { errors.push(error) }
        }
      }
      finally { closed = true; db.close() }
      if (errors.length === 1) throw errors[0]
      if (errors.length > 1) throw new AggregateError(errors, 'Multiple signing links failed to close')
    },
  }
}
export type SigningStore = ReturnType<typeof openSigningStore>
