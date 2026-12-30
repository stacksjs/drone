import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { setupIncidentDatabase } from './setup'
import type { SectorBoard, SectorCommandInput, SectorReceipt } from '../../../resources/functions/drone/public-safety/access/sector-types'
import type { ExecutionView } from '../../../resources/functions/drone/public-safety/execution/types'
import { examplePublicSafetyConfig } from '../../../resources/functions/drone/public-safety/fixtures'

// Real routes, tokens, permissions, Gates and SQLite, plus the actual simulation Worker.
const { root, database, User } = await setupIncidentDatabase()
const source = resolve(import.meta.dir, '../../..')
await writeFile(join(root, 'app/Gates.ts'), `export { default } from ${JSON.stringify(join(source, 'app/Gates.ts'))}`)
const { initializeAuthorization } = await import('@stacksjs/auth/policy')
await initializeAuthorization()
const { Rbac } = await import('@stacksjs/auth/rbac')
const { createToken } = await import('@stacksjs/auth/tokens')
const { route } = await import('@stacksjs/router')
const { executionOwner } = await import('../../../resources/functions/drone/public-safety/execution/state')
await route.register(join(source, 'routes/api.ts'), { prefix: '/api' })
const server = await route.serve({ hostname: '127.0.0.1', port: 0, nativeRoutes: process.env.INCIDENT_NATIVE_ROUTES === 'true' })
const base = `http://127.0.0.1:${server.port}/api/public-safety/incidents`
type Command = SectorCommandInput extends infer T ? T extends unknown ? Omit<T, 'requestId'> : never : never
type Person = 'lead' | 'north' | 'south' | 'watch' | 'stranger'
try {
  for (const permission of ['public-safety:access', 'public-safety:create']) await Rbac.createPermission(permission, 'web')
  const people = {} as Record<Person, { id: number, token: string }>
  for (const name of ['lead', 'north', 'south', 'watch', 'stranger'] as const) {
    const user = await User.create({ name, email: `${name}@example.invalid`, password: 'temporary-fixture-password' })
    await Rbac.givePermission(user.id, 'public-safety:access', 'web')
    people[name] = { id: user.id, token: (await createToken(user.id, name, ['public-safety:read', 'public-safety:coordinate'], { withRefreshToken: false })).plainTextToken }
  }
  await Rbac.givePermission(people.lead.id, 'public-safety:create', 'web')
  const send = async (method: string, path: string, token: string | null, body?: unknown) => {
    const response = await fetch(base + path, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, ...(body === undefined ? {} : { body: typeof body === 'string' ? body : JSON.stringify(body) }) })
    assert.equal(response.headers.get('cache-control'), 'private, no-store')
    const data = await response.json()
    if (response.status >= 400) { assert.deepEqual(Object.keys(data as object), ['error']); for (const secret of ['SELECT', root]) assert(!JSON.stringify(data).includes(secret)) }
    return { status: response.status, data: data as any }
  }
  const config = examplePublicSafetyConfig()
  config.id = 'sector-wire'
  config.sectors.push({ id: 'far-field', boundary: [[1.5, 1.5], [2.5, 1.5], [2.5, 2.5], [1.5, 2.5]] })
  config.retention.expiresAt = new Date(Date.now() + 86400000).toISOString()
  const near = config.sectorId, far = 'far-field', key = '/sector-wire'
  assert.equal((await send('POST', '', people.lead.token, { config })).status, 201)
  const member = async (name: Person, role: string | null) => {
    const { version } = (await send('GET', key, people.lead.token)).data
    const changed = await send('PUT', `${key}/members`, people.lead.token, { expectedVersion: version, userId: people[name].id, role })
    assert.equal(changed.status, 200, JSON.stringify(changed.data))
    return changed.data.membership.version as number
  }
  const versions = { north: await member('north', 'pilot'), south: await member('south', 'pilot'), watch: await member('watch', 'observer') }
  const board = async (name: Person): Promise<SectorBoard> => { const read = await send('GET', `${key}/sectors`, people[name].token); assert.equal(read.status, 200); return read.data }
  const row = async (id: string, name: Person = 'lead') => (await board(name)).sectors.find(sector => sector.id === id)!
  const change = (name: Person, command: Command, requestId = randomUUID()) => send('POST', `${key}/sectors/change`, people[name].token, { requestId, ...command })
  const act = async (name: Person, command: Command): Promise<SectorReceipt> => { const done = await change(name, command); assert.equal(done.status, 201, `${name} ${JSON.stringify(command)} ${JSON.stringify(done.data)}`); return done.data }
  const on = async (sectorId: string) => ({ sectorId, basis: (await row(sectorId)).basis })
  const offer = async (sectorId: string, to: 'north' | 'south' | 'watch') => act('lead', { kind: 'offer', ...await on(sectorId), recipientUserId: people[to].id, recipientMembershipVersion: versions[to] })

  // Opening is one coordinator decision that covers every configured sector.
  const closed = await board('north')
  assert.equal(closed.opened, false)
  assert.equal(closed.actions.canOpen, false)
  assert.equal((await board('lead')).actions.canOpen, true)
  const opening = { requestId: randomUUID(), chances: [{ sectorId: near, chance: 0.5 }, { sectorId: far, chance: 0.3 }], contactTimeoutSeconds: 60, offerSeconds: 30, maxSectorsPerMember: 1 }
  const open = (name: Person, body: unknown = opening) => send('POST', `${key}/sectors/open`, people[name].token, body)
  assert.equal((await change('lead', { kind: 'contact' })).status, 409, 'No board, no commands')
  assert.equal((await open('north')).status, 403)
  assert.equal((await open('lead', { ...opening, chances: opening.chances.slice(1) })).status, 422)
  assert.equal((await open('lead', { ...opening, chances: [{ sectorId: near, chance: 0.8 }, { sectorId: far, chance: 0.3 }] })).status, 422)
  assert.equal((await open('lead', JSON.stringify(opening).replace('{', '{"requestId":"x",'))).status, 400, 'Duplicate keys are refused')
  assert.equal((await open('lead')).status, 201)
  assert.equal((await open('lead')).status, 200, 'An exact repeat returns the first result')
  assert.equal((await open('lead', { ...opening, requestId: randomUUID() })).status, 409)
  assert.equal((await send('GET', `${key}/sectors`, null)).status, 401)
  assert.equal((await send('GET', `${key}/sectors`, people.stranger.token)).status, 403)
  assert.equal((await send('GET', `${key}/sectors?all=1`, people.lead.token)).status, 422)
  const readOnly = (await createToken(people.north.id, 'read only', ['public-safety:read'], { withRefreshToken: false })).plainTextToken
  assert.equal((await send('POST', `${key}/sectors/change`, readOnly, { requestId: randomUUID(), kind: 'contact' })).status, 403)
  console.log('PASS only the coordinator opens a complete board, once')

  // An offer assigns nothing, and only the named member can take it.
  await offer(near, 'north')
  assert.deepEqual([(await row(near)).status, (await row(near)).owner], ['offered', null])
  assert.equal((await change('south', { kind: 'accept', ...await on(near) })).status, 409)
  assert.equal((await change('north', { kind: 'offer', ...await on(near), recipientUserId: people.north.id, recipientMembershipVersion: versions.north })).status, 403)
  assert.equal((await change('lead', { kind: 'offer', ...await on(far), recipientUserId: people.lead.id, recipientMembershipVersion: 1 })).status, 409, 'A coordinator cannot own a sector')
  assert.equal((await change('lead', { kind: 'offer', ...await on(far), recipientUserId: people.stranger.id, recipientMembershipVersion: 1 })).status, 409)
  const accept: Command = { kind: 'accept', ...await on(near) }, acceptId = randomUUID()
  assert.equal((await change('north', accept, acceptId)).status, 201)
  const again = await change('north', accept, acceptId)
  assert.deepEqual([again.status, again.data.replayed], [200, true])
  assert.equal((await change('south', accept, acceptId)).status, 409, 'Another person cannot reuse a request')
  assert.equal((await change('north', { kind: 'report', ...await on(near), coverage: 1 }, acceptId)).status, 409, 'Changed content under one request ID conflicts')
  assert.deepEqual((await row(near)).owner, { mine: false, userId: people.north.id })
  assert.deepEqual((await row(near, 'north')).owner, { mine: true, userId: people.north.id })
  assert.deepEqual((await row(near, 'watch')).owner, { mine: false, userId: null }, 'Other members see that a sector is held, not by whom')
  await offer(far, 'north')
  assert.deepEqual((await row(far, 'north')).actions, ['decline'], 'Accept is not offered to a member who is full')
  assert.equal((await change('north', { kind: 'accept', ...await on(far) })).status, 409, 'One sector per member was declared')
  await act('north', { kind: 'decline', ...await on(far) })
  console.log('PASS offers assign nothing until the named member accepts')

  // Handover: north keeps the sector and can report until south accepts.
  const seen = await on(near)
  await offer(near, 'south')
  await act('north', { kind: 'report', ...await on(near), coverage: 0.5 })
  const reported = await row(near)
  assert.equal(reported.offer?.userId, people.south.id)
  assert.equal(reported.owner?.userId, people.north.id)
  assert(Math.abs(reported.detected - (1 - Math.exp(-0.5))) < 1e-12)
  await act('south', { kind: 'accept', ...await on(near) })
  assert.equal((await row(near)).owner?.userId, people.south.id)
  assert.equal((await change('lead', { kind: 'revoke', ...seen })).status, 409, 'A decision made on an older owner never lands on the new one')
  assert.equal((await change('north', { kind: 'report', ...await on(near), coverage: 1 })).status, 409)
  console.log('PASS handover has no gap, and stale decisions conflict')

  // A find pauses offers until the coordinator has reviewed exactly that find.
  await act('south', { kind: 'find', ...await on(near) })
  const paused = await board('lead')
  assert.deepEqual([paused.findUnderReview, paused.actions.canResumeSearch], [true, true])
  assert.equal((await change('lead', { kind: 'offer', ...await on(far), recipientUserId: people.north.id, recipientMembershipVersion: versions.north })).status, 409)
  assert.equal((await change('south', { kind: 'resume-search', basis: paused.findBasis! })).status, 403)
  assert.equal((await change('lead', { kind: 'resume-search', basis: paused.findBasis! - 1 })).status, 409)
  await act('lead', { kind: 'resume-search', basis: paused.findBasis! })
  assert.equal((await board('lead')).findUnderReview, false)
  console.log('PASS a find pauses new responsibility until it is reviewed')

  // Lost contact is shown and never reassigned.
  const now = Date.now
  try {
    Date.now = () => now() + 61_000
    assert.deepEqual([(await row(near)).status, (await row(near)).owner?.userId], ['out-of-contact', people.south.id])
  }
  finally { Date.now = now }
  await act('south', { kind: 'contact' })
  assert.equal((await row(near)).status, 'assigned')

  // Searching: only the responsible member may start, and revoking them stops the run.
  const execution = async (name: Person) => {
    const { scope } = (await send('GET', `${key}/workspace`, people[name].token)).data as { scope: string }
    return { scope, start: () => send('POST', `${key}/workspace/execution`, people[name].token, { intent: randomUUID(), scope, scenario: 'nominal', seconds: 100 }) }
  }
  assert.equal((await (await execution('north')).start()).status, 409)
  assert.equal((await (await execution('lead')).start()).status, 409, 'The coordinator is not responsible for the sector')
  assert.equal(executionOwner().slot, null)
  const run = await execution('south'), started = await run.start()
  assert.equal(started.status, 202, JSON.stringify(started.data))
  await act('lead', { kind: 'revoke', ...await on(near) })
  let view: ExecutionView | null = null
  for (let n = 0; n < 40; n++) {
    view = (await send('GET', `${key}/workspace/execution?scope=${run.scope}`, people.south.token)).data
    if (view?.reason === 'authority-unavailable') break
    await Bun.sleep(100)
  }
  assert.equal(view?.reason, 'authority-unavailable', JSON.stringify(view))
  assert.equal((await (await execution('south')).start()).status, 409)
  console.log('PASS only the responsible member can search, and revoking stops the run')

  // An offer to someone who then left is over. Nobody was responsible, so nobody's membership ended.
  await offer(far, 'north')
  await member('north', null)
  assert.deepEqual([(await row(far)).status, (await row(far)).owner], ['unassigned', null])
  await act('lead', { kind: 'withdraw', ...await on(far) })
  versions.north = await member('north', 'pilot')

  // A removed member keeps showing as the last holder; coming back restores nothing.
  await offer(far, 'north')
  await act('north', { kind: 'accept', ...await on(far) })
  await member('north', null)
  assert.deepEqual([(await row(far)).status, (await row(far)).owner?.userId], ['membership-ended', people.north.id])
  assert.equal((await change('north', { kind: 'report', ...await on(far), coverage: 1 })).status, 403)
  versions.north = await member('north', 'pilot')
  assert.equal((await row(far)).status, 'membership-ended')
  assert.equal((await change('north', { kind: 'report', ...await on(far), coverage: 1 })).status, 409)
  await act('lead', { kind: 'revoke', ...await on(far) })
  assert.equal((await row(far)).status, 'unassigned')
  console.log('PASS a returning member does not inherit an earlier responsibility')

  // Same history through the audit and the workspace, and tampering refuses the board.
  const audit = (await send('GET', `${key}/audit`, people.lead.token)).data.entries as { action: string, actorId: number }[]
  assert.equal(audit.filter(entry => entry.action === 'sector-board-opened').length, 1)
  const total = (await board('lead')).events
  assert.equal(audit.filter(entry => entry.action === 'sector-board-changed').length, total)
  assert.deepEqual((await send('GET', `${key}/workspace`, people.watch.token)).data.sectors, await board('watch'))
  const rows = await database.db.primary.selectFrom('public_safety_audits').selectAll().where('action', '=', 'sector-board-changed').orderBy('sequence', 'asc').execute()
  const victim = rows[1]!
  for (const details of ['{', victim.details_json.replace('"accept"', '"release"'), victim.details_json.replace('"sector":0', '"sector":7')]) {
    assert.notEqual(details, victim.details_json)
    await database.db.primary.updateTable('public_safety_audits').set({ details_json: details }).where('id', '=', victim.id).execute()
    assert.equal((await send('GET', `${key}/sectors`, people.lead.token)).status, 409)
  }
  await database.db.primary.updateTable('public_safety_audits').set({ details_json: victim.details_json }).where('id', '=', victim.id).execute()
  assert.equal((await board('lead')).events, total)

  // Closing ends every change and keeps the history readable.
  const { version } = (await send('GET', key, people.lead.token)).data
  assert.equal((await send('POST', `${key}/close`, people.lead.token, { expectedVersion: version })).status, 200)
  assert.equal((await change('south', { kind: 'contact' })).status, 409)
  const final = await board('lead')
  assert(final.opened && final.sectors.every(sector => sector.actions.length === 0) && !final.actions.canCheckIn)
  console.log('PASS native sector responsibility')
}
finally {
  await server.stop(true)
  await database.closeDatabaseConnection()
}
