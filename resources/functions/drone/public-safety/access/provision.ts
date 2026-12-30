import { constants } from 'node:fs'
import { lstat, mkdir, open, rmdir, unlink } from 'node:fs/promises'
import { resolve } from 'node:path'
import { createBqbRbacStore } from '@stacksjs/auth/rbac-store-bqb'
import { flushRbacCache } from '@stacksjs/auth/rbac'
import { createToken } from '@stacksjs/auth/tokens'
import { writeTransaction } from '@stacksjs/database/runtime'
import { isDatabaseBusy } from './errors'

export interface IncidentAccessProvision {
  userId: number
  mode: 'read' | 'coordinate'
  createIncidents: boolean
  minutes: number
  output: string
}
/** Local database-administrator operation. Never expose this function through HTTP or a browser barrel. */
export async function provisionIncidentAccess(input: IncidentAccessProvision) {
  if (!input || !Number.isSafeInteger(input.userId) || input.userId < 1 || !['read', 'coordinate'].includes(input.mode) || typeof input.createIncidents !== 'boolean' || (input.createIncidents && input.mode !== 'coordinate') || !Number.isInteger(input.minutes) || input.minutes < 1 || input.minutes > 60 || typeof input.output !== 'string' || !input.output.trim()) throw new TypeError('Access requires a positive user ID, read or coordinate mode, 1..60 minutes and a new output directory; creation requires coordinate mode')
  const { userId, mode, createIncidents, minutes } = input
  const root = resolve(input.output), tokenPath = resolve(root, 'token.json')
  const scopes = mode === 'coordinate' ? ['public-safety:read', 'public-safety:coordinate'] : ['public-safety:read']
  const permissions = createIncidents ? ['public-safety:access', 'public-safety:create'] : ['public-safety:access']
  // Reserve exclusive private output before granting anything. Existing paths are never replaced.
  await mkdir(root, { mode: 0o700 })
  const directoryIdentity = await lstat(root)
  let published = false, fileIdentity: { dev: number, ino: number } | undefined, mintedTokenId: number | undefined
  let newlyGrantedPermissionIds: number[] = []
  let primaryError: unknown = undefined
  try {
    const file = await open(tokenPath, 'wx', 0o600)
    try {
      fileIdentity = await file.stat()
      const { minted, added } = await writeTransaction(async tx => {
        const user = await tx.selectFrom('users').select('id').where('id', '=', userId).executeTakeFirst()
        if (!user) throw new TypeError('Native user does not exist')
        const store = createBqbRbacStore()
        const existingDirect = new Set((await store.getUserDirectPermissions(userId)).map(permission => permission.id))
        const newlyAdded: number[] = []
        for (const name of permissions) {
          const permission = await store.findPermissionByName(name, 'web') ?? await store.createPermission(name, 'web')
          if (!existingDirect.has(permission.id)) {
            await store.assignPermissionToUser(userId, permission.id)
            newlyAdded.push(permission.id)
          }
        }
        const created = await createToken(userId, 'public-safety-operator', scopes, { expiresInMinutes: minutes, withRefreshToken: false })
        return { minted: created, added: newlyAdded }
      }, { retries: 0 })
      newlyGrantedPermissionIds = added
      mintedTokenId = minted.accessToken.id
      // Write and sync token.json only after DB COMMIT so retries or rollbacks never duplicate or orphan credentials.
      await file.writeFile(`${JSON.stringify({ userId, tokenType: 'Bearer', token: minted.plainTextToken, scopes, expiresInSeconds: minted.expiresIn })}\n`)
      await file.sync()
      const dirHandle = await open(root, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0))
      try { await dirHandle.sync() }
      catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code !== 'EINVAL' && code !== 'EBADF' && code !== 'EROFS' && code !== 'EPERM') throw error
      }
      finally { await dirHandle.close() }
      published = true
      flushRbacCache()
      return { userId, tokenId: minted.accessToken.id, scopes, grantedPermissions: permissions, expiresInSeconds: minted.expiresIn, tokenPath }
    }
    finally { await file.close() }
  }
  catch (error) {
    primaryError = error
    throw error
  }
  finally {
    if (!published) {
      let rollbackError: unknown = undefined
      if (mintedTokenId !== undefined || newlyGrantedPermissionIds.length > 0) {
        const tokenId = mintedTokenId
        const toRevoke = [...newlyGrantedPermissionIds]
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            await writeTransaction(async tx => {
              if (tokenId !== undefined) await tx.deleteFrom('oauth_access_tokens').where('id', '=', tokenId).execute()
              if (toRevoke.length > 0) {
                const store = createBqbRbacStore()
                for (const permissionId of toRevoke) await store.removePermissionFromUser(userId, permissionId)
              }
            }, { retries: 0 })
            rollbackError = undefined
            break
          }
          catch (err) {
            rollbackError = err
            if (attempt < 2 && isDatabaseBusy(err)) {
              await new Promise(resolve => setTimeout(resolve, 25 * (attempt + 1)))
              continue
            }
            break
          }
        }
        flushRbacCache()
      }
      const currentFile = await lstat(tokenPath).catch(() => null)
      if (fileIdentity && currentFile?.dev === fileIdentity.dev && currentFile.ino === fileIdentity.ino) await unlink(tokenPath).catch(() => {})
      const currentDirectory = await lstat(root).catch(() => null)
      if (currentDirectory?.dev === directoryIdentity.dev && currentDirectory.ino === directoryIdentity.ino) await rmdir(root).catch(() => {})
      if (rollbackError !== undefined) {
        throw new AggregateError(
          primaryError !== undefined ? [primaryError, rollbackError] : [rollbackError],
          `Provisioning failed and compensating revocation failed for tokenId=${mintedTokenId ?? 'unknown'}; revoke manually`,
        )
      }
    }
  }
}
