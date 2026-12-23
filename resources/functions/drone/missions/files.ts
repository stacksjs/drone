import { constants } from 'node:fs'
import { mkdir, open } from 'node:fs/promises'
import { resolve } from 'node:path'
import type { OwnedMissionTrace } from './recording'
import { missionLimits } from './engine'
import { parseOwnedMissionTrace } from './recording'
import { missionRunRecord } from './provenance'
/** Private local simulation artifacts only. No application storage or hardware transport is opened. */
export async function readMissionFile(path: string, options: { preserveBom?: boolean, maxBytes?: number } = {}): Promise<string> {
  const maxBytes = options.maxBytes ?? missionLimits.bytes
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 16 * 1024 * 1024) throw new RangeError('Invalid artifact read budget (1 byte..16 MiB)')
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size > maxBytes) throw new RangeError(`Artifact must be a regular file up to ${maxBytes} bytes`)
    const buffer = new Uint8Array(maxBytes + 1)
    let used = 0
    while (used < buffer.length) {
      const { bytesRead } = await file.read(buffer, used, buffer.length - used, null)
      if (bytesRead === 0) break
      used += bytesRead
    }
    if (used > maxBytes) throw new RangeError('Artifact exceeds its read budget')
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: options.preserveBom ?? false }).decode(buffer.subarray(0, used))
  }
  finally { await file.close() }
}
/** `run.json` is written last, so its presence and digest show that the trace beside it is complete. */
export async function writeMissionTrace(directory: string, trace: OwnedMissionTrace, run: Parameters<typeof missionRunRecord>[0]): Promise<string> {
  const text = `${JSON.stringify(trace)}\n`
  // Recompute before persistence. A completed write remains an unsigned simulator artifact.
  parseOwnedMissionTrace(text)
  const record = await missionRunRecord(run, trace, text)
  const root = resolve(directory)
  await mkdir(root, { mode: 0o700 })
  const path = resolve(root, 'mission.json')
  for (const [target, contents] of [[path, text], [resolve(root, 'run.json'), `${JSON.stringify(record, null, 2)}\n`]] as const) {
    const file = await open(target, 'wx', 0o600)
    try { await file.writeFile(contents); await file.sync() }
    finally { await file.close() }
  }
  return path
}
