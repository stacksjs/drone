const utf8Encoder = new TextEncoder()

/** Browser-safe WebCrypto SHA-256 hex digest. */
export async function sha256HexWeb(input: string | ArrayBuffer | Uint8Array): Promise<string> {
  const bytes: BufferSource = typeof input === 'string'
    ? utf8Encoder.encode(input)
    : input instanceof ArrayBuffer
      ? input
      : (input.buffer instanceof ArrayBuffer ? input as Uint8Array<ArrayBuffer> : new Uint8Array(input))
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('')
}
