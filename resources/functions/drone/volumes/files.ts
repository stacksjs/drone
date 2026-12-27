import { readBoundedBytes } from '@stacksjs/storage/bounded-text-file'

/** Bounded local bytes. Parent paths remain caller-owned; concurrent writes are not atomic. */
async function readBinarySurfaceFile(path: string): Promise<Uint8Array> {
  try {
    if (typeof path !== 'string') throw new Error()
    const raw = await readBoundedBytes(path, { maxBytes: 8 * 1024 * 1024 })
    if (raw.byteOffset === 0 && raw.byteLength === raw.buffer.byteLength
      && !(typeof SharedArrayBuffer !== 'undefined' && raw.buffer instanceof SharedArrayBuffer)) {
      return raw
    }
    return raw.slice()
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
