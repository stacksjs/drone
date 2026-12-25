import { printErrorAsyncSafe } from '@stacksjs/cli/output'

/** Parse a required or optional non-empty integer CLI option within inclusive bounds. */
export function parseCliInteger(raw: unknown, name: string, bounds: { min?: number, max?: number, fallback?: number } = {}): number {
  if (raw === undefined || raw === null) {
    if (bounds.fallback !== undefined) return bounds.fallback
    throw new TypeError(`Missing required integer option ${name}`)
  }
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
  if (!/^[+-]?\d+$/.test(text)) throw new TypeError(`Invalid integer for ${name}`)
  const value = Number(text)
  if (!Number.isSafeInteger(value)) throw new RangeError(`Out-of-range integer for ${name}`)
  if (bounds.min !== undefined && value < bounds.min) throw new RangeError(`${name} must be >= ${bounds.min}`)
  if (bounds.max !== undefined && value > bounds.max) throw new RangeError(`${name} must be <= ${bounds.max}`)
  return value
}

/** Parse a required or optional non-empty finite floating-point CLI option within inclusive bounds. */
export function parseCliNumber(raw: unknown, name: string, bounds: { min?: number, max?: number, fallback?: number } = {}): number {
  if (raw === undefined || raw === null) {
    if (bounds.fallback !== undefined) return bounds.fallback
    throw new TypeError(`Missing required numeric option ${name}`)
  }
  const text = typeof raw === 'number' ? String(raw) : typeof raw === 'string' ? raw.trim() : ''
  if (!text) throw new TypeError(`Invalid number for ${name}`)
  const value = Number(text)
  if (!Number.isFinite(value)) throw new TypeError(`Invalid number for ${name}`)
  if (bounds.min !== undefined && value < bounds.min) throw new RangeError(`${name} must be >= ${bounds.min}`)
  if (bounds.max !== undefined && value > bounds.max) throw new RangeError(`${name} must be <= ${bounds.max}`)
  return value
}

/** Execute a CLI handler with standardized error reporting and exit code assignment. */
export async function runCliHandler(work: () => Promise<void>, fallbackMessage: string): Promise<void> {
  try {
    await work()
  }
  catch (error) {
    process.exitCode = 1
    await printErrorAsyncSafe(error instanceof Error && error.message ? error.message : fallbackMessage)
  }
}
