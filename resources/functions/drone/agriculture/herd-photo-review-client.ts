import { createObjectUrl, parseJsonSafe, readBoundedBytes } from '../shared/browser-files'
import { digestPhoto, openHerdJpeg, releaseHerdFile } from './herd-client'
import { checkHerdJpegSize } from './herd-jpeg'
import { comparePhotoCounts } from './herd-photo-comparison'

async function readCount(file: File) {
  const fail = (): never => { throw new TypeError('Invalid count file') }
  if (!/\.json$/i.test(file.name)) fail()
  const bytes = await readBoundedBytes(file, 131072, fail)
  const count = parseJsonSafe(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes), fail)
  return { count, digest: await digestPhoto(bytes) }
}

export async function reviewPhotoCounts(form: HTMLFormElement) {
  const data = new FormData(form)
  const photo = data.get('jpeg'), first = data.get('first'), second = data.get('second'), radius = data.get('radius')
  if (!(photo instanceof File && first instanceof File && second instanceof File)
    || typeof radius !== 'string' || !/^(0|[1-9]\d{0,4})$/.test(radius)) throw new TypeError('Invalid comparison')
  checkHerdJpegSize(photo.size)
  const a = await readCount(first), b = await readCount(second)
  const { sheet, image } = await openHerdJpeg([photo])
  try {
    const result = comparePhotoCounts(sheet, a.count, b.count, Number(radius))
    const report = { ...result, observerASha256: a.digest, observerBSha256: b.digest }
    const points = [report.observerA, report.observerB].flatMap((observer, i) =>
      observer.marks.map(mark => ({ ...mark, side: i ? 'B' : 'A' })))
    const queue = points.filter(p => p.status !== 'paired')
    const download = createObjectUrl(new Blob([JSON.stringify(report) + '\n'], { type: 'application/json' }))
    return { image, download, report, points, queue, pairs: pairDetails(report) }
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

type Report = ReturnType<typeof comparePhotoCounts>
type Pixel = { x: number, y: number }

export function pairDetails(report: Report) {
  return report.observerA.marks.flatMap((mark, index) => {
    if (mark.pairedIndex === null) return []
    const peer = report.observerB.marks[mark.pairedIndex]!
    const distance = Math.hypot(mark.x - peer.x, mark.y - peer.y)
    return [{ x: mark.x, y: mark.y, peer, first: index + 1, second: mark.pairedIndex + 1, distance }]
  })
}

export function photoWindow(report?: Report, point?: Pixel & { peer?: Pixel }) {
  if (!report) return ''
  const { width, height } = report
  if (!point) return [0, 0, width, height].join(' ')
  const peer = point.peer ?? point
  const size = Math.max(160, 4 * report.tolerancePx)
  const start = (value: number, limit: number) => Math.max(0, Math.min(value + 0.5 - size / 2, limit - size))
  return [start((point.x + peer.x) / 2, width), start((point.y + peer.y) / 2, height),
    Math.min(size, width), Math.min(size, height)].join(' ')
}
