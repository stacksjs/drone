export function resolveEventImage(event: MouseEvent): HTMLImageElement | null {
  const target = event.target as { tagName?: string, complete?: unknown, querySelector?: (selector: string) => unknown } | null
  if (target && (target.tagName === 'IMG' || typeof target.complete === 'boolean')) {
    return target as unknown as HTMLImageElement
  }
  const current = event.currentTarget as { tagName?: string, complete?: unknown, querySelector?: (selector: string) => unknown } | null
  if (current && (current.tagName === 'IMG' || typeof current.complete === 'boolean')) {
    return current as unknown as HTMLImageElement
  }
  const child = current?.querySelector?.('img') ?? target?.querySelector?.('img')
  return (child ?? null) as HTMLImageElement | null
}

// The entire borderless photo fills its displayed rectangle. Use viewport
// coordinates for both the pointer and the image, including after scrolling.
export function photoPixel(source: { width: number, height: number }, event: MouseEvent) {
  const fallbackTarget = event.target as { getBoundingClientRect?: () => DOMRect } | null
  const fallbackCurrent = event.currentTarget as { getBoundingClientRect?: () => DOMRect } | null
  const surface = resolveEventImage(event)
    ?? (typeof fallbackTarget?.getBoundingClientRect === 'function' ? fallbackTarget : null)
    ?? (typeof fallbackCurrent?.getBoundingClientRect === 'function' ? fallbackCurrent : null)
  if (!surface || typeof surface.getBoundingClientRect !== 'function') return null
  const rect = surface.getBoundingClientRect()
  const dx = event.clientX - rect.left, dy = event.clientY - rect.top
  if (!(dx >= 0 && dx < rect.width && dy >= 0 && dy < rect.height)) return null
  const x = Math.floor(dx * source.width / rect.width)
  const y = Math.floor(dy * source.height / rect.height)
  return Number.isInteger(x) && Number.isInteger(y) && x < source.width && y < source.height ? { x, y } : null
}

export function capturePixel(source: { width: number, height: number }, preview: string, event: MouseEvent) {
  const image = resolveEventImage(event)
  if (!preview || !image || !image.complete || image.currentSrc !== preview
    || image.naturalWidth !== source.width || image.naturalHeight !== source.height) return null
  return photoPixel(source, event)
}

export function stepPixelKey(
  event: KeyboardEvent,
  bounds: { width: number, height: number },
  current: { x: unknown, y: unknown },
): { x: number, y: number } | null {
  if (bounds.width < 1 || bounds.height < 1) return null
  const step = event.shiftKey ? 5 : 1
  const rawX = Number(current.x), rawY = Number(current.y)
  const baseX = Number.isFinite(rawX) ? Math.trunc(rawX) : 0
  const baseY = Number.isFinite(rawY) ? Math.trunc(rawY) : 0
  if (event.key === 'ArrowLeft') {
    event.preventDefault()
    return { x: Math.max(0, Math.min(bounds.width - 1, baseX - step)), y: Math.max(0, Math.min(bounds.height - 1, baseY)) }
  }
  if (event.key === 'ArrowRight') {
    event.preventDefault()
    return { x: Math.max(0, Math.min(bounds.width - 1, baseX + step)), y: Math.max(0, Math.min(bounds.height - 1, baseY)) }
  }
  if (event.key === 'ArrowUp') {
    event.preventDefault()
    return { x: Math.max(0, Math.min(bounds.width - 1, baseX)), y: Math.max(0, Math.min(bounds.height - 1, baseY - step)) }
  }
  if (event.key === 'ArrowDown') {
    event.preventDefault()
    return { x: Math.max(0, Math.min(bounds.width - 1, baseX)), y: Math.max(0, Math.min(bounds.height - 1, baseY + step)) }
  }
  return null
}

/** Step a normalized [0, 1] cursor via Arrow keys (Shift = 5% jump, Alt = fine 1 px / 0.1% step, default = 1%). */
export function stepNormalizedCursorKey(
  event: KeyboardEvent,
  current: { x: number, y: number },
  bounds?: { width: number, height: number },
): { x: number, y: number } | null {
  const stepX = event.altKey
    ? (bounds && bounds.width > 0 ? Math.min(0.001, 1 / bounds.width) : 0.001)
    : event.shiftKey ? 0.05 : 0.01
  const stepY = event.altKey
    ? (bounds && bounds.height > 0 ? Math.min(0.001, 1 / bounds.height) : 0.001)
    : event.shiftKey ? 0.05 : 0.01
  const round = (value: number) => Number(value.toFixed(6))
  if (event.key === 'ArrowLeft') { event.preventDefault(); return { x: Math.max(0, round(current.x - stepX)), y: current.y } }
  if (event.key === 'ArrowRight') { event.preventDefault(); return { x: Math.min(1, round(current.x + stepX)), y: current.y } }
  if (event.key === 'ArrowUp') { event.preventDefault(); return { x: current.x, y: Math.max(0, round(current.y - stepY)) } }
  if (event.key === 'ArrowDown') { event.preventDefault(); return { x: current.x, y: Math.min(1, round(current.y + stepY)) } }
  return null
}

/** Dispatch a synthetic click at the normalized cursor position on an image element. */
export function dispatchNormalizedImageClick(
  event: KeyboardEvent,
  cursor: { x: number, y: number },
  handler: (mouse: MouseEvent) => void,
): boolean {
  if (event.key !== 'Enter' && event.key !== ' ') return false
  event.preventDefault()
  const host = event.currentTarget as Element | null
  const target = (host && host.tagName === 'IMG' ? host : host?.querySelector?.('img') ?? host) as HTMLImageElement | null
  if (!target || typeof target.getBoundingClientRect !== 'function') return false
  const rect = target.getBoundingClientRect()
  const clamp = (size: number, ratio: number) => Math.min(Math.max(0, size * ratio), Math.max(0, size - 0.5))
  handler({
    target,
    currentTarget: target,
    clientX: rect.left + clamp(rect.width, cursor.x),
    clientY: rect.top + clamp(rect.height, cursor.y),
  } as unknown as MouseEvent)
  return true
}

/** Keep the keyboard cursor within the visible viewport of an enlarged scroll container. */
export function scrollNormalizedCursorIntoView(container: HTMLElement | null | undefined, cursor: { x: number, y: number }): void {
  if (!container) return
  const targetX = cursor.x * container.scrollWidth
  const targetY = cursor.y * container.scrollHeight
  const padX = Math.min(48, container.clientWidth * 0.2)
  const padY = Math.min(48, container.clientHeight * 0.2)
  if (targetX < container.scrollLeft + padX) container.scrollLeft = Math.max(0, targetX - padX)
  else if (targetX > container.scrollLeft + container.clientWidth - padX) container.scrollLeft = Math.max(0, targetX - container.clientWidth + padX)
  if (targetY < container.scrollTop + padY) container.scrollTop = Math.max(0, targetY - padY)
  else if (targetY > container.scrollTop + container.clientHeight - padY) container.scrollTop = Math.max(0, targetY - container.clientHeight + padY)
}
