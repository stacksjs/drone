import { createHash } from 'node:crypto'
export function digest(input: string | Uint8Array) { return createHash('sha256').update(input).digest('hex') }
