import { expectPlainRecord } from '../shared/plain-data'

export const canopyByteLimit = 4 * 1024 * 1024
export function invalid(): never { throw new TypeError('Invalid canopy evidence') }
export function record(input: unknown, fields: string): Record<string, unknown> {
  return expectPlainRecord(input, fields.split(' '), invalid)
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
