export const maxJpegBytes = 16 * 1024 * 1024

export class HerdJpegSizeError extends RangeError {}

export function checkHerdJpegSize(bytes: number) {
  if (bytes > maxJpegBytes)
    throw new HerdJpegSizeError(`This JPEG is ${bytes.toLocaleString('en-US')} bytes. The limit is ${maxJpegBytes.toLocaleString('en-US')} bytes (16 MiB). Leave this photo unassessed.`)
}

function checkExifOrientation(bytes: Uint8Array, view: DataView, payloadStart: number, payloadLen: number, invalid: () => never) {
  // Only inspect standard Exif APP1 payloads ("Exif\0\0"). Non-Exif APP1 (e.g. XMP) is ignored.
  if (payloadLen < 6
    || bytes[payloadStart] !== 0x45 || bytes[payloadStart + 1] !== 0x78
    || bytes[payloadStart + 2] !== 0x69 || bytes[payloadStart + 3] !== 0x66
    || bytes[payloadStart + 4] !== 0x00 || bytes[payloadStart + 5] !== 0x00) {
    return
  }
  const tiffStart = payloadStart + 6, tiffLen = payloadLen - 6
  if (tiffLen < 8) invalid()
  const b0 = bytes[tiffStart], b1 = bytes[tiffStart + 1]
  const littleEndian = b0 === 0x49 && b1 === 0x49 ? true : b0 === 0x4D && b1 === 0x4D ? false : invalid()
  if (view.getUint16(tiffStart + 2, littleEndian) !== 42) invalid()
  const ifdOffset = view.getUint32(tiffStart + 4, littleEndian)
  if (ifdOffset < 8 || ifdOffset + 2 > tiffLen) invalid()
  const entries = view.getUint16(tiffStart + ifdOffset, littleEndian)
  if (ifdOffset + 2 + entries * 12 > tiffLen) invalid()
  for (let i = 0; i < entries; i++) {
    const entry = tiffStart + ifdOffset + 2 + i * 12
    const tag = view.getUint16(entry, littleEndian)
    if (tag !== 0x0112) continue
    const type = view.getUint16(entry + 2, littleEndian)
    const count = view.getUint32(entry + 4, littleEndian)
    if (type !== 3 || count !== 1) invalid()
    const orientation = view.getUint16(entry + 8, littleEndian)
    if (orientation !== 1) invalid()
  }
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
    const ffStart = offset
    while (bytes[offset] === 255) offset++
    if (offset >= bytes.length) invalid()
    const ffCount = offset - ffStart
    const marker = bytes[offset++]!
    if (scanning) {
      if (marker === 0) {
        if (ffCount !== 1) invalid()
        continue
      }
      if (marker >= 208 && marker <= 215) continue
      if (marker === 1) invalid()
    }
    scanning = false
    if (marker === 1) continue
    if (marker === 217 && frame && hasScan) return frame
    if (offset + 2 > bytes.length || marker === 0 || (marker >= 208 && marker <= 217)) invalid()
    const size = view.getUint16(offset)
    if (size < 2 || offset + size > bytes.length) invalid()
    if (marker === 225) {
      checkExifOrientation(bytes, view, offset + 2, size - 2, invalid)
    }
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
