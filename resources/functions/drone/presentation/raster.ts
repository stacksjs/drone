function encodeBase64(bytes: Uint8Array): string {
  const parts: string[] = []
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    const slice = bytes.subarray(offset, Math.min(offset + 8192, bytes.length))
    let chunk = ''
    for (let i = 0; i < slice.length; i++) chunk += String.fromCharCode(slice[i]!)
    parts.push(chunk)
  }
  return btoa(parts.join(''))
}

function bmp32DataUri(width: number, height: number, pixels: Uint8Array): string {
  const headerSize = 14 + 108
  const pixelBytes = width * height * 4
  const buffer = new ArrayBuffer(headerSize + pixelBytes)
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  // BITMAPFILEHEADER (14 bytes)
  bytes[0] = 0x42; bytes[1] = 0x4D
  view.setUint32(2, headerSize + pixelBytes, true)
  view.setUint32(10, headerSize, true)
  // BITMAPV4HEADER (108 bytes, top-down 32-bit BI_BITFIELDS BGRA)
  view.setUint32(14, 108, true)
  view.setInt32(18, width, true)
  view.setInt32(22, -height, true)
  view.setUint16(26, 1, true)
  view.setUint16(28, 32, true)
  view.setUint32(30, 3, true) // BI_BITFIELDS
  view.setUint32(34, pixelBytes, true)
  view.setInt32(38, 2835, true)
  view.setInt32(42, 2835, true)
  view.setUint32(54, 0x00FF0000, true) // red mask
  view.setUint32(58, 0x0000FF00, true) // green mask
  view.setUint32(62, 0x000000FF, true) // blue mask
  view.setUint32(66, 0xFF000000, true) // alpha mask
  view.setUint32(70, 0x73524742, true) // LCS_sRGB
  for (let i = 0; i < pixelBytes; i += 4) {
    bytes[headerSize + i] = pixels[i + 2]!
    bytes[headerSize + i + 1] = pixels[i + 1]!
    bytes[headerSize + i + 2] = pixels[i]!
    bytes[headerSize + i + 3] = pixels[i + 3]!
  }
  return `data:image/bmp;base64,${encodeBase64(bytes)}`
}

/** A browser-safe preview of bounded RGBA bytes. No arbitrary SVG markup or URL is accepted. */
export function rasterPreviewDataUri(width: number, height: number, pixels: Uint8Array): string {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width * height > 65536 || !(pixels instanceof Uint8Array) || pixels.length !== width * height * 4 || (typeof SharedArrayBuffer !== 'undefined' && pixels.buffer instanceof SharedArrayBuffer)) throw new RangeError('Invalid bounded raster preview')
  // Emit compact binary 32-bit BGRA BMP for large rasters to avoid emitting up to 65,536 SVG DOM nodes.
  if (width * height > 256) return bmp32DataUri(width, height, pixels)
  const hex = (n: number) => n.toString(16).padStart(2, '0')
  const colour = (index: number) => `#${hex(pixels[index * 4]!)}${hex(pixels[index * 4 + 1]!)}${hex(pixels[index * 4 + 2]!)}${pixels[index * 4 + 3] === 255 ? '' : hex(pixels[index * 4 + 3]!)}`
  const rows: string[] = []
  for (let y = 0; y < height; y++) {
    let start = 0, current = colour(y * width)
    for (let x = 1; x <= width; x++) {
      const next = x < width ? colour(y * width + x) : ''
      if (next !== current) {
        rows.push(`<path fill="${current}" d="M${start} ${y}h${x - start}v1H${start}z"/>`)
        start = x; current = next
      }
    }
  }
  return `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges">${rows.join('')}</svg>`)}`
}
