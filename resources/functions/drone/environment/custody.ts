/**
 * Signed chain of custody for a physical environmental sample.
 *
 * Every event is hash-chained to the one before it and signed with Ed25519 by the key of the person
 * or system acting. A handoff takes two events: the holder signs `transferred` naming the receiver,
 * and only that receiver can sign `received`, recording the seal it found. Keys come from a declared
 * registry with roles and validity windows, so the verifier, not the log, decides who may collect,
 * carry or open a sample.
 *
 * A broken chain, a bad signature or an action by the wrong key makes the log invalid. A seal that
 * does not match, a missing seal or an exceeded holding time leaves the log valid but the sample
 * ineligible for analysis: the record of what happened stays trustworthy even when the sample is not.
 *
 * Times are milliseconds on one declared clock domain. Keys and signatures here are software only;
 * they show the chain can be checked, not that any real person held a real key.
 */
import type { KeyObject } from 'node:crypto'
import type { CustodyLink, Observation } from './runtime'
import type { VehiclePayloadAck } from '../vehicles/types'
import { createPublicKey, sign, verify } from 'node:crypto'
import { sha256Hex } from '../shared/digest'

export const custodyRoles = ['vehicle', 'field-operator', 'courier', 'laboratory'] as const
export type CustodyRole = typeof custodyRoles[number]
export type CustodyEventKind = 'collected' | 'sealed' | 'transferred' | 'received' | 'opened'

/** Which roles may sign each event. */
export const custodyPermissions: Readonly<Record<CustodyEventKind, readonly CustodyRole[]>> = Object.freeze({
  collected: ['vehicle', 'field-operator'],
  sealed: ['vehicle', 'field-operator'],
  transferred: ['vehicle', 'field-operator', 'courier', 'laboratory'],
  received: ['field-operator', 'courier', 'laboratory'],
  opened: ['laboratory'],
})

export interface CustodyKey { keyId: string, role: CustodyRole, publicKeyDer: string, validFromMs: number, validToMs: number }
/** Longest time from collection to opening before the sample is unusable, for example a water holding time. */
export interface CustodyPolicy { maxHoldMs: number }

export interface CustodyCollection {
  /** The sampling observation and its digital custody link, binding the physical sample to the run. */
  observationSha256: string
  observationCustodySha256: string
  calibrationSha256: string
  positionM: [number, number, number]
  positionSigmaM: number
}
export type CustodyDetails =
  | { kind: 'collected', collection: CustodyCollection }
  | { kind: 'sealed', sealId: string }
  | { kind: 'transferred', toKeyId: string }
  | { kind: 'received', observedSealId: string | null }
  | { kind: 'opened', observedSealId: string | null }

export interface CustodyEvent {
  version: 1
  sampleId: string
  containerId: string
  sequence: number
  atMs: number
  signerKeyId: string
  details: CustodyDetails
  previousSha256: string
  sha256: string
  signature: string
}

const ZERO = '0'.repeat(64)

/**
 * The collection record for a sample taken at a sampling observation. The position sigma is the
 * largest estimated horizontal or vertical standard deviation plus the declared clock travel bound.
 */
export function custodyCollection(observation: Observation, link: CustodyLink, calibrationSha256: string): CustodyCollection {
  if (link.sequence !== observation.sequence || link.observationSha256 !== sha256Hex(JSON.stringify(observation))) throw new RangeError('Custody link does not match the observation')
  return {
    observationSha256: link.observationSha256,
    observationCustodySha256: link.sha256,
    calibrationSha256,
    positionM: [...observation.positionM],
    positionSigmaM: Math.sqrt(Math.max(...observation.positionVarianceNedM2)) + observation.positionClockTravelBoundM,
  }
}
const id = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(value)
const hex64 = (value: unknown) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value)

/** Canonical bytes, built field by field so input key order and extra fields cannot change them. */
function canonical(event: Omit<CustodyEvent, 'sha256' | 'signature'>): string {
  const d = event.details
  const details = d.kind === 'collected'
    ? { kind: d.kind, collection: { observationSha256: d.collection.observationSha256, observationCustodySha256: d.collection.observationCustodySha256, calibrationSha256: d.collection.calibrationSha256, positionM: [...d.collection.positionM], positionSigmaM: d.collection.positionSigmaM } }
    : d.kind === 'sealed' ? { kind: d.kind, sealId: d.sealId }
      : d.kind === 'transferred' ? { kind: d.kind, toKeyId: d.toKeyId }
        : { kind: d.kind, observedSealId: d.observedSealId }
  return JSON.stringify({ version: event.version, sampleId: event.sampleId, containerId: event.containerId, sequence: event.sequence, atMs: event.atMs, signerKeyId: event.signerKeyId, details, previousSha256: event.previousSha256 })
}

