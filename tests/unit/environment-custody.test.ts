import { describe, expect, test } from 'bun:test'
import { generateKeyPairSync } from 'node:crypto'
import type { CustodyEvent, CustodyKey, CustodyRole } from '../../resources/functions/drone/environment/custody'
import { createHash } from 'node:crypto'
import { createCustodyLog, custodyCollection, decideSampleCustody, verifyCustody } from '../../resources/functions/drone/environment/custody'
import { simulateEnvironment } from '../../resources/functions/drone/environment/runtime'
import { createSurfaceProfile } from '../../resources/functions/drone/vehicles/surface'
import { runVehicleSimulation } from '../../resources/functions/drone/vehicles/runtime'

const HOUR = 3_600_000
function party(keyId: string, role: CustodyRole) {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const key: CustodyKey = { keyId, role, publicKeyDer: publicKey.export({ format: 'der', type: 'spki' }).toString('base64'), validFromMs: 0, validToMs: 100 * HOUR }
  return { key, signer: { keyId, privateKey } }
}
const vehicle = party('vehicle-1', 'vehicle'), operator = party('operator-1', 'field-operator'), courier = party('courier-1', 'courier'), lab = party('lab-1', 'laboratory'), stranger = party('stranger-1', 'courier')
const registry = [vehicle.key, operator.key, courier.key, lab.key]
const policy = { maxHoldMs: 24 * HOUR }
const collection = { observationSha256: 'a'.repeat(64), observationCustodySha256: 'b'.repeat(64), calibrationSha256: 'c'.repeat(64), positionM: [1, 2, -3] as [number, number, number], positionSigmaM: 0.2 }

function fullChain(options: { receivedSeal?: string | null, openedAtMs?: number } = {}) {
  const log = createCustodyLog('sample-0001', 'vial-17')
  log.append({ kind: 'collected', collection }, 10_000, vehicle.signer)
  log.append({ kind: 'sealed', sealId: 'seal-9001' }, 12_000, vehicle.signer)
  log.append({ kind: 'transferred', toKeyId: 'operator-1' }, 60_000, vehicle.signer)
  log.append({ kind: 'received', observedSealId: 'seal-9001' }, 61_000, operator.signer)
  log.append({ kind: 'transferred', toKeyId: 'courier-1' }, HOUR, operator.signer)
  log.append({ kind: 'received', observedSealId: options.receivedSeal === undefined ? 'seal-9001' : options.receivedSeal }, HOUR + 5000, courier.signer)
  log.append({ kind: 'transferred', toKeyId: 'lab-1' }, 5 * HOUR, courier.signer)
  log.append({ kind: 'received', observedSealId: 'seal-9001' }, 5 * HOUR + 1000, lab.signer)
  log.append({ kind: 'opened', observedSealId: 'seal-9001' }, options.openedAtMs ?? 6 * HOUR, lab.signer)
  return log.events()
}
const tamper = (events: CustodyEvent[], index: number, change: (e: CustodyEvent) => void) => { const copy = structuredClone(events); change(copy[index]!); return copy }

