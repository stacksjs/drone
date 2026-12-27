export interface SliceFilteredOptions<T> {
  limit?: number
  pinned?: T | null
  sameItem?: (a: T, b: T) => boolean
}

export function sliceFilteredItems<T>(
  items: readonly T[],
  query: string,
  matches: (item: T, normalizedQuery: string) => boolean,
  options: SliceFilteredOptions<T> = {},
): T[] {
  const limit = options.limit ?? 250
  const normalized = query.trim().toLowerCase()
  if (!normalized && items.length <= limit) return items.slice()
  const filtered = normalized ? items.filter(item => matches(item, normalized)) : items
  const slice = filtered.slice(0, limit)
  const pinned = options.pinned
  if (pinned && options.sameItem && !slice.some(item => options.sameItem!(item, pinned))) {
    return [pinned, ...slice]
  }
  return slice
}

export function countFilteredMatches<T>(
  items: readonly T[],
  query: string,
  matches: (item: T, normalizedQuery: string) => boolean,
): number {
  const normalized = query.trim().toLowerCase()
  if (!normalized) return items.length
  let count = 0
  for (const item of items) if (matches(item, normalized)) count++
  return count
}

export function formatTruncatedList<T>(items: readonly T[], maxShown = 24): string {
  if (items.length <= maxShown) return items.join(', ')
  return `${items.slice(0, maxShown).join(', ')}, +${items.length - maxShown} more`
}

export function svgRingsPath(points: ReadonlyArray<{ x: number, y: number }>, radius: number): string {
  if (!points.length || !Number.isFinite(radius) || radius <= 0) return ''
  const r = Number(radius.toFixed(2))
  const d = Number((r * 2).toFixed(2))
  const parts: string[] = []
  for (const point of points) {
    const startX = Number((point.x + 0.5 - r).toFixed(2))
    const cy = Number((point.y + 0.5).toFixed(2))
    parts.push(`M${startX},${cy}a${r},${r} 0 1,0 ${d},0a${r},${r} 0 1,0 ${-d},0`)
  }
  return parts.join('')
}
