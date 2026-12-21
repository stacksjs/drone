// The entire borderless photo fills its displayed rectangle. Use viewport
// coordinates for both the pointer and the image, including after scrolling.
export function photoPixel(source: { width: number, height: number }, event: MouseEvent) {
  const rect = (event.target as HTMLImageElement).getBoundingClientRect()
  const dx = event.clientX - rect.left, dy = event.clientY - rect.top
  if (!(dx >= 0 && dx < rect.width && dy >= 0 && dy < rect.height)) return null
  const x = Math.floor(dx * source.width / rect.width)
  const y = Math.floor(dy * source.height / rect.height)
  return Number.isInteger(x) && Number.isInteger(y) && x < source.width && y < source.height ? { x, y } : null
}

export function capturePixel(source: { width: number, height: number }, preview: string, event: MouseEvent) {
  const image = event.target as HTMLImageElement
  if (!preview || !image.complete || image.currentSrc !== preview
    || image.naturalWidth !== source.width || image.naturalHeight !== source.height) return null
  return photoPixel(source, event)
}
