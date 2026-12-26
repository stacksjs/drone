import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { crc32, inflateSync } from 'node:zlib'
import { photoArchiveLimits } from '../../artifacts/completed-directory'
import { int } from '../agriculture/patrol-input'
import { pestHash } from '../agriculture/pests'
import { registerPlane } from './registration'

function invalid(): never { throw new TypeError('Invalid registered photograph') }
const MiB = 1024 * 1024
export const widePixelLimit = 576000000

export async function readBytes(path: string, maximum: number, minimum: number) {
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maximum || stat.size < minimum) invalid()
    const bytes = Buffer.alloc(stat.size + 1)
    let used = 0
    while (used < bytes.length) {
      const { bytesRead } = await file.read(bytes, used, bytes.length - used, null)
      if (!bytesRead) break
      used += bytesRead
    }
    if (used !== stat.size) invalid()
    return bytes.subarray(0, used)
  }
  finally { await file.close() }
}

// Only non-interlaced 8-bit RGB/RGBA with no orientation or colour transform.
function readScanlines(bytes: Buffer) {
  if (bytes.length < 57 || bytes.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a' || bytes.readUInt32BE(8) !== 13
    || bytes.toString('hex', 12, 16) !== '49484452' || bytes[24] !== 8 || ![2, 6].includes(bytes[25]!)
    || bytes[26] || bytes[27] || bytes[28]) invalid()
  const width = int(bytes.readUInt32BE(16), 2, 16384), height = int(bytes.readUInt32BE(20), 2, 16384)
  if (width * height > 16000000) invalid()
  const chunks: Buffer[] = []
  let offset = 33
  if (crc32(bytes.subarray(12, 29)) !== bytes.readUInt32BE(29)) invalid()
  while (offset < bytes.length) {
    if (offset + 12 > bytes.length) invalid()
    const size = bytes.readUInt32BE(offset), end = offset + 8 + size
    if (end + 4 > bytes.length || crc32(bytes.subarray(offset + 4, end)) !== bytes.readUInt32BE(end)) invalid()
    const type = bytes.toString('hex', offset + 4, offset + 8)
    if (type === '49454e44') {
      if (size || end + 4 !== bytes.length || !chunks.length) invalid()
      const channels = bytes[25] === 2 ? 3 : 4
      const stride = 1 + width * channels
      const compressed = chunks.length === 1 ? chunks[0]! : Buffer.concat(chunks)
      const expected = stride * height
      // Size one output chunk for all validated rows and a spare byte so
      // finishing an exact-size stream does not require joining chunks.
      let scanlines: Buffer
      try {
        const inflated = inflateSync(compressed, { chunkSize: Math.max(64, expected + 1), maxOutputLength: expected, info: true } as Parameters<typeof inflateSync>[1]) as unknown as { buffer: Buffer, engine: { bytesWritten: number } }
        if (inflated.engine.bytesWritten !== compressed.length) invalid()
        scanlines = inflated.buffer
      }
      catch { invalid() }
      if (scanlines.length !== expected) invalid()
      for (let i = 0; i < scanlines.length; i += stride) if (scanlines[i]! > 4) invalid()
      return { width, height, channels, scanlines }
    }
    if (type !== '49444154' || chunks.length >= 4096) invalid()
    chunks.push(bytes.subarray(offset + 8, end))
    offset = end + 4
  }
  return invalid()
}

export function checkPng(bytes: Buffer) {
  const { width, height } = readScanlines(bytes)
  return { width, height }
}

/** Validate PNG structure and verify every pixel is fully opaque in a single inflate pass. */
export function checkOpaquePng(bytes: Buffer) {
  const image = readScanlines(bytes)
  if (image.channels === 3) return { width: image.width, height: image.height }
  const { width, height, data } = unpack(image)
  for (let i = 3; i < data.length; i += 4) {
    if (data[i] !== 255) invalid()
  }
  return { width, height }
}

