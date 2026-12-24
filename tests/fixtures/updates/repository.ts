import { generateKeyPairSync, sign, createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Key, Metadata, MetaFile, Root, Signature, Snapshot, TargetFile, Targets, Timestamp } from '@tufjs/models'
import { canonicalize } from '@tufjs/canonical-json'

export const target = 'runtime/pico2-bench.bin'
export const platform = 'pico2-neutral-bench-v1'
export const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const fields = { version: 1, specVersion: '1.0.31', expires: '2035-01-01T00:00:00Z' }

export function signer(nonCanonical = false, pair = generateKeyPairSync('ed25519'), pem = false) {
  const hex = pair.publicKey.export({ format: 'der', type: 'spki' }).subarray(-32).toString('hex')
  const publicKey = pem ? pair.publicKey.export({ format: 'pem', type: 'spki' }).toString() : hex
  const keyObject = { keytype: 'ed25519', scheme: 'ed25519', keyval: { public: publicKey } }
  const keyID = digest(nonCanonical ? Buffer.from(hex, 'hex') : Buffer.from(canonicalize(keyObject)))
  const key = new Key({ keyID, keyType: 'ed25519', scheme: 'ed25519', keyVal: { public: publicKey } })
  return { key, pair, sign: (data: Buffer) => new Signature({ keyID: key.keyID, sig: sign(null, data, pair.privateKey).toString('hex') }) }
}

