import { createPublicKey } from 'node:crypto'
import { parseJsonText } from '@stacksjs/router/json'
import { canonicalize } from '@tufjs/canonical-json'
import { sha256 } from './files'

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid signed runtime metadata')
  return value as Record<string, unknown>
}
export function validateMetadata(bytes: Buffer) {
  const signed = object(object(parseJsonText(bytes.toString('utf8'), { rejectDuplicateKeys: true })).signed)
  if (!Number.isSafeInteger(signed.version) || (signed.version as number) < 1) throw new Error('TUF metadata requires a positive safe integer version')
  // Date accepts invalid calendar dates and produces NaN for malformed input. Validate the
  // specified UTC calendar representation before the SDK performs its expiry comparison.
  const expires = signed.expires
  if (typeof expires !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(expires) || !Number.isFinite(Date.parse(expires)) || new Date(expires).toISOString().replace('.000Z', 'Z') !== expires) throw new Error('TUF metadata requires a valid UTC expiration date')
  const delegations = signed._type === 'targets' && signed.delegations !== undefined ? object(signed.delegations) : undefined
  if (delegations && Object.hasOwn(delegations, 'succinct_roles')) throw new Error('TUF succinct_roles delegations are unsupported by policy')
  const keys = signed._type === 'root' ? object(signed.keys) : delegations ? object(delegations.keys) : undefined
  // The SDK verifies signatures by key ID but does not recompute the ID. Reject arbitrary
  // identifier aliases by binding each declared ID to the canonical key object and ensuring
  // distinct underlying cryptographic keys across encodings (e.g. hex vs PEM).
  const keyIdentities = new Map<string, string>()
  const seenIdentities = new Set<string>()
  for (const [id, key] of Object.entries(keys ?? {})) {
    if (id !== sha256(Buffer.from(canonicalize(object(key))))) throw new Error('TUF key identifier does not match canonical key data')
    const identity = publicKeyIdentity(key)
    if (seenIdentities.has(identity)) throw new Error('TUF metadata declares duplicate cryptographic public key under distinct keyids')
    seenIdentities.add(identity)
    keyIdentities.set(id, identity)
  }
  if (delegations && !Array.isArray(delegations.roles)) throw new Error('TUF delegations.roles must be an array')
  const roleEntries: unknown[] = signed._type === 'root'
    ? Object.values(object(signed.roles))
    : delegations
      ? delegations.roles as unknown[]
      : []
  const delegatedNames = new Set<string>()
  for (const entry of roleEntries) {
    const role = object(entry)
    if (signed._type === 'targets') {
      const name = role.name
      if (typeof name !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,179}$/.test(name) || ['root', 'timestamp', 'snapshot', 'targets'].includes(name) || delegatedNames.has(name)) {
        throw new Error('TUF delegated role name must be a unique lowercase non-top-level identifier')
      }
      delegatedNames.add(name)
    }
    if (!Array.isArray(role.keyids)) throw new Error('TUF role keyids must be an array')
    const seenRoleKeyIds = new Set<string>()
    const roleIdentities = new Map<string, string>()
    for (const rawId of role.keyids) {
      if (typeof rawId !== 'string') throw new Error('TUF role keyids must be strings')
      if (seenRoleKeyIds.has(rawId)) throw new Error('TUF role declares duplicate keyid')
      seenRoleKeyIds.add(rawId)
      const identity = keyIdentities.get(rawId)
      if (!identity) throw new Error('TUF role references unknown keyid')
      const previousId = roleIdentities.get(identity)
      if (previousId && previousId !== rawId) throw new Error('TUF role reuses the same cryptographic key across keyids')
      roleIdentities.set(identity, rawId)
    }
    if (typeof role.threshold !== 'number' || !Number.isSafeInteger(role.threshold) || role.threshold < 1 || role.threshold > seenRoleKeyIds.size) {
      throw new Error('TUF role threshold must be between 1 and its unique key count')
    }
  }
}

/** The same key can be written as hex or PEM, under different identifiers. Compare the key itself. */
function publicKeyIdentity(value: unknown): string {
  const key = object(value), text = object(key.keyval).public
  if (typeof text !== 'string') throw new Error('Invalid TUF public key encoding')
  const trimmed = text.trim()
  let source: Parameters<typeof createPublicKey>[0] = trimmed
  if (trimmed.startsWith('-----BEGIN ')) {
    if (!/^-----BEGIN (?:PUBLIC|RSA PUBLIC|EC PUBLIC) KEY-----/.test(trimmed)) {
      throw new Error('TUF metadata must contain public keys only')
    }
  }
  else {
    if (!/^[a-f0-9]+$/i.test(trimmed) || trimmed.length % 2 !== 0) throw new Error('Invalid TUF public key encoding')
    const raw = Buffer.from(trimmed, 'hex')
    let prefix: string
    if (key.keytype === 'ed25519') {
      if (raw.length !== 32) throw new Error('Invalid Ed25519 public key length')
      prefix = '302a300506032b6570032100'
    }
    else if (key.keytype === 'ecdsa' || key.keytype === 'ecdsa-sha2-nistp256' || key.keytype === 'ecdsa-sha2-nistp384' || key.keytype === 'ecdsa-sha2-nistp521') {
      if (raw.length === 33) prefix = '3039301306072a8648ce3d020106082a8648ce3d030107032200'
      else if (raw.length === 65) prefix = '3059301306072a8648ce3d020106082a8648ce3d030107034200'
      else if (raw.length === 49) prefix = '3046301006072a8648ce3d020106052b81040022033200'
      else if (raw.length === 97) prefix = '3076301006072a8648ce3d020106052b81040022036200'
      else if (raw.length === 67) prefix = '3058301006072a8648ce3d020106052b81040023034400'
      else if (raw.length === 133) prefix = '30819b301006072a8648ce3d020106052b8104002303818600'
      else throw new Error('Unsupported TUF hex public key length')
    }
    else throw new Error('Unsupported TUF hex public key type')
    source = { key: Buffer.concat([Buffer.from(prefix, 'hex'), raw]), format: 'der', type: 'spki' }
  }
  const { kty, crv, x, y, n, e } = createPublicKey(source).export({ format: 'jwk' })
  return JSON.stringify([kty, crv, x, y, n, e])
}
/** Every readable key that verified root or targets metadata gives authority to. */
export function declaredKeys(bytes: Buffer): Set<string> {
  const signed = object(object(parseJsonText(bytes.toString('utf8'), { rejectDuplicateKeys: true })).signed)
  const keys = signed._type === 'root' ? signed.keys : signed._type === 'targets' && signed.delegations !== undefined ? object(signed.delegations).keys : {}
  return new Set(Object.values(object(keys)).map(publicKeyIdentity))
}