function plainRecord(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.getPrototypeOf(value) !== Object.prototype) return false
  if (Object.getOwnPropertySymbols(value).length !== 0) return false
  const own = Object.keys(value)
  if (own.length !== keys.length) return false
  for (const key of keys) {
    const desc = Object.getOwnPropertyDescriptor(value, key)
    if (!desc || !('value' in desc)) return false
  }
  return true
}

const b64Check = new Int8Array(128).fill(-1)
for (let i = 0; i < 26; i++) { b64Check[65 + i] = i; b64Check[97 + i] = 26 + i }
for (let i = 0; i < 10; i++) b64Check[48 + i] = 52 + i
b64Check[43] = 62
b64Check[47] = 63

function isCanonicalBase64(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return false
  const len = value.length
  const pad = value.charCodeAt(len - 1) === 61 ? (value.charCodeAt(len - 2) === 61 ? 2 : 1) : 0
  const dataLen = len - pad
  for (let i = 0; i < dataLen; i++) {
    const code = value.charCodeAt(i)
    if (code >= 128 || b64Check[code]! < 0) return false
  }
  if (pad === 2 && (b64Check[value.charCodeAt(dataLen - 1)]! & 0x0f) !== 0) return false
  if (pad === 1 && (b64Check[value.charCodeAt(dataLen - 1)]! & 0x03) !== 0) return false
  return true
}

function validDetails(d: unknown): d is CustodyDetails {
  if (!d || typeof d !== 'object' || Array.isArray(d) || Object.getPrototypeOf(d) !== Object.prototype) return false
  const v = d as Record<string, unknown>
  if (v.kind === 'collected') {
    if (!plainRecord(v, ['kind', 'collection'])) return false
    const c = v.collection
    if (!plainRecord(c, ['observationSha256', 'observationCustodySha256', 'calibrationSha256', 'positionM', 'positionSigmaM'])) return false
    return hex64(c.observationSha256) && hex64(c.observationCustodySha256) && hex64(c.calibrationSha256)
      && Array.isArray(c.positionM) && c.positionM.length === 3 && c.positionM.every(Number.isFinite)
      && typeof c.positionSigmaM === 'number' && Number.isFinite(c.positionSigmaM) && c.positionSigmaM >= 0
  }
  if (v.kind === 'sealed') return plainRecord(v, ['kind', 'sealId']) && id(v.sealId)
  if (v.kind === 'transferred') return plainRecord(v, ['kind', 'toKeyId']) && id(v.toKeyId)
  if (v.kind === 'received' || v.kind === 'opened') return plainRecord(v, ['kind', 'observedSealId']) && (v.observedSealId === null || id(v.observedSealId))
  return false
}

export type SampleCustodyDecision =
  | { action: 'open-custody', containerId: string, atMs: number, collection: CustodyCollection }
  | { action: 'quarantine-container', containerId: string, reason: 'no-acknowledgement' | 'uncertain-outcome' | 'not-sealed' | 'ack-mismatch' }
  | { action: 'container-unused', containerId: string, reason: 'rejected' }

/**
 * What a sampling payload's outcome means for custody. Only a confirmed, sealed acknowledgement for
 * the commanded container opens a custody log. A missing or uncertain acknowledgement quarantines
 * the container: it may hold water from an unknown place, so it is neither a sample nor reusable
 * until someone inspects it. An explicit rejection leaves the container unused.
 *
 * `traceSha256` is the hash of the recorded mission trace up to the acknowledgement, which stands in
 * for the digital custody link when the vehicle run has no observation chain of its own.
 */
export function decideSampleCustody(input: { containerId: string, ack: VehiclePayloadAck | null, traceSha256: string, calibrationSha256: string, positionSigmaM: number }): SampleCustodyDecision {
  const { containerId, ack } = input
  if (!id(containerId) || !hex64(input.traceSha256) || !hex64(input.calibrationSha256) || !Number.isFinite(input.positionSigmaM) || input.positionSigmaM < 0) throw new TypeError('Invalid sample custody input')
  if (ack === null) return { action: 'quarantine-container', containerId, reason: 'no-acknowledgement' }
  if (ack.containerId !== containerId || ack.operation !== 'water-sample') return { action: 'quarantine-container', containerId, reason: 'ack-mismatch' }
  if (ack.outcome === 'rejected') return { action: 'container-unused', containerId, reason: 'rejected' }
  if (ack.outcome !== 'confirmed') return { action: 'quarantine-container', containerId, reason: 'uncertain-outcome' }
  if (ack.metadata?.containerSealed !== true) return { action: 'quarantine-container', containerId, reason: 'not-sealed' }
  if (!Number.isSafeInteger(ack.capturedAtMs) || ack.capturedAtMs < 0 || !Array.isArray(ack.positionM) || ack.positionM.length !== 3 || !ack.positionM.every(Number.isFinite)) {
    return { action: 'quarantine-container', containerId, reason: 'ack-mismatch' }
  }
  return {
    action: 'open-custody',
    containerId,
    atMs: ack.capturedAtMs,
    collection: { observationSha256: sha256Hex(JSON.stringify(ack)), observationCustodySha256: input.traceSha256, calibrationSha256: input.calibrationSha256, positionM: [...ack.positionM], positionSigmaM: input.positionSigmaM },
  }
}

