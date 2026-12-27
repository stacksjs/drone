/** Strict CLI option validators rejecting repeated-flag arrays and unsafe integers. */

export function requireStringOption(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(message)
  return value
}

export function optionalStringOption(value: unknown, message: string): string | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'string' || value.length === 0) throw new TypeError(message)
  return value
}

export function optionalBooleanOption(value: unknown, message: string): boolean | undefined {
  if (value === undefined) return undefined
  if (typeof value !== 'boolean') throw new TypeError(message)
  return value
}

export function requirePathArg(value: unknown, message: string): string {
  if (typeof value !== 'string' || value.length === 0 || value.includes('\0')) throw new TypeError(message)
  return value
}

export function parseStrictNonNegativeInt(value: unknown, message: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) throw new TypeError(message)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || String(parsed) !== value || parsed > max) throw new TypeError(message)
  return parsed
}

export function parseStrictPositiveInt(value: unknown, message: string, max = Number.MAX_SAFE_INTEGER): number {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) throw new TypeError(message)
  const parsed = Number(value)
  if (!Number.isSafeInteger(parsed) || String(parsed) !== value || parsed > max) throw new TypeError(message)
  return parsed
}
