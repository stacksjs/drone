import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import type { IncidentPurpose } from '../../../resources/functions/drone/public-safety/types'
import { examplePublicSafetyConfig } from '../../../resources/functions/drone/public-safety/fixtures'
import { simulatePublicSafety } from '../../../resources/functions/drone/public-safety/runtime'
import { retainedPreview } from '../../helpers/public-safety-retained'
import { setupIncidentDatabase } from './setup'

const { database, User } = await setupIncidentDatabase()
const access = await import('../../../resources/functions/drone/public-safety/access/service')
const records = await import('../../../resources/functions/drone/public-safety/access/records')
const retention = await import('../../../resources/functions/drone/public-safety/retention/service')
const { incidentAbilities } = await import('../../../resources/functions/drone/public-safety/access/types')
const { publicSafetyCreateGate, publicSafetyIncidentGate } = await import('../../../resources/functions/drone/public-safety/access/policy')
const { publicSafetyRetentionGate } = await import('../../../resources/functions/drone/public-safety/retention/policy')
const { Gate } = await import('@stacksjs/auth/gate')
const { Rbac } = await import('@stacksjs/auth/rbac')
const { createToken } = await import('@stacksjs/auth/tokens')
const { enhanceRequest, runWithRequest } = await import('@stacksjs/router')
const { setAmbientRequestContext } = await import('@stacksjs/router/request-context')
setAmbientRequestContext(true)
Gate.define('public-safety:create', publicSafetyCreateGate)
for (const ability of incidentAbilities) Gate.define(`public-safety:${ability}`, (user, key) => publicSafetyIncidentGate(user, key, ability))
for (const ability of ['read', 'manage', 'revoke'] as const) Gate.define(`public-safety:retention-${ability}`, (user, key) => publicSafetyRetentionGate(user, key, ability))
const status = (code: number) => (error: unknown) => error instanceof access.PublicSafetyAccessError && error.status === code
const people = ['coordinator', 'pilot', 'observer', 'reviewer', 'evidence-custodian', 'outsider'] as const
type Person = typeof people[number]

