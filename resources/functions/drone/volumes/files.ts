import { readBoundedBytes } from '@stacksjs/storage/bounded-text-file'

/** Bounded local bytes. Parent paths remain caller-owned; concurrent writes are not atomic. */
async function readBinarySurfaceFile(path: string): Promise<Uint8Array> {
  try {
    return await readBoundedBytes(path, { maxBytes: 8 * 1024 * 1024 })
  }
  catch { throw new Error('binary-surface-file-unavailable') }
}

export async function readGeoTiffFile(path: string): Promise<Uint8Array> {
  try { return await readBinarySurfaceFile(path) }
  catch { throw new Error('geotiff-file-unavailable') }
}

export async function readLasFile(path: string): Promise<Uint8Array> {
  try { return await readBinarySurfaceFile(path) }
  catch { throw new Error('las-file-unavailable') }
}
