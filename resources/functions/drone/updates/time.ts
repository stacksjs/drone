import { createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto'
import { existsSync, linkSync, lstatSync, unlinkSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { parseJsonText } from '@stacksjs/router/json'
import { directory, regularFile, sha256, syncDirectory, writeExclusive } from './files'
import { object } from './metadata'

/** Carries one request to an independent time authority and brings its signed statement back. */
export interface RuntimeTimeExchange { exchange: (request: Uint8Array) => Promise<Uint8Array> }
export interface RuntimeSignedTime {
  /** Names the exact statement in the store's history. */
  source: string
  timeMs: number
  uncertaintyMs: number
  request: string
  statement: string
  /** Latest possible current time. Expiry is judged by this, so a slow exchange can only expire metadata sooner. */
  read: () => Date
}

export const maximumTimeUncertaintyMs = 60_000
export const maximumTimeExchangeMs = 600_000
/** A sleeping host stops the monotonic clock, and a stepped clock moves only the wall clock. */
const clockDisagreementMs = 5000
const maximumTimeMs = 253402300799000
const messageLimit = 4096
const spki = Buffer.from('302a300506032b6570032100', 'hex')

export function timeAuthorityKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw new Error('A time authority is a 32-byte Ed25519 public key in lowercase hex')
  return value
}
function exact(bytes: Uint8Array | string, schema: string, keys: string[]) {
  if (bytes.length < 1 || bytes.length > messageLimit) throw new Error('Invalid time message size')
  const item = object(parseJsonText(typeof bytes === 'string' ? bytes : Buffer.from(bytes).toString('utf8'), { rejectDuplicateKeys: true }))
  if (item.schema !== schema || Object.keys(item).length !== keys.length + 1 || !keys.every(key => Object.hasOwn(item, key))) throw new Error('Unsupported time message')
  return item
}
function timeRequest(bytes: Uint8Array | string) {
  const item = exact(bytes, 'drone-time-request-v1', ['storeId', 'nonce'])
  if (typeof item.storeId !== 'string' || !/^[a-f0-9]{32}$/.test(item.storeId) || typeof item.nonce !== 'string' || !/^[a-f0-9]{64}$/.test(item.nonce)) throw new Error('Invalid time request')
  return { storeId: item.storeId, nonce: item.nonce }
}
/** The label keeps this signature from ever being valid for another kind of message. */
const signedBytes = (requestSha256: string, timeMs: number, uncertaintyMs: number) => Buffer.from(`drone-time-statement-v1\n${requestSha256}\n${timeMs}\n${uncertaintyMs}\n`)

/** Check a statement against the exact request it answers and the pinned key. This does not say when it was made. */
export function verifyRuntimeTime(options: { authority: string, storeId: string, request: string, statement: string }) {
  if (timeRequest(options.request).storeId !== options.storeId) throw new Error('Time request belongs to another update store')
  const item = exact(options.statement, 'drone-time-statement-v1', ['requestSha256', 'timeMs', 'uncertaintyMs', 'signature'])
  const { requestSha256, timeMs, uncertaintyMs, signature } = item
  if (requestSha256 !== sha256(Buffer.from(options.request))) throw new Error('Time statement answers another request')
  if (!Number.isSafeInteger(timeMs) || (timeMs as number) < 1 || (timeMs as number) > maximumTimeMs || !Number.isSafeInteger(uncertaintyMs) || (uncertaintyMs as number) < 0 || (uncertaintyMs as number) > maximumTimeUncertaintyMs || typeof signature !== 'string' || !/^[a-f0-9]{128}$/.test(signature)) throw new Error('Invalid time statement')
  const key = createPublicKey({ key: Buffer.concat([spki, Buffer.from(timeAuthorityKey(options.authority), 'hex')]), format: 'der', type: 'spki' })
  if (!verify(null, signedBytes(requestSha256 as string, timeMs as number, uncertaintyMs as number), key, Buffer.from(signature, 'hex'))) throw new Error('Time statement signature is not from the pinned authority')
  return { timeMs: timeMs as number, uncertaintyMs: uncertaintyMs as number }
}

/** Elapsed time by the monotonic clock, refused when the wall clock tells a different story. */
function stopwatch() {
  const monotonic = performance.now(), wall = Date.now()
  return () => {
    const elapsed = performance.now() - monotonic, moved = Date.now() - wall
    if (Math.abs(moved - elapsed) > clockDisagreementMs) throw new Error('The host slept or its clock was changed during a signed time exchange')
    return Math.ceil(Math.max(elapsed, moved))
  }
}

/** Ask the pinned authority for the time. The statement was made after the request, so its age is bounded here. */
export async function acquireRuntimeTime(options: { authority: string, storeId: string, exchange: RuntimeTimeExchange['exchange'] }): Promise<Readonly<RuntimeSignedTime>> {
  const authority = timeAuthorityKey(options.authority), elapsed = stopwatch()
  const request = `${JSON.stringify({ schema: 'drone-time-request-v1', storeId: options.storeId, nonce: randomBytes(32).toString('hex') })}\n`
  const answer = await options.exchange(Buffer.from(request))
  if (!(answer instanceof Uint8Array) || answer.length > messageLimit) throw new Error('Invalid time message size')
  const statement = Buffer.from(answer).toString('utf8')
  const { timeMs, uncertaintyMs } = verifyRuntimeTime({ authority, storeId: options.storeId, request, statement })
  if (elapsed() > maximumTimeExchangeMs) throw new Error('The signed time statement took too long')
  return Object.freeze({
    source: `signed-time:${sha256(Buffer.from(statement))}`,
    timeMs,
    uncertaintyMs,
    request,
    statement,
    read: () => {
      const age = elapsed()
      if (age > maximumTimeExchangeMs) throw new Error('The signed time statement took too long')
      return new Date(timeMs + uncertaintyMs + age)
    },
  })
}

/** Runs on the independent machine whose clock is trusted. It never needs the store or its enrollment. */
export function signRuntimeTime(options: { request: Uint8Array, privateKey: string | Buffer, uncertaintyMs: number, now?: () => number }): string {
  timeRequest(options.request)
  const key = createPrivateKey(options.privateKey), timeMs = (options.now ?? Date.now)(), { uncertaintyMs } = options
  if (key.asymmetricKeyType !== 'ed25519') throw new Error('A time authority needs an Ed25519 key')
  if (!Number.isSafeInteger(timeMs) || timeMs < 1 || timeMs > maximumTimeMs || !Number.isSafeInteger(uncertaintyMs) || uncertaintyMs < 0 || uncertaintyMs > maximumTimeUncertaintyMs) throw new Error('Invalid signed time or uncertainty')
  const requestSha256 = sha256(options.request)
  return `${JSON.stringify({ schema: 'drone-time-statement-v1', requestSha256, timeMs, uncertaintyMs, signature: sign(null, signedBytes(requestSha256, timeMs, uncertaintyMs), key).toString('hex') })}\n`
}
/** Create the authority's key on its own machine. Only the returned public key goes to update stores. */
export function createTimeAuthority(output: string): Readonly<{ schema: 'drone-time-authority-v1', publicKey: string }> {
  const path = resolve(output), pair = generateKeyPairSync('ed25519')
  directory(dirname(path))
  writeExclusive(path, Buffer.from(pair.privateKey.export({ format: 'pem', type: 'pkcs8' })))
  syncDirectory(dirname(path))
  return Object.freeze({ schema: 'drone-time-authority-v1', publicKey: pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex') })
}
/** Answer one request file. The statement appears complete or not at all. */
export function signRuntimeTimeFile(options: { request: string, key: string, uncertaintyMs: number, output: string }) {
  const output = resolve(options.output), dir = dirname(output), keyPath = resolve(options.key)
  directory(dir)
  if (existsSync(output)) throw new Error('Time statement output already exists')
  const partial = join(dir, `.${basename(output)}.${randomBytes(8).toString('hex')}.partial`)
  const privateKey = regularFile(keyPath, messageLimit, { ownerOnly: true, ownerError: 'Time authority private key must be an owner-only regular file' })
  const statement = signRuntimeTime({ request: regularFile(resolve(options.request), messageLimit), privateKey, uncertaintyMs: options.uncertaintyMs })
  writeExclusive(partial, Buffer.from(statement))
  try {
    try { linkSync(partial, output) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new Error('Time statement output already exists')
      throw error
    }
    syncDirectory(dir)
  }
  finally {
    try { unlinkSync(partial) }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
  }
  return JSON.parse(statement) as Record<string, unknown>
}

function sleepAbortable(ms: number, signal?: AbortSignal): Promise<void> {
  if (signal?.aborted) return Promise.reject(new Error('Time exchange cancelled'))
  return new Promise((resolvePromise, reject) => {
    const onAbort = () => {
      clearTimeout(timer)
      reject(new Error('Time exchange cancelled'))
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort)
      resolvePromise()
    }, ms)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

/** Exchange over files in a private directory. It can be a mounted drive or watched by any transport. */
export function directoryTimeExchange(path: string, options: { timeoutMs?: number, signal?: AbortSignal, onRequest?: (paths: { request: string, statement: string }) => void | Promise<void> } = {}): RuntimeTimeExchange {
  const base = resolve(path), timeoutMs = options.timeoutMs ?? maximumTimeExchangeMs
  if (!Number.isFinite(timeoutMs) || timeoutMs < 0 || timeoutMs > maximumTimeExchangeMs) {
    throw new RangeError('Invalid time exchange timeout')
  }
  return {
    async exchange(request) {
      if (options.signal?.aborted) throw new Error('Time exchange cancelled')
      directory(base)
      const dirStat = lstatSync(base)
      if ((dirStat.mode & 0o077) !== 0) throw new Error('Time exchange directory must be private (0700)')
      const name = timeRequest(request).nonce.slice(0, 16), paths = { request: join(base, `${name}.request.json`), statement: join(base, `${name}.statement.json`) }
      const started = performance.now()
      writeExclusive(paths.request, request); syncDirectory(base)
      try {
        await options.onRequest?.(paths)
        for (;;) {
          if (options.signal?.aborted) throw new Error('Time exchange cancelled')
          try { return regularFile(paths.statement, messageLimit, { ownerOnly: true, ownerError: 'Time statement must be an owner-only regular file' }) }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
          if (performance.now() - started > timeoutMs) throw new Error('No signed time statement arrived in time')
          await sleepAbortable(100, options.signal)
        }
      }
      finally {
        try { unlinkSync(paths.request) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        try { unlinkSync(paths.statement) }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
        syncDirectory(base)
      }
    },
  }
}