/** Throwaway keys stay in memory. The default text payload must never be executed or flashed. */
export async function repository(directory: string, options: { image?: Uint8Array, keys?: Partial<Record<'root' | 'targets' | 'snapshot' | 'timestamp', ReturnType<typeof signer>>>, custom?: Record<string, string | number | boolean>, expires?: string, metadataFields?: Partial<Record<'root' | 'rotatedRoot' | 'timestamp' | 'snapshot' | 'targets', { expires?: string, version?: number }>>, rotate?: boolean, consistentSnapshot?: boolean, badRotation?: boolean, badTargetsSignature?: boolean, nonCanonicalRoot?: boolean, nonCanonicalRotation?: boolean, nonCanonicalDelegation?: boolean } = {}) {
  await mkdir(join(directory, 'metadata'), { recursive: true })
  await mkdir(join(directory, 'targets/runtime'), { recursive: true })
  const keys = { root: signer(options.nonCanonicalRoot), targets: signer(), snapshot: signer(), timestamp: signer(), ...options.keys }
  const root = new Root({ ...fields, ...options.metadataFields?.root, consistentSnapshot: options.consistentSnapshot ?? true })
  for (const role of ['root', 'targets', 'snapshot', 'timestamp'] as const) root.addKey(keys[role].key, role)
  const rootMetadata = new Metadata(root)
  rootMetadata.sign(keys.root.sign)
  const rootBytes = Buffer.from(JSON.stringify(rootMetadata.toJSON()))
  await writeFile(join(directory, 'trusted-root.json'), rootBytes)
  if (options.rotate) {
    const nextKey = signer(options.nonCanonicalRotation), next = new Root({ ...fields, version: 2, ...options.metadataFields?.rotatedRoot, consistentSnapshot: options.consistentSnapshot ?? true })
    next.addKey(nextKey.key, 'root')
    for (const role of ['targets', 'snapshot', 'timestamp'] as const) next.addKey(keys[role].key, role)
    const rotated = new Metadata(next)
    if (!options.badRotation) rotated.sign(keys.root.sign)
    rotated.sign(nextKey.sign)
    await writeFile(join(directory, 'metadata/2.root.json'), JSON.stringify(rotated.toJSON()))
  }
  const image = options.image ? Buffer.from(options.image) : Buffer.from('test payload only, never execute or flash\n')
  const imageHash = digest(image)
  const custom = { schema: 'drone-runtime-image-v1', platform, protocolVersion: 1, releaseSequence: 7, sourceRevision: 'a'.repeat(40), profile: 'neutral-bench', ...options.custom }
  const targets = new Metadata(new Targets({ ...fields, ...options.metadataFields?.targets, targets: { [target]: new TargetFile({ path: target, length: image.length, hashes: { sha256: imageHash }, unrecognizedFields: { custom: { drone: custom } } }) } }))
  if (options.nonCanonicalDelegation) {
    const delegated = signer(true)
    targets.signed.unrecognizedFields.delegations = { keys: { [delegated.key.keyID]: delegated.key.toJSON() }, roles: [] }
  }
  targets.sign(options.badTargetsSignature ? signer().sign : keys.targets.sign)
  const targetsBytes = Buffer.from(JSON.stringify(targets.toJSON()))
  const snapshot = new Metadata(new Snapshot({ ...fields, ...options.metadataFields?.snapshot, meta: { 'targets.json': new MetaFile({ version: 1, length: targetsBytes.length, hashes: { sha256: digest(targetsBytes) } }) } }))
  snapshot.sign(keys.snapshot.sign)
  const snapshotBytes = Buffer.from(JSON.stringify(snapshot.toJSON()))
  const timestamp = new Metadata(new Timestamp({ ...fields, expires: options.expires ?? fields.expires, ...options.metadataFields?.timestamp, snapshotMeta: new MetaFile({ version: 1, length: snapshotBytes.length, hashes: { sha256: digest(snapshotBytes) } }) }))
  timestamp.sign(keys.timestamp.sign)
  await writeFile(join(directory, 'metadata/timestamp.json'), JSON.stringify(timestamp.toJSON()))
  await writeFile(join(directory, options.consistentSnapshot === false ? 'metadata/snapshot.json' : 'metadata/1.snapshot.json'), snapshotBytes)
  await writeFile(join(directory, options.consistentSnapshot === false ? 'metadata/targets.json' : 'metadata/1.targets.json'), targetsBytes)
  const imagePath = join(directory, 'targets/runtime', options.consistentSnapshot === false ? 'pico2-bench.bin' : `${imageHash}.pico2-bench.bin`)
  await writeFile(imagePath, image)
  let publishedTargetsSigner = keys.targets, publishedRootVersion = root.version
  async function publish(update: { image: Uint8Array, version: number, custom?: Record<string, string | number | boolean>, rotateTargets?: boolean, badTargetsSignature?: true, revokedTargetsSigner?: true, delegate?: ReturnType<typeof signer> }) {
    if (update.rotateTargets) {
      if (options.rotate) throw new Error('Fixture target rotation requires its original root signer')
      publishedTargetsSigner = signer()
      const nextRoot = new Root({ ...fields, version: ++publishedRootVersion, consistentSnapshot: options.consistentSnapshot ?? true })
      for (const role of ['root', 'targets', 'snapshot', 'timestamp'] as const) nextRoot.addKey(role === 'targets' ? publishedTargetsSigner.key : keys[role].key, role)
      const metadata = new Metadata(nextRoot)
      metadata.sign(keys.root.sign)
      await writeFile(join(directory, `metadata/${publishedRootVersion}.root.json`), JSON.stringify(metadata.toJSON()))
    }
    const bytes = Buffer.from(update.image), hash = digest(bytes), revision = { ...fields, version: update.version }
    const nextTargets = new Metadata(new Targets({ ...revision, targets: { [target]: new TargetFile({ path: target, length: bytes.length, hashes: { sha256: hash }, unrecognizedFields: { custom: { drone: { ...custom, ...update.custom } } } }) } }))
    if (update.delegate) nextTargets.signed.unrecognizedFields.delegations = { keys: { [update.delegate.key.keyID]: update.delegate.key.toJSON() }, roles: [] }
    nextTargets.sign(update.badTargetsSignature ? signer().sign : update.revokedTargetsSigner ? keys.targets.sign : publishedTargetsSigner.sign)
    const targetsBytes = Buffer.from(JSON.stringify(nextTargets.toJSON()))
    const nextSnapshot = new Metadata(new Snapshot({ ...revision, meta: { 'targets.json': new MetaFile({ version: update.version, length: targetsBytes.length, hashes: { sha256: digest(targetsBytes) } }) } }))
    nextSnapshot.sign(keys.snapshot.sign)
    const snapshotBytes = Buffer.from(JSON.stringify(nextSnapshot.toJSON()))
    const nextTimestamp = new Metadata(new Timestamp({ ...revision, snapshotMeta: new MetaFile({ version: update.version, length: snapshotBytes.length, hashes: { sha256: digest(snapshotBytes) } }) }))
    nextTimestamp.sign(keys.timestamp.sign)
    const imagePath = join(directory, 'targets/runtime', options.consistentSnapshot === false ? 'pico2-bench.bin' : `${hash}.pico2-bench.bin`)
    await writeFile(imagePath, bytes)
    await writeFile(join(directory, options.consistentSnapshot === false ? 'metadata/targets.json' : `metadata/${update.version}.targets.json`), targetsBytes)
    await writeFile(join(directory, options.consistentSnapshot === false ? 'metadata/snapshot.json' : `metadata/${update.version}.snapshot.json`), snapshotBytes)
    await writeFile(join(directory, 'metadata/timestamp.json'), JSON.stringify(nextTimestamp.toJSON()))
    return { image: bytes, imageHash: hash, imagePath }
  }
  return { rootPath: join(directory, 'trusted-root.json'), rootSha256: digest(rootBytes), imageHash, image, custom, imagePath, keys, publish }
}
