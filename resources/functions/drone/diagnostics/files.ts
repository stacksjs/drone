import { randomBytes } from 'node:crypto'
import { constants } from 'node:fs'
import { open, mkdir, rename, rm, unlink } from 'node:fs/promises'
import { resolve, join, dirname } from 'node:path'
import { diagnosticLimits } from './types'
import { hashDiagnostic, parseDiagnosticsJournal } from './journal'

export async function syncDirectory(dir: string) {
  const handle = await open(dir, constants.O_RDONLY | (constants.O_DIRECTORY ?? 0))
  try { await handle.sync() }
  catch (error) {
    const code = (error as NodeJS.ErrnoException).code
    if (code !== 'EINVAL' && code !== 'EBADF' && code !== 'EROFS' && code !== 'EPERM') throw error
  }
  finally { await handle.close() }
}

/**
 * Bounded regular-file read with crash-tail tolerance. Scans for the final `\n`
 * on raw bytes before fatal UTF-8 decoding so a torn multi-byte UTF-8 crash tail
 * never breaks recovery of the verified `fsync`-ed prefix.
 */
export async function readDiagnosticsFile(path: string): Promise<string> {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0))
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > diagnosticLimits.fileBytes) throw new TypeError('Select a regular diagnostic file up to 4 MiB')
    const hardCap = diagnosticLimits.fileBytes + 1
    let bytes = new Uint8Array(Math.min(Math.max(stat.size + 1, 1), hardCap))
    let length = 0
    while (true) {
      if (length === bytes.length) {
        if (length >= hardCap) throw new RangeError('Diagnostic file grew beyond 4 MiB')
        const grown = new Uint8Array(Math.min(Math.max(bytes.length * 2, 4096), hardCap))
        grown.set(bytes)
        bytes = grown
      }
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, null)
      if (!bytesRead) break
      length += bytesRead
      if (length > diagnosticLimits.fileBytes) throw new RangeError('Diagnostic file grew beyond 4 MiB')
    }
    const slice = bytes.subarray(0, length)
    let lastNewline = -1
    for (let i = slice.length - 1; i >= 0; i--) {
      if (slice[i] === 0x0A) { lastNewline = i; break }
    }
    const decoder = new TextDecoder('utf-8', { fatal: true })
    if (lastNewline < 0) return decoder.decode(slice)
    const completePrefix = decoder.decode(slice.subarray(0, lastNewline + 1))
    const rawTail = slice.subarray(lastNewline + 1)
    if (rawTail.length === 0) return completePrefix
    try {
      return completePrefix + decoder.decode(rawTail)
    }
    catch {
      // Preserve exact discarded tail byte count using safe ASCII padding when the
      // uncommitted crash tail was torn mid-UTF-8 sequence.
      return completePrefix + ' '.repeat(rawTail.length)
    }
  }
  finally { await file.close() }
}
/** Export only complete, verified, schema-checked records. A crash tail is discarded and remains marked unfinalized. */
export async function exportDiagnostics(inputPath: string, outputDirectory: string) {
  const text = await readDiagnosticsFile(inputPath)
  const journal = await parseDiagnosticsJournal(text)
  const verified = `${[journal.header, ...journal.events, ...(journal.footer ? [journal.footer] : [])].map(row => JSON.stringify(row)).join('\n')}\n`
  const directory = resolve(outputDirectory)
  await mkdir(directory, { mode: 0o700 })
  const path = join(directory, 'journal.ndjson')
  const tmp = join(directory, `.journal.${process.pid}.${randomBytes(8).toString('hex')}.tmp`)
  let handle: Awaited<ReturnType<typeof open>> | null = null
  let moved = false
  try {
    handle = await open(tmp, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | (constants.O_NOFOLLOW ?? 0), 0o600)
    const encoded = new TextEncoder().encode(verified)
    for (let offset = 0; offset < encoded.length;) {
      const { bytesWritten } = await handle.write(encoded, offset, encoded.length - offset)
      if (bytesWritten <= 0) throw new Error('Short diagnostic export write')
      offset += bytesWritten
    }
    await handle.sync()
    await handle.close()
    handle = null
    await rename(tmp, path)
    moved = true
    await syncDirectory(directory)
    await syncDirectory(dirname(directory))
  }
  finally {
    if (handle) await handle.close().catch(() => {})
    if (!moved) {
      await unlink(tmp).catch(() => {})
      await rm(directory, { recursive: true, force: true }).catch(() => {})
    }
  }
  return { path, sha256: await hashDiagnostic(verified), completion: journal.completion, loss: journal.loss, discardedTailBytes: journal.discardedTailBytes }
}
