import type { OwnedMissionTrace } from './recording'
import { createHash } from 'node:crypto'
import { join, resolve } from 'node:path'
import { runBoundedHostProcess } from '../../host/process'

/** Replaced when the standalone CLI is compiled, because no checkout exists where it runs. */
declare const DRONE_SOURCE_REVISION: MissionSource | undefined
export interface MissionSource { revision: string, modified: boolean }
export interface MissionRunRecord {
  format: 'drone-mission-run'
  version: 1
  command: string
  /** Null when neither a checkout nor a compiled revision could identify the code. */
  source: MissionSource | null
  host: { bun: string, platform: string, arch: string }
  /** What to run again. Files are named by digest, because their paths are private. */
  inputs: { options: Record<string, string | number>, filesSha256: Record<string, string> }
  trace: { version: OwnedMissionTrace['version'], evidence: string, sha256: string }
  physicalFlightEnabled: false
}
export const missionDigest = (text: string) => createHash('sha256').update(text).digest('hex')

export async function readMissionSource(project = resolve(import.meta.dir, '../../../..')): Promise<MissionSource | null> {
  if (typeof DRONE_SOURCE_REVISION !== 'undefined') return DRONE_SOURCE_REVISION
  async function git(...args: string[]) {
    const result = await runBoundedHostProcess(['git', '-C', project, ...args], { cwd: project, timeoutMs: 10000, stdoutBytes: 1_000_000, stderrBytes: 65536, label: 'Mission source inspection' })
    return result.exitCode === 0 ? result.stdout.trim() : null
  }
  if (!await Bun.file(join(project, 'package.json')).exists()) return null
  const revision = await git('rev-parse', 'HEAD').catch(() => null)
  const changes = await git('status', '--porcelain', '--', 'resources/functions', 'app/Commands', 'bin', 'bun.lock').catch(() => null)
  return revision && /^[a-f\d]{40}$/.test(revision) && changes !== null ? { revision, modified: changes !== '' } : null
}
export async function missionRunRecord(run: { command: string, options?: Record<string, string | number>, files?: Record<string, string> }, trace: OwnedMissionTrace, traceText: string): Promise<MissionRunRecord> {
  return {
    format: 'drone-mission-run', version: 1, command: run.command, source: await readMissionSource(),
    host: { bun: Bun.version, platform: process.platform, arch: process.arch },
    inputs: { options: run.options ?? {}, filesSha256: Object.fromEntries(Object.entries(run.files ?? {}).map(([name, text]) => [name, missionDigest(text)])) },
    trace: { version: trace.version, evidence: trace.evidence, sha256: missionDigest(traceText) }, physicalFlightEnabled: false,
  }
}