function paeth(left: number, above: number, diagonal: number) {
  const a = Math.abs(above - diagonal), b = Math.abs(left - diagonal)
  const c = Math.abs(left + above - 2 * diagonal)
  if (a <= b && a <= c) return left
  return b <= c ? above : diagonal
}

// Reuse the bounded inflation for sampling. Each output row starts one
// byte further behind its input, so writes never overtake unread bytes.
function unpack({ width, height, channels, scanlines }: ReturnType<typeof readScanlines>) {
  const row = width * channels
  let input = 0, output = 0
  for (let y = 0; y < height; y++) {
    const filter = scanlines[input++]!
    for (let x = 0; x < row; x++) {
      const left = x >= channels ? scanlines[output - channels]! : 0
      const above = y ? scanlines[output - row]! : 0
      const diagonal = y && x >= channels ? scanlines[output - row - channels]! : 0
      let prediction = 0
      if (filter === 1) prediction = left
      if (filter === 2) prediction = above
      if (filter === 3) prediction = (left + above) >> 1
      if (filter === 4) prediction = paeth(left, above, diagonal)
      scanlines[output++] = (scanlines[input++]! + prediction) & 255
    }
  }
  return { width, height, data: scanlines.subarray(0, output) }
}

export async function readReviewPng(path: string) {
  let bytes: Buffer | undefined = await readBytes(path, photoArchiveLimits.single, 57)
  const sha256 = pestHash(bytes)
  let image: ReturnType<typeof readScanlines> | undefined = readScanlines(bytes)
  bytes = undefined
  const channels = image.channels
  const { width, height, data } = unpack(image)
  image = undefined
  if (channels === 4) return { width, height, data, sha256 }
  const rgba = new Uint8Array(width * height * 4)
  for (let i = 0, j = 0; i < data.length; i += 3, j += 4) {
    rgba[j] = data[i]!
    rgba[j + 1] = data[i + 1]!
    rgba[j + 2] = data[i + 2]!
    rgba[j + 3] = 255
  }
  return { width, height, data: rgba, sha256 }
}

export function campaignPointRoles() {
  const roles = new Map<string, string>(), locations = new Map<string, string>()
  return (plane: ReturnType<typeof registerPlane>) => {
    // A held-out point may recur on multiple photos, never as a fit point.
    for (const [role, points] of [['control', plane.control], ['check', plane.checks]] as const) {
      for (const point of points) {
        const position = point.position.join()
        if (locations.has(point.key) && locations.get(point.key) !== position) invalid()
        if (roles.has(position) && roles.get(position) !== role) invalid()
        roles.set(position, role)
        locations.set(point.key, position)
      }
    }
  }
}

export function campaignPhotos(campaignPath: string, toleranceMm: number, profile: 'plane-registration-v1' | 'plane-registration-v2' = 'plane-registration-v1', paths?: ReadonlyMap<string, string>) {
  const checkRoles = campaignPointRoles()
  let remaining = profile === 'plane-registration-v2' ? photoArchiveLimits.bytes : 64 * MiB, decoded = 0
  return async (filename: string, sha256: string, registration: unknown) => {
    if (!/^[a-z][a-z0-9-]{0,63}\.png$/.test(filename)) invalid()
    const source = paths ? paths.get(filename) ?? invalid() : join(dirname(campaignPath), filename)
    const bytes = await readBytes(source, Math.min(remaining, photoArchiveLimits.single), 57)
    remaining -= bytes.length
    if (pestHash(bytes) !== sha256) invalid()
    const image = readScanlines(bytes)
    const size = { width: image.width, height: image.height }
    decoded += size.width * size.height
    if (decoded > (profile === 'plane-registration-v2' ? widePixelLimit : 64000000)) invalid()
    const plane = registerPlane(registration, size.width, size.height, toleranceMm)
    checkRoles(plane)
    return { bytes, source, size, plane, raster: unpack(image), channels: image.channels }
  }
}
