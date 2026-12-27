import { lstat, readdir } from 'node:fs/promises'
import { join } from 'node:path'
import { decode } from 'ts-images'
import { readBytes } from '../mapping/photo'
import { collectGarbageIfAvailable } from '../shared/gc'
import { herdByteLimit, herdDigest } from './herd'
import { readHerdCriteria } from './herd-trial'
import { jpegFrame, maxJpegBytes } from './herd-jpeg'

type Original = { photo: string, width: number, height: number }

function invalid(): never { throw new TypeError('Invalid cattle evidence') }

// Decode one original at a time. No farm names, individual hashes or pixels in the report.
async function pixelDigest(directory: string, { photo, width, height }: Original) {
  if (!/^[a-f0-9]{64}$/.test(photo)) invalid()
  const bytes = await readBytes(join(directory, photo + '.jpg'), maxJpegBytes, 1)
  if (herdDigest(bytes) !== photo) invalid()
  const frame = jpegFrame(bytes)
  if (frame.width !== width || frame.height !== height) invalid()
  const image = await decode(bytes)
  if (image.width !== width || image.height !== height || image.bitDepth !== 8 || image.data.byteLength !== width * height * 4) invalid()
  return herdDigest(new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength))
}

export async function auditHerdOriginals(directory: string, protocolSha256: string, originals: Original[], requiresCriteria = false) {
  if (!directory) invalid()
  const dirBefore = await lstat(directory)
  if (dirBefore.isSymbolicLink() || !dirBefore.isDirectory()) invalid()
  const uniqueOriginals: Original[] = []
  const byPhoto = new Map<string, Original>()
  for (const row of originals) {
    const existing = byPhoto.get(row.photo)
    if (existing) {
      if (existing.width !== row.width || existing.height !== row.height) invalid()
      continue
    }
    byPhoto.set(row.photo, row)
    uniqueOriginals.push(row)
  }
  const expected = new Set(uniqueOriginals.map(row => row.photo + '.jpg'))
  expected.add('protocol.txt')
  const entries = await readdir(directory, { withFileTypes: true })
  if (entries.length !== expected.size || entries.some(entry => entry.isSymbolicLink() || !entry.isFile() || !expected.has(entry.name))) invalid()
  const protocol = await readBytes(join(directory, 'protocol.txt'), herdByteLimit, 1)
  if (herdDigest(protocol) !== protocolSha256) invalid()
  const criteria = requiresCriteria ? readHerdCriteria(protocol) : undefined
  const seen = new Set<string>()
  const rows = []
  let decodedBytesSinceGc = 0
  const gcBudgetBytes = 64 * 1024 * 1024
  for (const original of uniqueOriginals) {
    const digest = await pixelDigest(directory, original)
    // Budget synchronous GC sweeps instead of triggering stop-the-world GC on every photo.
    decodedBytesSinceGc += original.width * original.height * 4
    if (decodedBytesSinceGc >= gcBudgetBytes) {
      collectGarbageIfAvailable()
      decodedBytesSinceGc = 0
    }
    seen.add([original.width, original.height, digest].join(','))
    rows.push([original.photo, original.width, original.height, digest].join(','))
  }
  const dirAfter = await lstat(directory)
  if (dirAfter.isSymbolicLink() || !dirAfter.isDirectory() || dirAfter.dev !== dirBefore.dev || dirAfter.ino !== dirBefore.ino) invalid()
  return {
    ...(criteria && { criteria }),
    decodedFrames: rows.length, repeatedPixelFrames: rows.length - seen.size,
    pixelsSha256: herdDigest(['cattle-rgba8-v1', ...rows, ''].join('\n')),
  }
}
