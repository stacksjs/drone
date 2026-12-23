import { codedSurvey } from '../resources/functions/drone/mapping/coded-survey'
import { scoreMarkers } from '../resources/functions/drone/mapping/marker-annotations'
import { markerSheet } from './field-marker-sheet'

/**
 * Each level damages every one of the 608 printed faces by a known amount. The reference positions
 * come from the print layout, never from the scanner. Synthetic: it cannot predict real photographs.
 */
export const degradations = {
  motion: { unit: 'px of horizontal travel', levels: [0, 2, 4, 6, 8, 12, 16] },
  defocus: { unit: 'px blur radius', levels: [0, 1, 2, 3, 4, 6] },
  glare: { unit: 'px highlight radius', levels: [0, 1, 2, 4, 8, 12] },
  contrast: { unit: 'grey levels between ink and paper', levels: [255, 160, 100, 60, 40] },
  corner: { unit: 'px of missing corner', levels: [0, 2, 4, 8, 16] },
  bar: { unit: 'px of opaque stem across the face', levels: [0, 1, 2, 4, 8] },
} as const
export type Degradation = keyof typeof degradations

const cell = 72, face = 48, inset = (cell - face) / 2

export function degradeMarkers(kind: Degradation, level: number) {
  const totals = { kind, level, unit: degradations[kind].unit, matches: 0, missed: 0, misplaced: 0, wrongIds: 0, maxErrorPx: 0 }
  for (let first = 0; first < 608; first += 32) {
    const ids = Array.from({ length: 32 }, (_, i) => first + i), { width, height, data } = markerSheet(ids, 8)
    const ink = (x: number, y: number) => x < 0 || y < 0 || x >= width || y >= height ? 255 : data[4 * (y * width + x)]!
    const pixels = new Uint8Array(width * height * 4).fill(255)
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const u = x % cell, v = y % cell
      let grey = ink(x, y)
      if (kind === 'motion' || kind === 'defocus') {
        let sum = 0, count = 0
        const reach = kind === 'motion' ? Math.ceil(level / 2) : level
        for (let dy = kind === 'motion' ? 0 : -reach; dy <= (kind === 'motion' ? 0 : reach); dy++) for (let dx = -reach; dx <= reach; dx++) {
          if (kind === 'motion' ? Math.abs(dx) > level / 2 : dx * dx + dy * dy > level * level) continue
          sum += ink(x + dx, y + dy); count++
        }
        grey = Math.round(sum / count)
      }
      // A saturated highlight that fades linearly over another eight pixels, off centre on the code.
      if (kind === 'glare' && level) grey = Math.max(grey, Math.round(255 * Math.min(1, Math.max(0, (level + 8 - Math.hypot(u - 30, v - 31)) / 8))))
      if (kind === 'contrast') grey = Math.round(128 + (grey ? 1 : -1) * level / 2)
      if (kind === 'corner' && u - inset + (v - inset) < level) grey = 255
      // Dark stems can join the frame, so they are the hardest occlusion to notice.
      if (kind === 'bar' && u >= 33 && u < 33 + level && v >= inset && v < inset + face) grey = 0
      pixels.fill(Math.min(255, grey), 4 * (y * width + x), 4 * (y * width + x) + 3)
    }
    const imageSha256 = String(first).padStart(64, '0')
    const marks = ids.map((code, i) => ({ code, x: cell * (i % 8) + cell / 2, y: cell * Math.floor(i / 8) + cell / 2 }))
    const score = scoreMarkers({ imageSha256, marks }, { imageSha256, ...codedSurvey({ width, height, data: pixels }, 'field-6-v1') })
    if (!score.scored) throw new Error('A degraded sheet could not be scored')
    totals.matches += score.matches
    totals.missed += score.missed.length - score.misplaced.length
    // Right ID more than a pixel away. Reported apart from a different ID, which is worse.
    totals.misplaced += score.misplaced.length
    totals.wrongIds += score.unmatchedReadings - score.misplaced.length
    totals.maxErrorPx = Math.max(totals.maxErrorPx, score.maxErrorPx ?? 0)
  }
  return totals
}
if (import.meta.main) {
  for (const kind of Object.keys(degradations) as Degradation[])
    for (const level of degradations[kind].levels) console.log(JSON.stringify(degradeMarkers(kind, level)))
}