/** Appends signed events. The writer checks shape only; `verifyCustody` decides what is allowed. */
export function createCustodyLog(sampleId: string, containerId: string) {
  if (!id(sampleId) || !id(containerId)) throw new TypeError('Invalid sample or container id')
  const events: CustodyEvent[] = []
  return {
    append(details: CustodyDetails, atMs: number, signer: { keyId: string, privateKey: KeyObject }): CustodyEvent {
      if (!validDetails(details) || !Number.isSafeInteger(atMs) || atMs < 0 || !id(signer.keyId)) throw new TypeError('Invalid custody event')
      const unsigned = { version: 1 as const, sampleId, containerId, sequence: events.length + 1, atMs, signerKeyId: signer.keyId, details, previousSha256: events.at(-1)?.sha256 ?? ZERO }
      const text = canonical(unsigned), sha256 = sha256Hex(text)
      const event = { ...unsigned, sha256, signature: sign(null, Buffer.from(sha256, 'hex'), signer.privateKey).toString('base64') }
      events.push(structuredClone(event))
      return structuredClone(event)
    },
    events: () => structuredClone(events),
  }
}

export type CustodyInvalid = 'malformed' | 'identity-mismatch' | 'sequence' | 'chain-broken' | 'hash-mismatch' | 'unknown-key' | 'key-not-valid-at-time' | 'bad-signature' | 'role-not-permitted' | 'time-backwards' | 'not-holder' | 'in-transit' | 'wrong-receiver' | 'out-of-order'
export type CustodyFlag = 'seal-mismatch' | 'seal-missing' | 'hold-time-exceeded' | 'not-sealed-before-transfer'

export type CustodyVerification =
  | { valid: false, index: number, reason: CustodyInvalid }
  | { valid: true, state: 'collected' | 'sealed' | 'in-transit' | 'held' | 'opened', holderKeyId: string | null, sealId: string | null, collection: CustodyCollection | null, flags: CustodyFlag[], eligibleForAnalysis: boolean, custodians: string[] }

