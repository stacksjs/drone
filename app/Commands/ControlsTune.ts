import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, unlinkSync } from 'node:fs'
import { open } from 'node:fs/promises'
import { resolve } from 'node:path'
import { defineCommand } from '@stacksjs/cli'
import { printAsync, printErrorAsyncSafe } from '@stacksjs/cli/output'
import { parseNumberOption } from '@stacksjs/cli/parse'
import { parseJsonText } from '@stacksjs/router/json'
import { readBoundedTextFile } from '@stacksjs/storage/bounded-text-file'
import { writePrivateFile } from '@stacksjs/storage/private-file'
import type { TuningAxis, TuningRecord } from '../../resources/functions/drone/controls/tuning'
import { createTuningRecord, proposeTuningStep, tuningAxes, verifyTuningRecord } from '../../resources/functions/drone/controls/tuning'
import { optionalBooleanOption, optionalStringOption, requirePathArg, requireStringOption } from '../../resources/functions/drone/shared/cli-options'

const recordByteLimit = 1048576
const maxLockBytes = 256
const emptyLockGraceMs = 5000

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  }
  catch (error) {
    return (error as NodeJS.ErrnoException | null)?.code === 'EPERM'
  }
}

function unlinkIfSameInodeSync(lockPath: string, dev: number | bigint, ino: number | bigint): void {
  try {
    const current = lstatSync(lockPath, { bigint: true })
    if (current.isFile() && current.dev === BigInt(dev) && current.ino === BigInt(ino)) {
      unlinkSync(lockPath)
    }
  }
  catch {}
}

function tryReclaimStaleLock(lockPath: string): boolean {
  let fd: number | undefined
  try {
    fd = openSync(lockPath, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
    const info = fstatSync(fd, { bigint: true })
    if (!info.isFile() || info.size > BigInt(maxLockBytes)) return false
    const size = Number(info.size)
    if (size === 0) {
      const mtimeMs = Number(info.mtimeMs)
      if (Date.now() - mtimeMs > emptyLockGraceMs) {
        unlinkIfSameInodeSync(lockPath, info.dev, info.ino)
        return true
      }
      return false
    }
    const buf = Buffer.alloc(size)
    let offset = 0
    while (offset < size) {
      const n = readSync(fd, buf, offset, size - offset, offset)
      if (n <= 0) break
      offset += n
    }
    const parsed = JSON.parse(buf.subarray(0, offset).toString('utf8')) as { pid?: unknown }
    if (typeof parsed?.pid === 'number' && !isProcessAlive(parsed.pid)) {
      unlinkIfSameInodeSync(lockPath, info.dev, info.ino)
      return true
    }
  }
  catch {}
  finally {
    if (fd !== undefined) try { closeSync(fd) } catch {}
  }
  return false
}

async function withRecordLock<T>(targetPath: string, work: () => Promise<T>): Promise<T> {
  const lockPath = `${resolve(targetPath)}.lock`
  const lockFlags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0)
  let handle: Awaited<ReturnType<typeof open>>
  try {
    handle = await open(lockPath, lockFlags, 0o600)
  }
  catch (error) {
    if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST' && tryReclaimStaleLock(lockPath)) {
      handle = await open(lockPath, lockFlags, 0o600)
    }
    else if ((error as NodeJS.ErrnoException | null)?.code === 'EEXIST') {
      throw new Error('Another controls:tune operation is already updating this record')
    }
    else throw error
  }
  let lockIdentity: { dev: bigint, ino: bigint } | null = null
  try {
    const stat = await handle.stat({ bigint: true })
    lockIdentity = { dev: stat.dev, ino: stat.ino }
  }
  catch (error) {
    await handle.close().catch(() => {})
    throw error
  }
  const cleanupSync = () => {
    if (lockIdentity) unlinkIfSameInodeSync(lockPath, lockIdentity.dev, lockIdentity.ino)
  }
  const onSigInt = () => { cleanupSync(); process.exit(130) }
  const onSigTerm = () => { cleanupSync(); process.exit(143) }
  process.once('SIGINT', onSigInt)
  process.once('SIGTERM', onSigTerm)
  try {
    try {
      await handle.writeFile(`${JSON.stringify({ pid: process.pid, createdAt: new Date().toISOString() })}\n`)
    }
    finally {
      await handle.close()
    }
    return await work()
  }
  finally {
    process.removeListener('SIGINT', onSigInt)
    process.removeListener('SIGTERM', onSigTerm)
    cleanupSync()
  }
}

export default defineCommand({
  name: 'controls:tune <record>',
  description: 'Propose one gated manual rate gain change and append it to a hash-chained tuning record',
  options: {
    '--axis <axis>': 'roll, pitch or yaw',
    '--to <scale>': 'New rate gain scale for that axis, 0.5..2.5, at most 1.5 times the current one either way',
    '--reason <text>': 'Why the change is made, up to 200 characters',
    '--operator <name>': 'Who made the change, up to 200 characters',
    '--init': 'Create the record if the file does not exist yet',
    '--verify': 'Only replay the record and print its scales',
  },
  async handle(options, path) {
    try {
      const recordPath = requirePathArg(path, 'A record path is required')
      const verify = optionalBooleanOption(options.verify, 'Invalid --verify flag') ?? false
      const init = optionalBooleanOption(options.init, 'Invalid --init flag') ?? false
      if (verify) {
        const record = parseJsonText(await readBoundedTextFile(recordPath, { maxBytes: recordByteLimit }), { rejectDuplicateKeys: true }) as TuningRecord
        await printAsync(JSON.stringify({ scales: await verifyTuningRecord(record), entries: record.entries.length }, null, 2))
        return
      }
      const axis = requireStringOption(options.axis, 'Unknown tuning axis')
      if (!tuningAxes.includes(axis as TuningAxis)) throw new RangeError('Unknown tuning axis')
      const to = parseNumberOption(options.to, { name: 'to' })
      const reason = optionalStringOption(options.reason, 'Supply a single --reason text') ?? ''
      const operator = optionalStringOption(options.operator, 'Supply a single --operator name') ?? ''
      await withRecordLock(recordPath, async () => {
        let record: TuningRecord
        try {
          record = parseJsonText(await readBoundedTextFile(recordPath, { maxBytes: recordByteLimit }), { rejectDuplicateKeys: true }) as TuningRecord
        }
        catch (error) {
          if ((error as NodeJS.ErrnoException | null)?.code === 'ENOENT') {
            if (!init) throw new RangeError('No tuning record at that path; pass --init to start one')
            record = await createTuningRecord()
          }
          else throw error
        }
        const result = await proposeTuningStep(record, { axis: axis as TuningAxis, to, reason, operator })
        if (result.accepted) {
          await writePrivateFile(recordPath, `${JSON.stringify(result.record, null, 2)}\n`, { exclusive: false, syncDir: true })
        }
        await printAsync(JSON.stringify({ accepted: result.accepted, scales: await verifyTuningRecord(result.record), check: result.check }, null, 2))
        if (!result.accepted) process.exitCode = 1
      })
    }
    catch (error) { process.exitCode = 1; await printErrorAsyncSafe(error instanceof Error ? error.message : String(error)) }
  },
})
