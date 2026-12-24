import { parseStrictIntegerParam, parseStrictQuery, StrictQueryError } from '@stacksjs/router'
import { PublicSafetyAccessError } from './errors'

export function strictIncidentQuery(url: string, allowedKeys: readonly string[], message: string): Record<string, string> {
  try { return parseStrictQuery(url, allowedKeys) }
  catch (error) {
    if (error instanceof StrictQueryError) throw new PublicSafetyAccessError(422, message)
    throw error
  }
}

export function strictCanonicalInteger(raw: string | undefined, options: { name: string, fallback?: number, min: number, max: number }, message: string): number {
  try {
    const value = parseStrictIntegerParam(raw, options)
    if (raw !== undefined && String(value) !== raw) throw new PublicSafetyAccessError(422, message)
    return value
  }
  catch (error) {
    if (error instanceof StrictQueryError) throw new PublicSafetyAccessError(422, message)
    throw error
  }
}
