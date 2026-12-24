import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'
import { BoundedTextFileError, readBoundedBytes } from '@stacksjs/storage/bounded-text-file'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import type { OwnedMissionTrace } from './recording'
import { missionLimits } from './engine'
import { parseOwnedMissionTrace } from './recording'
import { missionRunRecord } from './provenance'
/** Private local simulation artifacts only. No application storage or hardware transport is opened. */
export async function readMissionFile(path: string, options: { preserveBom?: boolean, maxBytes?: number } = {}): Promise<string> {
  const maxBytes = options.maxBytes ?? missionLimits.bytes
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 16 * 1024 * 1024) throw new RangeError('Invalid artifact read budget (1 byte..16 MiB)')
  let bytes: Uint8Array
  try {
    bytes = await readBoundedBytes(path, { maxBytes })
  }
  catch (error) {
    if (error instanceof BoundedTextFileError && (error.code === 'NOT_REGULAR_FILE' || error.code === 'FILE_TOO_LARGE')) {
      throw new RangeError(`Artifact must be a regular file up to ${maxBytes} bytes`)
    }
    throw error
  }
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: options.preserveBom ?? false }).decode(bytes)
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
    await writePrivateFile(target, contents, { exclusive: true, syncDir: true })
  }
  return path
}
