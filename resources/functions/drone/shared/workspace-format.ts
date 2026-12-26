/** Shared numeric and vector formatting helpers for simulation workspaces. */
export function formatQuantity(value: number | null | undefined, digits = 3, unit?: string, fallback = 'unavailable'): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  const text = value.toFixed(digits)
  return unit ? `${text} ${unit}` : text
}

export function formatVector(values: readonly number[] | null | undefined, digits = 2, fallback = 'unavailable'): string {
  if (!values || values.length === 0) return fallback
  return values.map(value => Number.isFinite(value) ? value.toFixed(digits) : 'n/a').join(', ')
}

const STRICT_DECIMAL_PATTERN = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i

export function parseStrictNumber(value: unknown): number {
  const raw = String(value ?? '').trim()
  if (!raw || !STRICT_DECIMAL_PATTERN.test(raw)) return Number.NaN
  const parsed = Number(raw)
  return Number.isFinite(parsed) ? parsed : Number.NaN
}
