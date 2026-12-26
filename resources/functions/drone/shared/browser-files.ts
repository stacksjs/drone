/** Browser-safe bounded file reading, object URL lifecycle, XML escaping and strict UTC ISO parsing. */

const utcIsoPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/
const bearerTokenPattern = /^[!-~]{1,4096}$/
export const maxSupportedUtcMs = 253402300799999 // 9999-12-31T23:59:59.999Z

export function formatUtcIso(ms: number): string {
  if (typeof ms !== 'number' || !Number.isFinite(ms) || ms < 0 || ms > maxSupportedUtcMs) {
    throw new RangeError('Timestamp outside supported UTC range')
  }
  return new Date(ms).toISOString()
}

export function splitStrictAsciiLines(text: unknown, maxBytes: number, onError: () => never, maxLines?: number): string[] {
  if (typeof text !== 'string' || !utf8ByteLengthWithin(text, maxBytes) || /[^\x20-\x7E\r\n]/.test(text)) onError()
  const normalized = text.replaceAll('\r\n', '\n')
  if (normalized.includes('\r')) onError()
  const stripped = normalized.endsWith('\n') ? normalized.slice(0, -1) : normalized
  return maxLines === undefined ? stripped.split('\n') : stripped.split('\n', maxLines)
}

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

/** Zero-allocation UTF-8 byte-length bound check with early exit. */
export function utf8ByteLengthWithin(text: string, maxBytes: number): boolean {
  if (typeof text !== 'string' || !Number.isFinite(maxBytes) || maxBytes < 0) return false
  if (text.length > maxBytes) return false
  if (text.length * 3 <= maxBytes) return true
  let bytes = 0
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i)
    if (code < 0x80) bytes += 1
    else if (code < 0x800) bytes += 2
    else if (code >= 0xD800 && code <= 0xDBFF && i + 1 < text.length) {
      const low = text.charCodeAt(i + 1)
      if (low >= 0xDC00 && low <= 0xDFFF) { bytes += 4; i++ }
      else bytes += 3
    }
    else bytes += 3
    if (bytes > maxBytes) return false
  }
  return true
}

/** Browser-safe strict JSON parser that rejects duplicate object keys at every nesting depth. */
export function parseStrictJson(text: string): unknown {
  if (typeof text !== 'string') throw new TypeError('JSON text must be a string')
  const result: unknown = JSON.parse(text)
  const containers: (Set<string> | null)[] = []
  for (let position = 0; position < text.length; position++) {
    const ch = text[position]
    if (ch === '{') containers.push(new Set())
    else if (ch === '[') containers.push(null)
    else if (ch === '}' || ch === ']') containers.pop()
    else if (ch === '"') {
      const start = position
      let hasEscape = false
      while (++position < text.length) {
        const code = text.charCodeAt(position)
        if (code === 92) { hasEscape = true; position++ }
        else if (code === 34) break
      }
      let next = position + 1
      while (next < text.length) {
        const ws = text.charCodeAt(next)
        if (ws !== 32 && ws !== 9 && ws !== 10 && ws !== 13) break
        next++
      }
      if (next >= text.length || text.charCodeAt(next) !== 58) continue
      const keys = containers.at(-1)
      if (!keys) throw new SyntaxError('Invalid JSON object key')
      const key = hasEscape ? JSON.parse(text.slice(start, position + 1)) as string : text.slice(start + 1, position)
      if (keys.has(key)) throw new SyntaxError('Duplicate JSON object key')
      keys.add(key)
    }
  }
  return result
}

export function parseJsonSafe(text: string, onError: () => never): unknown {
  if (typeof text !== 'string') onError()
  try { return parseStrictJson(text) }
  catch { onError() }
}

/** True when the user agent requests reduced motion. */
export function prefersReducedMotion(): boolean {
  return typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** Combine an optional caller AbortSignal with a timeout, compatible with browsers lacking AbortSignal.any/timeout. */
export function withTimeoutSignal(signal: AbortSignal | undefined, timeoutMs: number): { signal: AbortSignal, cleanup: () => void } {
  const controller = new AbortController()
  const onAbort = () => controller.abort(signal?.reason)
  if (signal) {
    if (signal.aborted) {
      controller.abort(signal.reason)
      return { signal: controller.signal, cleanup: () => {} }
    }
    signal.addEventListener('abort', onAbort, { once: true })
  }
  const timer = setTimeout(() => {
    const err = new Error('Request timed out')
    err.name = 'TimeoutError'
    controller.abort(err)
  }, timeoutMs)
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
    },
  }
}