export function verifyCustody(input: unknown, registry: readonly CustodyKey[], policy: CustodyPolicy): CustodyVerification {
  const fail = (index: number, reason: CustodyInvalid): CustodyVerification => ({ valid: false, index, reason })
  if (!Array.isArray(input) || input.length === 0 || input.length > 256) return fail(0, 'malformed')
  if (!Array.isArray(registry) || registry.length > 1024 || !policy || typeof policy !== 'object' || !Number.isSafeInteger(policy.maxHoldMs) || policy.maxHoldMs <= 0) return fail(0, 'malformed')
  const keys = new Map<string, CustodyKey>()
  const parsedKeys = new Map<string, KeyObject | null>()
  for (const k of registry) {
    if (!k || typeof k !== 'object' || !id(k.keyId) || keys.has(k.keyId) || !custodyRoles.includes(k.role) || !Number.isSafeInteger(k.validFromMs) || !Number.isSafeInteger(k.validToMs) || k.validFromMs < 0 || k.validFromMs > k.validToMs || typeof k.publicKeyDer !== 'string') return fail(0, 'malformed')
    keys.set(k.keyId, k)
  }
  let previous = ZERO, lastAtMs = -Infinity, holder: string | null = null, sealId: string | null = null, pendingTo: string | null = null
  let collection: CustodyCollection | null = null, collectedAtMs = 0, state: 'collected' | 'sealed' | 'in-transit' | 'held' | 'opened' = 'collected'
  const flags = new Set<CustodyFlag>(), custodians: string[] = []
  const first = input[0] as Partial<CustodyEvent> | undefined
  const eventKeys = ['version', 'sampleId', 'containerId', 'sequence', 'atMs', 'signerKeyId', 'details', 'previousSha256', 'sha256', 'signature'] as const
  for (let i = 0; i < input.length; i++) {
    const e = input[i] as CustodyEvent
    if (!plainRecord(e, eventKeys) || e.version !== 1 || !id(e.sampleId) || !id(e.containerId) || !Number.isSafeInteger(e.sequence) || !Number.isSafeInteger(e.atMs) || e.atMs < 0 || !id(e.signerKeyId) || !validDetails(e.details) || !hex64(e.previousSha256) || !hex64(e.sha256) || !isCanonicalBase64(e.signature)) return fail(i, 'malformed')
    if (e.sampleId !== first?.sampleId || e.containerId !== first?.containerId) return fail(i, 'identity-mismatch')
    if (e.sequence !== i + 1) return fail(i, 'sequence')
    if (e.previousSha256 !== previous) return fail(i, 'chain-broken')
    if (sha256Hex(canonical(e)) !== e.sha256) return fail(i, 'hash-mismatch')
    const key = keys.get(e.signerKeyId)
    if (!key) return fail(i, 'unknown-key')
    if (e.atMs < key.validFromMs || e.atMs > key.validToMs) return fail(i, 'key-not-valid-at-time')
    let publicKey = parsedKeys.get(key.keyId)
    if (publicKey === undefined) {
      if (!isCanonicalBase64(key.publicKeyDer)) {
        publicKey = null
      }
      else {
        try {
          const parsed = createPublicKey({ key: Buffer.from(key.publicKeyDer, 'base64'), format: 'der', type: 'spki' })
          publicKey = parsed.asymmetricKeyType === 'ed25519' ? parsed : null
        }
        catch { publicKey = null }
      }
      parsedKeys.set(key.keyId, publicKey)
    }
    let signatureOk = false
    if (publicKey) {
      try {
        signatureOk = verify(null, Buffer.from(e.sha256, 'hex'), publicKey, Buffer.from(e.signature, 'base64'))
      }
      catch { signatureOk = false }
    }
    if (!signatureOk) return fail(i, 'bad-signature')
    if (!custodyPermissions[e.details.kind].includes(key.role)) return fail(i, 'role-not-permitted')
    if (e.atMs < lastAtMs) return fail(i, 'time-backwards')
    const d = e.details
    if (i === 0) {
      if (d.kind !== 'collected') return fail(i, 'out-of-order')
      collection = {
        observationSha256: d.collection.observationSha256,
        observationCustodySha256: d.collection.observationCustodySha256,
        calibrationSha256: d.collection.calibrationSha256,
        positionM: [d.collection.positionM[0], d.collection.positionM[1], d.collection.positionM[2]],
        positionSigmaM: d.collection.positionSigmaM,
      }
      collectedAtMs = e.atMs; holder = e.signerKeyId; custodians.push(holder)
    }
    else if (d.kind === 'collected') return fail(i, 'out-of-order')
    else if (state === 'in-transit') {
      if (d.kind !== 'received') return fail(i, 'in-transit')
      if (e.signerKeyId !== pendingTo) return fail(i, 'wrong-receiver')
      if (d.observedSealId === null) flags.add('seal-missing')
      else if (d.observedSealId !== sealId) flags.add('seal-mismatch')
      holder = pendingTo; pendingTo = null; state = 'held'; custodians.push(holder)
    }
    else if (state === 'opened') return fail(i, 'out-of-order')
    else {
      if (e.signerKeyId !== holder) return fail(i, 'not-holder')
      if (d.kind === 'sealed') {
        if (sealId !== null) return fail(i, 'out-of-order')
        sealId = d.sealId; state = 'sealed'
      }
      else if (d.kind === 'transferred') {
        const recipient = keys.get(d.toKeyId)
        if (!recipient || d.toKeyId === holder || !custodyPermissions.received.includes(recipient.role)) return fail(i, 'wrong-receiver')
        if (sealId === null) flags.add('not-sealed-before-transfer')
        pendingTo = d.toKeyId; state = 'in-transit'
      }
      else if (d.kind === 'opened') {
        if (d.observedSealId === null) flags.add('seal-missing')
        else if (d.observedSealId !== sealId) flags.add('seal-mismatch')
        if (e.atMs - collectedAtMs > policy.maxHoldMs) flags.add('hold-time-exceeded')
        state = 'opened'
      }
      else return fail(i, 'out-of-order')
    }
    previous = e.sha256; lastAtMs = e.atMs
  }
  const flagList = [...flags].sort()
  return { valid: true, state, holderKeyId: state === 'in-transit' ? null : holder, sealId, collection, flags: flagList, eligibleForAnalysis: state === 'opened' && flagList.length === 0, custodians }
}
