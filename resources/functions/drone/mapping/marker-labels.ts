import { int, record } from '../agriculture/patrol-input'
import { fullStill } from '../payloads/types'
import { parseJsonSafe } from '../shared/browser-files'

export type MarkerPoint = { code: number, x: number, y: number }

function check(ok: unknown): asserts ok {
  if (!ok) throw new TypeError('Invalid marker annotations')
}

function coordinate(value: unknown, size: number) {
  check(typeof value === 'number' && value >= .5 && value <= size - .5)
  return value
}

export function readMarkerLabels(text: string) {
  const file = record(parseJsonSafe(text, () => { throw new TypeError('Invalid marker annotations') }), 'profile frames')
  check(file.profile === 'field-6-annotations-v1' && Array.isArray(file.frames) && file.frames.length > 0 && file.frames.length <= 640)
  const sources = new Set<string>()
  const images = new Set<string>()
  const frames = file.frames.map((entry) => {
    const { manifestSha256, imageSha256, marks } = record(entry, 'manifestSha256 imageSha256 marks')
    check(typeof manifestSha256 === 'string' && /^[a-f0-9]{64}$/.test(manifestSha256) && !sources.has(manifestSha256))
    sources.add(manifestSha256)
    check(typeof imageSha256 === 'string'
      && /^[a-f0-9]{64}$/.test(imageSha256) && !images.has(imageSha256))
    images.add(imageSha256)
    if (marks === null) return { manifestSha256, imageSha256, marks }
    check(Array.isArray(marks) && marks.length <= 132)
    const points: MarkerPoint[] = []
    for (const item of marks) {
      const mark = record(item, 'code x y')
      const code = int(mark.code, 0, 607)
      const x = coordinate(mark.x, fullStill.width), y = coordinate(mark.y, fullStill.height)
      // Reference discs must not overlap, including at the boundary.
      check(!points.some(p => p.code === code || Math.hypot(x - p.x, y - p.y) <= 2))
      points.push({ code, x, y })
    }
    return { manifestSha256, imageSha256, marks: points }
  })
  return frames
}
