import { createHash } from 'node:crypto'
import { constants } from 'node:fs'
import { open } from 'node:fs/promises'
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

async function evidenceDigest(path: string): Promise<string | null> {
  let file: Awaited<ReturnType<typeof open>>
  try { file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW) }
  catch (error) { if (absent(error)) return null; throw error }
  try {
    const stat = await file.stat()
    if (!stat.isFile() || stat.size < 1 || stat.size > commissioningLimits.evidenceBytes) throw new RangeError('Commissioning evidence must be a regular file up to 256 MiB')
    const hash = createHash('sha256'), chunk = new Uint8Array(65536)
    for (let total = 0; ;) {
      const { bytesRead } = await file.read(chunk, 0, chunk.length, null)
      if (!bytesRead) return hash.digest('hex')
      total += bytesRead
      if (total > commissioningLimits.evidenceBytes) throw new RangeError('Commissioning evidence grew during its check')
      hash.update(chunk.subarray(0, bytesRead))
    }
  }
  finally { await file.close() }
}

/** The caller supplies the plan digest it kept from before testing, so limits edited later are refused. */
export async function reviewCommissioningFolder(folder: string, expectedPlanSha256: string, nowMs = Date.now()) {
  const root = resolve(folder), expected = diagnosticHash(expectedPlanSha256)
  const { plan, planSha256 } = await readCommissioningPlan(join(root, 'plan.json'))
  if (planSha256 !== expected) throw new TypeError('The commissioning plan differs from the supplied digest')
  const recordText = await readMissionFile(join(root, 'record.json'), { preserveBom: true, maxBytes: commissioningLimits.fileBytes })
  const record = parseCommissioningRecord(recordText)
  if (record.planSha256 !== planSha256) throw new TypeError('The commissioning record belongs to another plan')
  const claimed = new Map<string, string>()
  for (const { path, sha256 } of record.results.flatMap(row => row.evidence)) {
    if (claimed.has(path) && claimed.get(path) !== sha256) throw new TypeError('One evidence file has two digests')
    claimed.set(path, sha256)
  }
  const verifiedEvidence = new Set<string>()
  for (const [path, sha256] of claimed) if (await evidenceDigest(join(root, path)) === sha256) verifiedEvidence.add(path)
  const journal = await readDiagnosticsFile(join(root, 'journal.ndjson')).then(parseDiagnosticsJournal, (error) => { if (absent(error)) return null; throw error })
  return { ...reviewCommissioning({ plan, record, journal, verifiedEvidence, nowMs }), planSha256, recordSha256: digest(recordText), journalSha256: journal?.verifiedHash ?? null }
}
