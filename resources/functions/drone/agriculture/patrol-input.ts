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
const b64Decode = new Int8Array(128).fill(-1)
for (let i = 0; i < 26; i++) { b64Decode[65 + i] = i; b64Decode[97 + i] = 26 + i }
for (let i = 0; i < 10; i++) b64Decode[48 + i] = 52 + i
b64Decode[43] = 62
b64Decode[47] = 63
/** Verify canonical padded RFC 4648 base64 for an exact decoded byte length without re-encoding. */
export function isCanonicalBase64(value: string, expectedBytes: number): boolean {
  const expectedLen = Math.ceil(expectedBytes / 3) * 4
  if (value.length !== expectedLen) return false
  if (expectedBytes === 0) return true
  const rem = expectedBytes % 3
  const pad = rem === 0 ? 0 : 3 - rem
  const dataLen = expectedLen - pad
  for (let i = 0; i < dataLen; i++) {
    const code = value.charCodeAt(i)
    if (code >= 128 || b64Decode[code]! < 0) return false
  }
  for (let i = dataLen; i < expectedLen; i++) {
    if (value.charCodeAt(i) !== 61) return false
  }
  if (rem === 1 && (b64Decode[value.charCodeAt(dataLen - 1)]! & 0x0f) !== 0) return false
  if (rem === 2 && (b64Decode[value.charCodeAt(dataLen - 1)]! & 0x03) !== 0) return false
  return true
}
