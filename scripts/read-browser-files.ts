import { open, readdir, realpath, stat } from 'node:fs/promises'
import { dirname, join } from 'node:path'

const maximumFiles = 2000, maximumBytes = 2 * 1024 ** 3

/**
 * Reads the installed browser once, so its first launch does not wait for a cold disk. A hosted runner
 * can take longer to load about 300 MB than the 20 s in which a launched browser must answer.
 * The launch deadline stays the same. This time is measured and reported separately.
 */
export async function readBrowserFiles(executable: string) {
  const directory = dirname(await realpath(executable)), started = performance.now(), chunk = new Uint8Array(4 * 1024 * 1024)
  let files = 0, bytes = 0
  const visit = async (path: string): Promise<void> => {
    for (const entry of await readdir(path, { withFileTypes: true })) {
      const child = join(path, entry.name)
      // Links can leave the browser's own folder, so only its real files are read.
      if (entry.isDirectory()) { await visit(child); continue }
      if (!entry.isFile()) continue
      if (++files > maximumFiles || bytes + (await stat(child)).size > maximumBytes) throw new Error('Browser folder exceeds its read bound')
      const file = await open(child, 'r')
      try {
        for (;;) {
          const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
          if (bytesRead === 0) break
          bytes += bytesRead
        }
      }
      finally { await file.close() }
    }
  }
  await visit(directory)
  return { evidence: 'browser-files-read' as const, directory, files, bytes, elapsedMs: Math.round(performance.now() - started) }
}

if (import.meta.main) {
  if (process.argv.length !== 3 || !process.argv[2]) throw new Error('Usage: bun scripts/read-browser-files.ts <browser>')
  console.log(JSON.stringify(await readBrowserFiles(process.argv[2])))
}
