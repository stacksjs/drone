import { writeFileSync } from 'node:fs'
import { createImageData, encode } from 'ts-images'
import { fieldMarkerWords } from '../resources/functions/drone/mapping/field-markers'

// Synthetic bench target, with a two-cell white margin around each face.
// Row-major order, starting at the first requested ID.
export function markerSheet(ids: number[], columns: number, cell = 6) {
  if (!Number.isInteger(columns) || columns < 1 || columns > 32 || ids.length < 1 || ids.length > 608
    || !Number.isInteger(cell) || cell < 4 || cell > 10 || Math.ceil(ids.length / columns) > 32)
    throw new RangeError('Invalid sheet dimensions')
  const span = cell * 12
  const image = createImageData(columns * span, Math.ceil(ids.length / columns) * span, { hasAlpha: true, bitDepth: 8 })
  image.data.fill(255)
  for (const [i, id] of ids.entries()) {
    const word = fieldMarkerWords()[id]
    if (!Number.isInteger(id) || !word) throw new RangeError('Unknown field marker')
    const left = (i % columns) * span + 2 * cell, top = Math.floor(i / columns) * span + 2 * cell
    for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
      if (x && y && x < 7 && y < 7 && word[(y - 1) * 6 + x - 1] === '1') continue
      for (let v = 0; v < cell; v++) for (let u = 0; u < cell; u++) {
        const offset = 4 * ((top + y * cell + v) * image.width + left + x * cell + u)
        image.data.fill(0, offset, offset + 3)
      }
    }
  }
  return image
}

if (import.meta.main) {
  const [start, path] = process.argv.slice(2)
  if (process.argv.length !== 4 || !start || !/^(0|[1-9][0-9]{0,2})$/.test(start) || Number(start) > 592 || !path)
    throw new Error('Usage: bun scripts/field-marker-sheet.ts <first ID 0..592> <new.png>')
  const image = markerSheet(Array.from({ length: 16 }, (_, i) => Number(start) + i), 4)
  writeFileSync(path, await encode(image, 'png'), { flag: 'wx' })
}
