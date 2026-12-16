import { digestPhoto, openHerdJpeg, releaseHerdFile } from './herd-client'
import { comparePhotoCounts } from './herd-photo-comparison'

async function readCount(file: File) {
  if (!/\.json$/i.test(file.name) || !file.size || file.size > 131072) throw new TypeError('Invalid count file')
  const bytes = await file.arrayBuffer()
  const count: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  return { count, digest: await digestPhoto(bytes) }
}

export async function reviewPhotoCounts(form: HTMLFormElement) {
  const data = new FormData(form)
  const photo = data.get('jpeg'), first = data.get('first'), second = data.get('second'), radius = data.get('radius')
  if (!(photo instanceof File && first instanceof File && second instanceof File)
    || typeof radius !== 'string' || !/^(0|[1-9]\d{0,4})$/.test(radius)) throw new TypeError('Invalid comparison')
  const a = await readCount(first), b = await readCount(second)
  const { sheet, image } = await openHerdJpeg([photo])
  try {
    const result = comparePhotoCounts(sheet, a.count, b.count, Number(radius))
    const report = { ...result, observerASha256: a.digest, observerBSha256: b.digest }
    const points = [report.observerA, report.observerB].flatMap((observer, i) =>
      observer.marks.map(mark => ({ ...mark, side: i ? 'B' : 'A' })))
    const queue = points.filter(p => p.status !== 'paired')
    const download = URL.createObjectURL(new Blob([JSON.stringify(report) + '\n'], { type: 'application/json' }))
    return { image, download, report, points, queue }
  }
  catch (error) {
    releaseHerdFile(image)
    throw error
  }
}

export type PhotoReview = Awaited<ReturnType<typeof reviewPhotoCounts>>

export function releasePhotoReview(view: PhotoReview | null) {
  if (!view) return
  releaseHerdFile(view.image)
  releaseHerdFile(view.download)
}

export function photoWindow(view: PhotoReview | null, index: number) {
  if (!view) return ''
  const { width, height } = view.report
  const point = view.queue[index]
  if (!point) return [0, 0, width, height].join(' ')
  const size = Math.min(width, height, Math.max(160, 4 * view.report.tolerancePx))
  const start = (value: number, limit: number) => Math.max(0, Math.min(value + 0.5 - size / 2, limit - size))
  return [start(point.x, width), start(point.y, height), size, size].join(' ')
}
