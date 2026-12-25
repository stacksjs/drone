/** Browser-safe bounded UTF-8 file reading and strict UTC ISO timestamp parsing. */

const utcIsoPattern = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/

export async function readBoundedUtf8File(file: File, maxBytes: number, onError?: () => never): Promise<string> {
  const fail = (): never => {
    if (onError) onError()
    throw new TypeError('Invalid file size')
  }
  if (!file || file.size < 1 || file.size > maxBytes) fail()
  const bytes = await file.arrayBuffer()
  if (bytes.byteLength !== file.size) fail()
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
}

export function parseStrictUtcIso(value: string): number | null {
  if (typeof value !== 'string' || !utcIsoPattern.test(value)) return null
  const ms = Date.parse(value)
  if (!Number.isFinite(ms)) return null
  const canonical = value.includes('.') ? value : value.replace(/Z$/, '.000Z')
  return new Date(ms).toISOString() === canonical ? ms : null
}