describe('signed sample custody', () => {
  test('a complete chain verifies and the sample is eligible for analysis', () => {
    const result = verifyCustody(fullChain(), registry, policy)
    expect(result).toMatchObject({ valid: true, state: 'opened', holderKeyId: 'lab-1', sealId: 'seal-9001', flags: [], eligibleForAnalysis: true, custodians: ['vehicle-1', 'operator-1', 'courier-1', 'lab-1'] })
    // A chain cut short is valid but not yet eligible, and a sample in transit has no holder.
    expect(verifyCustody(fullChain().slice(0, 7), registry, policy)).toMatchObject({ valid: true, state: 'in-transit', holderKeyId: null, eligibleForAnalysis: false })
  })

  test('tampering, re-signing, splicing and unauthorized actors make the log invalid', () => {
    const events = fullChain()
    expect(verifyCustody(tamper(events, 0, e => { if (e.details.kind === 'collected') e.details.collection.positionM[0] = 5 }), registry, policy)).toEqual({ valid: false, index: 0, reason: 'hash-mismatch' })
    // Recomputing the hash does not help without the signer's key.
    const forged = createCustodyLog('sample-0001', 'vial-17')
    forged.append({ kind: 'collected', collection: { ...collection, positionM: [5, 2, -3] } }, 10_000, stranger.signer)
    expect(verifyCustody(forged.events(), registry, policy)).toEqual({ valid: false, index: 0, reason: 'unknown-key' })
    expect(verifyCustody(tamper(events, 2, (e) => { e.signature = events[3]!.signature }), registry, policy)).toEqual({ valid: false, index: 2, reason: 'bad-signature' })
    // Dropping a handoff breaks the chain.
    expect(verifyCustody([...events.slice(0, 4), ...events.slice(6)], registry, policy)).toEqual({ valid: false, index: 4, reason: 'sequence' })
    expect(verifyCustody(tamper(events, 4, (e) => { e.sequence = 4 }), registry, policy)).toMatchObject({ valid: false, reason: 'sequence' })
    const extra = createCustodyLog('sample-0001', 'vial-17')
    extra.append({ kind: 'collected', collection }, 10_000, vehicle.signer)
    extra.append({ kind: 'transferred', toKeyId: 'courier-1' }, 11_000, vehicle.signer)
    extra.append({ kind: 'received', observedSealId: null }, 12_000, lab.signer)
    expect(verifyCustody(extra.events(), registry, policy)).toEqual({ valid: false, index: 2, reason: 'wrong-receiver' })
    const roles = createCustodyLog('sample-0001', 'vial-17')
    roles.append({ kind: 'collected', collection }, 10_000, courier.signer)
    expect(verifyCustody(roles.events(), registry, policy)).toEqual({ valid: false, index: 0, reason: 'role-not-permitted' })
    const holderless = createCustodyLog('sample-0001', 'vial-17')
    holderless.append({ kind: 'collected', collection }, 10_000, vehicle.signer)
    holderless.append({ kind: 'sealed', sealId: 'seal-1' }, 11_000, operator.signer)
    expect(verifyCustody(holderless.events(), registry, policy)).toEqual({ valid: false, index: 1, reason: 'not-holder' })
    expect(verifyCustody(fullChain(), [vehicle.key, operator.key, courier.key, { ...lab.key, validToMs: 5 * HOUR }], policy)).toEqual({ valid: false, index: 7, reason: 'key-not-valid-at-time' })
    const backwards = createCustodyLog('sample-0001', 'vial-17')
    backwards.append({ kind: 'collected', collection }, 10_000, vehicle.signer)
    backwards.append({ kind: 'sealed', sealId: 'seal-1' }, 9_000, vehicle.signer)
    expect(verifyCustody(backwards.events(), registry, policy)).toEqual({ valid: false, index: 1, reason: 'time-backwards' })
  })

  test('seal and holding-time problems keep the record valid but the sample ineligible', () => {
    expect(verifyCustody(fullChain({ receivedSeal: 'seal-4444' }), registry, policy)).toMatchObject({ valid: true, flags: ['seal-mismatch'], eligibleForAnalysis: false })
    expect(verifyCustody(fullChain({ receivedSeal: null }), registry, policy)).toMatchObject({ valid: true, flags: ['seal-missing'], eligibleForAnalysis: false })
    expect(verifyCustody(fullChain({ openedAtMs: 30 * HOUR }), registry, policy)).toMatchObject({ valid: true, flags: ['hold-time-exceeded'], eligibleForAnalysis: false })
  })

  test('binds the physical sample to a sampling observation of a simulated run', () => {
    const run = simulateEnvironment()
    const observation = run.observations[0]!, link = run.custody[0]!
    const bound = custodyCollection(observation, link, run.calibration.sha256)
    expect(bound.observationCustodySha256).toBe(link.sha256)
    expect(bound.positionSigmaM).toBeGreaterThan(0)
    expect(() => custodyCollection(observation, run.custody[1]!, run.calibration.sha256)).toThrow('does not match')
    const log = createCustodyLog('sample-0002', 'vial-18')
    log.append({ kind: 'collected', collection: bound }, observation.capturedAtMs, vehicle.signer)
    expect(verifyCustody(log.events(), registry, policy)).toMatchObject({ valid: true, state: 'collected', collection: bound })
  })

  test('only a confirmed, sealed water sample opens custody; failed sampling quarantines the container', () => {
    const decide = (scenario: 'nominal' | 'sample-uncertain' | 'sample-loss') => {
      const run = runVehicleSimulation(createSurfaceProfile(scenario), { scenario })
      const index = run.trace.rows.findIndex(row => row.observation.payloadAck !== null)
      const traceSha256 = createHash('sha256').update(JSON.stringify(run.trace.rows.slice(0, index + 1))).digest('hex')
      return decideSampleCustody({ containerId: 'harbour-bottle-001', ack: index < 0 ? null : run.trace.rows[index]!.observation.payloadAck, traceSha256, calibrationSha256: 'c'.repeat(64), positionSigmaM: 0.4 })
    }
    const nominal = decide('nominal')
    expect(nominal.action).toBe('open-custody')
    if (nominal.action === 'open-custody') {
      const log = createCustodyLog('harbour-sample-1', 'harbour-bottle-001')
      log.append({ kind: 'collected', collection: nominal.collection }, nominal.atMs, vehicle.signer)
      expect(verifyCustody(log.events(), registry, policy)).toMatchObject({ valid: true, state: 'collected' })
    }
    expect(decide('sample-uncertain')).toEqual({ action: 'quarantine-container', containerId: 'harbour-bottle-001', reason: 'uncertain-outcome' })
    expect(decide('sample-loss')).toEqual({ action: 'quarantine-container', containerId: 'harbour-bottle-001', reason: 'no-acknowledgement' })
    const ack = { eventId: 'e', taskId: 'sample', operation: 'water-sample' as const, containerId: 'harbour-bottle-001', capturedAtMs: 1, reference: 'r', positionM: [0, 0, 0] as [number, number, number], outcome: 'confirmed' as const, metadata: { containerSealed: false } }
    const base = { containerId: 'harbour-bottle-001', traceSha256: 'd'.repeat(64), calibrationSha256: 'c'.repeat(64), positionSigmaM: 0.4 }
    expect(decideSampleCustody({ ...base, ack }).action).toBe('quarantine-container')
    expect(decideSampleCustody({ ...base, ack: { ...ack, containerId: 'harbour-bottle-002', metadata: { containerSealed: true } } })).toMatchObject({ reason: 'ack-mismatch' })
    expect(decideSampleCustody({ ...base, ack: { ...ack, outcome: 'rejected' } })).toEqual({ action: 'container-unused', containerId: 'harbour-bottle-001', reason: 'rejected' })
  })
})
