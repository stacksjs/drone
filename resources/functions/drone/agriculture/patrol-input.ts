function invalid(): never { throw new TypeError('Invalid patrol field') }
export function record(value: unknown, names: string) {
  const keys = names.split(' ')
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== keys.length || keys.some(k => !Object.hasOwn(value, k))) invalid()
  return value as Record<string, unknown>
}
export function id(value: unknown) {
  if (typeof value !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(value)) invalid()
  return value
}
export function int(value: unknown, low: number, high: number) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < low || value > high) invalid()
  return value
}
