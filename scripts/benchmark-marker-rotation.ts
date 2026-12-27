import assert from 'node:assert/strict'
import { createMarkerScanner } from '../resources/functions/drone/mapping/coded-survey'
import { fieldMarkerWords } from '../resources/functions/drone/mapping/field-markers'
import { markerSheet } from './field-marker-sheet'

// Independent point sampling of the printable sheet at the nominal full
// resolution footprint. This measures a single reading, never a map.
const size = 64, face = 35.68
const scanner = createMarkerScanner(size, size, 'field-6-v1')
const data = new Uint8Array(size * size * 4)
const prints = fieldMarkerWords().map((_, id) => markerSheet([id], 1, 4))
function read(id: number, angle: number, cx: number, cy: number) {
  const c = Math.cos(angle) * 32 / face, s = Math.sin(angle) * 32 / face
  const source = prints[id]!
  data.fill(255)
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const dx = x + .5 - cx, dy = y + .5 - cy
    const u = Math.floor(24 + dx * c + dy * s), v = Math.floor(24 - dx * s + dy * c)
    if (u < 0 || v < 0 || u >= source.width || v >= source.height || source.data[4 * (v * source.width + u)]) continue
    const offset = 4 * (y * size + x)
    data.fill(0, offset, offset + 3)
  }
  const scan = scanner.scan({ width: size, height: size, data })
  assert.equal(scan.registrationAllowed, false)
  assert.equal(scan.status, 'review')
  if (!scan.readings.length) return
  assert.equal(scan.readings.length, 1)
  const [reading] = scan.readings
  assert.equal(reading!.code, id)
  return { dx: reading!.x - cx, dy: reading!.y - cy }
}

export function rotationTrial(degrees: number) {
  let pairs = 0, missing = 0, maximumErrorPx = 0, maximumShiftPx = 0
  for (let id = 0; id < prints.length; id++) {
    // Distribute all 608 IDs over a repeating 8 by 8 pixel phase grid.
    const x = 31.5 + (id % 8) / 8, y = 31.5 + (Math.floor(id / 8) % 8) / 8
    const angle = degrees * Math.PI / 180
    const a = read(id, angle, x, y), b = read(id, angle, x + .4, y - .35)
    for (const point of [a, b]) {
      if (point) maximumErrorPx = Math.max(maximumErrorPx, Math.hypot(point.dx, point.dy))
      else missing++
    }
    if (!a || !b) continue
    pairs++
    maximumShiftPx = Math.max(maximumShiftPx, Math.hypot(a.dx - b.dx, a.dy - b.dy))
  }
  return { degrees, pairs, missing, maximumErrorPx: missing === prints.length * 2 ? null : maximumErrorPx,
    maximumShiftPx: pairs ? maximumShiftPx : null }
}

if (import.meta.main) {
  const args = process.argv.slice(2)
  if (args.includes('-h') || args.includes('--help')) {
    console.log('Usage: bun scripts/benchmark-marker-rotation.ts\nRuns synthetic marker rotation trials.')
    process.exit(0)
  }
  if (args.length > 0) {
    console.error(`Unknown argument: ${args[0]}`)
    process.exit(1)
  }
  console.log(JSON.stringify({ synthetic: true, registrationAllowed: false, facePixels: face, ids: prints.length,
    rotations: [0, .5, 1, 3, 15, 30, 45].map(rotationTrial) }, null, 2))
}
