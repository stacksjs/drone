import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { readMissionFile } from '../missions/files'
import { commissioningLimits, parseCommissioningPlan, parseCommissioningRecord, reviewCommissioning } from './commissioning'
import { readDiagnosticsFile } from './files'
import { diagnosticHash, parseDiagnosticsJournal } from './journal'

const digest = (text: string) => createHash('sha256').update(text).digest('hex')
const absent = (error: unknown) => (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'

export async function readCommissioningPlan(path: string) {
  const text = await readMissionFile(path, { preserveBom: true, maxBytes: commissioningLimits.fileBytes })
  return { plan: parseCommissioningPlan(text), planSha256: digest(text) }
}

async function evidenceDigest(path: string, remainingBytes: number): Promise<{ sha256: string, bytes: number } | null> {
  let file: Awaited<ReturnType<typeof open>>
  try { file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW) }
  catch (error) { if (absent(error)) return null; throw error }
  try {
    const stat = await file.stat()
    const cap = Math.min(commissioningLimits.evidenceBytes, remainingBytes)
    if (!stat.isFile() || stat.size < 1 || stat.size > commissioningLimits.evidenceBytes) throw new RangeError('Commissioning evidence must be a regular file up to 256 MiB')
    if (stat.size > remainingBytes) throw new RangeError('Commissioning total evidence budget exceeded')
    const hash = createHash('sha256'), chunk = new Uint8Array(65536)
    for (let total = 0; ;) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
      if (!bytesRead) {
        if (total < 1 || total !== stat.size) throw new RangeError('Commissioning evidence size changed during its check')
        return { sha256: hash.digest('hex'), bytes: total }
      }
      total += bytesRead
      if (total > cap) throw new RangeError('Commissioning evidence grew during its check')
      hash.update(chunk.subarray(0, bytesRead))
    }
  }
  finally { await file.close() }
}

/** The caller supplies the plan digest it kept from before testing, so limits edited later are refused. */
export async function reviewCommissioningFolder(folder: string, expectedPlanSha256: string, nowMs = Date.now()) {
  const root = resolve(folder), expected = diagnosticHash(expectedPlanSha256)
  const rootStat = await lstat(root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) throw new TypeError('Commissioning folder must be a real directory')
  const { plan, planSha256 } = await readCommissioningPlan(join(root, 'plan.json'))
  if (planSha256 !== expected) throw new TypeError('The commissioning plan differs from the supplied digest')
  const recordText = await readMissionFile(join(root, 'record.json'), { preserveBom: true, maxBytes: commissioningLimits.fileBytes })
  const record = parseCommissioningRecord(recordText)
  if (record.planSha256 !== planSha256) throw new TypeError('The commissioning record belongs to another plan')
  const claimed = new Map<string, { path: string, sha256: string }>()
  for (const { path, sha256 } of record.results.flatMap(row => row.evidence)) {
    const key = path.toLowerCase()
    const existing = claimed.get(key)
    if (existing) {
      if (existing.sha256 !== sha256) throw new TypeError('One evidence file has two digests')
      if (existing.path !== path) throw new TypeError('Conflicting case aliases for commissioning evidence file')
    }
    else {
      claimed.set(key, { path, sha256 })
      if (claimed.size > commissioningLimits.distinctEvidenceFiles) throw new RangeError('Commissioning evidence file count exceeds budget')
    }
  }
  const verifiedEvidence = new Set<string>()
  let remainingBytes = commissioningLimits.totalEvidenceBytes
  for (const { path, sha256 } of claimed.values()) {
    const result = await evidenceDigest(join(root, path), remainingBytes)
    if (result) {
      remainingBytes -= result.bytes
      if (result.sha256 === sha256) verifiedEvidence.add(path)
    }
  }
  const journal = await readDiagnosticsFile(join(root, 'journal.ndjson')).then(parseDiagnosticsJournal, (error) => { if (absent(error)) return null; throw error })
  return { ...reviewCommissioning({ plan, record, journal, verifiedEvidence, nowMs }), planSha256, recordSha256: digest(recordText), journalSha256: journal?.verifiedHash ?? null }
}