try {
  for (const permission of ['public-safety:access', 'public-safety:create']) await Rbac.createPermission(permission, 'web')
  const accounts = {} as Record<Person, { id: number, token: string }>
  for (const person of people) {
    const user = await User.create({ name: `Purpose ${person}`, email: `purpose-${person}@example.invalid`, password: 'temporary-fixture-password' })
    await Rbac.givePermission(user.id, 'public-safety:access', 'web')
    if (person === 'coordinator') await Rbac.givePermission(user.id, 'public-safety:create', 'web')
    accounts[person] = { id: user.id, token: (await createToken(user.id, 'purpose fixture', ['public-safety:read', 'public-safety:coordinate'], { withRefreshToken: false })).plainTextToken }
  }
  const as = <T>(person: Person, work: () => Promise<T>) => runWithRequest(enhanceRequest(new Request('https://incident.invalid/api/public-safety/incidents', { headers: { authorization: `Bearer ${accounts[person].token}` } }) as Parameters<typeof enhanceRequest>[0]), work)
  const configFor = (purpose: IncidentPurpose, id: string) => {
    const config = examplePublicSafetyConfig(purpose)
    config.id = id
    config.retention.expiresAt = new Date(Date.now() + 86400000).toISOString()
    return config
  }

  // Police observation is the only purpose that cannot start without a named authority.
  await as('coordinator', async () => {
    const police = configFor('lawful-police-observation', 'police-without-authority')
    police.purposeAuthority = { status: 'unqualified', reference: null }
    await assert.rejects(() => access.createPublicSafetyIncident({ config: police }), status(422))
    police.purposeAuthority = { status: 'unqualified', reference: 'not-yet-approved' }
    await assert.rejects(() => access.createPublicSafetyIncident({ config: police }), status(422))
    await assert.rejects(() => access.readPublicSafetyIncident(police.id), status(404))
    const rescue = configFor('search-and-rescue', 'rescue-without-authority')
    rescue.purposeAuthority = { status: 'unqualified', reference: null }
    assert.equal((await access.createPublicSafetyIncident({ config: rescue })).version, 1)
  })

  for (const purpose of ['search-and-rescue', 'fire-observation', 'disaster-assessment', 'lawful-police-observation'] as const) {
    const config = configFor(purpose, `use-${purpose.split('-')[0]}`), key = config.id
    const recording = simulatePublicSafety({ config, seconds: 16 }), capture = recording.survey.captures[0]!, support = recording.captures[0]!.support
    const at = (index: number) => ({ x: index % capture.width, y: Math.floor(index / capture.width) })
    const version = () => as('coordinator', async () => (await access.readPublicSafetyIncident(key)).version)
    await as('coordinator', async () => {
      const tooLong = structuredClone(config)
      tooLong.retention.expiresAt = new Date(Date.now() + 367 * 86400000).toISOString()
      await assert.rejects(() => access.createPublicSafetyIncident({ config: tooLong }), status(422))
      await access.createPublicSafetyIncident({ config })
      for (const role of ['pilot', 'observer', 'reviewer', 'evidence-custodian'] as const) await access.changePublicSafetyMembership(key, { expectedVersion: (await access.readPublicSafetyIncident(key)).version, userId: accounts[role].id, role })
    })

    // Access: members read, others do not, and only custody roles read the audit.
    for (const person of people) {
      if (person === 'outsider') await assert.rejects(() => as(person, () => access.readPublicSafetyIncident(key)), status(403))
      else assert.equal((await as(person, () => access.readPublicSafetyIncident(key))).purpose, purpose)
      const audit = () => as(person, () => access.readPublicSafetyAudit(key))
      if (person === 'coordinator' || person === 'evidence-custodian') assert((await audit()).entries.length > 0)
      else await assert.rejects(audit, status(403))
    }

    // Evidence and review: a pilot registers it, an observer annotates it and a different person reviews it.
    const expectedVersion = await version()
    await assert.rejects(() => as('observer', () => records.registerPublicSafetySource(key, { expectedVersion, recording })), status(403))
    const { source } = await as('pilot', () => records.registerPublicSafetySource(key, { expectedVersion, recording }))
    const note = { expectedVersion: await version(), sourceDigest: source.digest, captureId: capture.id, modality: 'thermal' as const, note: 'Warm pixel', uncertaintyNote: 'Synthetic source' }
    const seen = support.indexOf(1), masked = support.indexOf(2)
    assert(seen >= 0)
    // Privacy: a pixel inside a no-observe zone was never stored, so nobody can annotate it.
    if (masked >= 0) await assert.rejects(() => as('observer', () => records.appendPublicSafetyObservation(key, { ...note, pixel: at(masked) })), status(422))
    assert(recording.captures.some(c => c.support.includes(2)), `${purpose} must exercise a no-observe zone`)
    for (const c of recording.captures) c.support.forEach((s, i) => { if (s === 2) assert.equal(c.thermalCentiKelvin[i], 0) })
    const { observation } = await as('observer', () => records.appendPublicSafetyObservation(key, { ...note, pixel: at(seen) }))
    const review = { expectedVersion: await version(), sourceDigest: source.digest, previousReviewId: null, disposition: 'unresolved' as const, note: 'Needs a person on the ground' }
    for (const person of ['pilot', 'observer', 'outsider'] as const) await assert.rejects(() => as(person, () => records.appendPublicSafetyReview(key, observation.id, review)), status(403))
    const reviewed = await as('reviewer', () => records.appendPublicSafetyReview(key, observation.id, review))
    assert.equal(reviewed.review.actorId, accounts.reviewer.id)
    assert.equal(reviewed.review.selfReview, false)

    // Retention: custody roles enroll and hold, and a hold never reopens expired content.
    await assert.rejects(() => as('reviewer', () => retention.previewPublicSafetyRetention(key)), status(403))
    const preview = retainedPreview(await as('evidence-custodian', () => retention.previewPublicSafetyRetention(key)))
    assert.deepEqual(preview.counts, { sources: 1, observations: 1, reviews: 1 })
    const enrolled = await as('evidence-custodian', () => retention.enrollPublicSafetyRetention(key, { expectedVersion: preview.incidentVersion, policyVersion: 'local-managed-v1', inventoryDigest: preview.inventoryDigest, requestId: randomUUID() }))
    const held = await as('evidence-custodian', () => retention.reviewPublicSafetyRetentionHold(key, { expectedRetentionVersion: enrolled.scope.version, decision: 'retain', caseReference: 'case:purpose', reviewDueAt: new Date(Date.now() + 3600000).toISOString(), requestId: randomUUID() }))
    assert.equal(held.scope.holdState, 'held')
    const realNow = Date.now
    try {
      Date.now = () => realNow() + 2 * 86400000
      for (const person of ['coordinator', 'reviewer', 'evidence-custodian'] as const) await assert.rejects(() => as(person, () => access.readPublicSafetyIncident(key)), (error: unknown) => error instanceof access.PublicSafetyAccessError && [401, 404].includes(error.status))
    }
    finally { Date.now = realNow }
    assert.equal((await as('coordinator', () => access.readPublicSafetyIncident(key))).status, 'active')
  }
  console.log('PASS access evidence review privacy and retention apply to every incident purpose')
}
finally { await database.closeDatabaseConnection() }
