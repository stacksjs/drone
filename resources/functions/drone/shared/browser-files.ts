/** Browser-safe bounded file reading, object URL lifecycle, XML escaping and strict UTC ISO parsing. */

const utcIsoPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/
const bearerTokenPattern = /^[!-~]{1,4096}$/

export async function readBoundedBytes(file: File, maxBytes: number, onError?: string | (() => never)): Promise<ArrayBuffer> {
  const fail = (oversized: boolean): never => {
    if (typeof onError === 'function') onError()
    if (typeof onError === 'string') {
      throw oversized
        ? new RangeError(`${onError} exceeds ${maxBytes} byte limit.`)
        : new TypeError(`${onError} is empty or changed while reading.`)
    }
    throw new TypeError('Invalid file size')
  }
  if (!file || !Number.isSafeInteger(file.size) || file.size < 1 || file.size > maxBytes) fail(Boolean(file && file.size > maxBytes))
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size || bytes.byteLength > maxBytes) fail(bytes.byteLength > maxBytes)
  return bytes
}

export async function readBoundedUtf8File(file: File, maxBytes: number, onError?: string | (() => never)): Promise<string> {
  const bytes = await readBoundedBytes(file, maxBytes, onError)
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
}

export function createObjectUrl(blob: Blob): string {
  return URL.createObjectURL(blob)
}

export function releaseObjectUrl(url: string | null | undefined): void {
  if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

export function isValidBearerToken(token: unknown): token is string {
  return typeof token === 'string' && bearerTokenPattern.test(token)
}

export function escapeXml(value: unknown): string {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&#39;')
}

export function parseStrictUtcIso(value: string): number | null {
  if (typeof value !== 'string' || !utcIsoPattern.test(value)) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  const canonical = value.includes('.') ? value : value.replace(/Z$/, '.000Z')
  return new Date(ms).toISOString() === canonical ? ms : null
}
