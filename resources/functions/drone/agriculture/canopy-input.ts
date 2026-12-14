import { createHash } from 'node:crypto'
export const canopyByteLimit = 4 * 1024 * 1024
export function invalid(): never { throw new TypeError('Invalid canopy evidence') }
export function digest(input: string | Uint8Array) { return createHash('sha256').update(input).digest('hex') }
export function record(input: unknown, fields: string): Record<string, unknown> {
  const names = fields.split(' ')
  if (!input || typeof input !== 'object' || Array.isArray(input) || Object.keys(input).length !== names.length || names.some(key => !Object.hasOwn(input, key))) invalid()
  return input as Record<string, unknown>
}
export function numeric(value: unknown, low: number, high: number, integer = false) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < low || value > high || (integer && !Number.isSafeInteger(value))) invalid()
  return value
}
export function id(value: unknown) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value)) invalid()
  return value
}
export function time(value: unknown) { return numeric(value, 0, 8640000000000000, true) }
