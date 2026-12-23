import { createPublicKey } from 'node:crypto'
import { canonicalize } from '@tufjs/canonical-json'
import { sha256 } from './files'

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid signed runtime metadata')
  return value as Record<string, unknown>
}
export function validateMetadata(bytes: Buffer) {
  const signed = object(object(JSON.parse(bytes.toString('utf8'))).signed)
  if (!Number.isSafeInteger(signed.version) || (signed.version as number) < 1) throw new Error('TUF metadata requires a positive safe integer version')
  // Date accepts invalid calendar dates and produces NaN for malformed input. Validate the
  // specified UTC calendar representation before the SDK performs its expiry comparison.
  const expires = signed.expires
  if (typeof expires !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(expires) || !Number.isFinite(Date.parse(expires)) || new Date(expires).toISOString().replace('.000Z', 'Z') !== expires) throw new Error('TUF metadata requires a valid UTC expiration date')
  const keys = signed._type === 'root' ? object(signed.keys) : signed._type === 'targets' && signed.delegations !== undefined ? object(object(signed.delegations).keys) : undefined
  // The SDK verifies signatures by key ID but does not recompute the ID. Reject arbitrary
  // identifier aliases by binding each declared ID to the canonical key object.
  for (const [id, key] of Object.entries(keys ?? {})) {
    if (id !== sha256(Buffer.from(canonicalize(object(key))))) throw new Error('TUF key identifier does not match canonical key data')
  }
}

/** The same key can be written as hex or PEM, under different identifiers. Compare the key itself. */
function publicKeyIdentity(value: unknown): string | null {
  const key = object(value), text = object(key.keyval).public
  if (typeof text !== 'string') return null
  try {
    let source: Parameters<typeof createPublicKey>[0] = text
    if (!text.startsWith('-----BEGIN PUBLIC KEY-----')) {
      if (!/^[a-f0-9]+$/i.test(text)) return null
      const raw = Buffer.from(text, 'hex')
      const prefix = key.keytype === 'ed25519' ? '302a300506032b6570032100' : raw.length === 33 ? '3039301306072a8648ce3d020106082a8648ce3d030107032200' : '3059301306072a8648ce3d020106082a8648ce3d030107034200'
      source = { key: Buffer.concat([Buffer.from(prefix, 'hex'), raw]), format: 'der', type: 'spki' }
    }
    const { kty, crv, x, y, n, e } = createPublicKey(source).export({ format: 'jwk' })
    return JSON.stringify([kty, crv, x, y, n, e])
  }
  // The SDK reads keys the same way, so a key that cannot be read cannot sign anything either.
  catch { return null }
}
/** Every readable key that verified root or targets metadata gives authority to. */
export function declaredKeys(bytes: Buffer): Set<string> {
  const signed = object(object(JSON.parse(bytes.toString('utf8'))).signed)
  const keys = signed._type === 'root' ? signed.keys : signed._type === 'targets' && signed.delegations !== undefined ? object(signed.delegations).keys : {}
  return new Set(Object.values(object(keys)).map(publicKeyIdentity).filter(identity => identity !== null))
}
