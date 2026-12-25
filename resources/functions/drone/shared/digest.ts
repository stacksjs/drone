import { createHash } from 'node:crypto'

/** Synchronous SHA-256 hex digest for server/CLI code. */
export function sha256Hex(input: string | Uint8Array): string {
  return createHash('sha256').update(input).digest('hex')
}
