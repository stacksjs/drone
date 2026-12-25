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
