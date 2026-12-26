/** UTF-8 size of a text without encoding a copy. Browser pages and the CLI share it, so it needs no Buffer. */
export function utf8ByteLength(text: string): number {
  let bytes = text.length
  for (let i = 0; i < text.length; i++) {
    const unit = text.charCodeAt(i)
    if (unit < 0x80) continue
    if (unit < 0x800) { bytes++; continue }
    bytes += 2
    // A surrogate pair is one four-byte character. A lone surrogate encodes as the three-byte replacement character.
    if (unit >= 0xD800 && unit < 0xDC00) {
      const next = text.charCodeAt(i + 1)
      if (next >= 0xDC00 && next < 0xE000) i++
    }
  }
  return bytes
}

/** Zero-allocation UTF-8 byte-length bound check with early exit. */
export function utf8ByteLengthWithin(text: string, maxBytes: number): boolean {
  if (typeof text !== 'string' || !Number.isFinite(maxBytes) || maxBytes < 0) return false
  if (text.length > maxBytes) return false
  if (text.length * 3 <= maxBytes) return true
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xDC00 && low <= 0xDFFF) { bytes += 4; i++ }
      else bytes += 3
    }
    else bytes += 3
    if (bytes > maxBytes) return false
  }
  return true
}
