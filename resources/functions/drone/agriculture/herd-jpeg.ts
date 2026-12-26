export const maxJpegBytes = 16 * 1024 * 1024

export class HerdJpegSizeError extends RangeError {}

export function checkHerdJpegSize(bytes: number) {
  if (bytes > maxJpegBytes)
    throw new HerdJpegSizeError(`This JPEG is ${bytes.toLocaleString('en-US')} bytes. The limit is ${maxJpegBytes.toLocaleString('en-US')} bytes (16 MiB). Leave this photo unassessed.`)
}

// Check the primary frame before allocating decoded pixels. EXIF thumbnails
// may have their own EOI. Camera padding after the primary EOI stays hashed.
export function jpegFrame(bytes: Uint8Array) {
  function invalid(): never { throw new Error('Unsupported herd JPEG') }
  checkHerdJpegSize(bytes.length)
  if (bytes[0] !== 255 || bytes[1] !== 216) invalid()
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  let offset = 2, scanning = false, hasScan = false
  let frame: { width: number, height: number } | undefined
  while (offset < bytes.length) {
    if (scanning) {
      offset = bytes.indexOf(255, offset)
      if (offset < 0) invalid()
    }
    if (bytes[offset] !== 255) invalid()
    while (bytes[offset] === 255) offset++
    if (offset >= bytes.length) invalid()
    const marker = bytes[offset++]!
    if (scanning && (marker === 0 || (marker >= 208 && marker <= 215))) continue
    scanning = false
    if (marker === 1) continue
    if (marker === 217 && frame && hasScan) return frame
    if (offset + 2 > bytes.length || marker === 0 || (marker >= 208 && marker <= 217)) invalid()
    const size = view.getUint16(offset)
    if (size < 2 || offset + size > bytes.length) invalid()
    if (marker >= 192 && marker <= 207 && marker !== 196 && marker !== 200 && marker !== 204) {
      if (frame || (marker !== 192 && marker !== 194) || size < 11 || bytes[offset + 2] !== 8 || size !== 8 + 3 * bytes[offset + 7]!) invalid()
      const height = view.getUint16(offset + 3), width = view.getUint16(offset + 5)
      if (width < 2 || height < 2 || width > 16384 || height > 16384 || width * height > 32000000) invalid()
      frame = { width, height }
    }
    if (marker === 218) {
      if (!frame || size < 8 || size !== 6 + 2 * bytes[offset + 2]!) invalid()
      scanning = true
      hasScan = true
    }
    offset += size
  }
  return invalid()
}
