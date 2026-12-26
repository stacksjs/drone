import type { DiagnosticJournal, RecordedRuntimeFrame } from './types'
import { diagnosticTime } from './journal'
import { runtimeFlags, runtimeProtocol } from '../runtime/protocol'

/** Pure diagnostic projection of verified records, never a transport or authority session. */
export function createDiagnosticsReplay(input: DiagnosticJournal, options: { cloneInput?: boolean } = {}) {
  const journal = options.cloneInput === false ? input : structuredClone(input)
  let cursor = 0, now = 0, latest: RecordedRuntimeFrame | null = null, receivedAtMs: number | null = null, commands = 0, boots = 0, wireGaps = 0, replayedStatus = 0
  const statusHighWater = new Map<string, { sequence: number, boardUs: bigint, ticks: number }>()
  const supersededBoots = new Set<string>()
  const limits = journal.header.limits ?? runtimeProtocol, exit = journal.footer?.exit ?? null
  const health = new Set<string>(), transitions: { atMs: number, code: string }[] = []
  function event(atMs: number, code: string) { if (!health.has(code)) { health.add(code); transitions.push({ atMs, code }) } }
  function snapshot() {
    return structuredClone({ nowMs: now, consumed: cursor, total: journal.events.length, durationMs: journal.footer?.atMs ?? journal.events.at(-1)?.atMs ?? 0, completion: journal.completion, loss: journal.loss, evidence: journal.header.evidence, latest, statusAgeMs: receivedAtMs === null ? null : now - receivedAtMs, statusStale: receivedAtMs === null || now - receivedAtMs > limits.freshnessUs / 1000, commands, bootSegments: boots, wireGaps, replayedStatus, health: [...health], transitions, limits, exit: journal.footer && now >= journal.footer.atMs ? exit : null, physicalFlightEnabled: false as const })
  }
  return {
    snapshot,
    advanceTo(atMs: number) {
      diagnosticTime(atMs)
      if (atMs < now) throw new RangeError('Replay must advance monotonically; create a fresh replay to seek backwards')
      while (cursor < journal.events.length && journal.events[cursor]!.atMs <= atMs) {
        const { event: e, atMs: at } = journal.events[cursor++]!
        if (e.kind === 'health') event(at, e.code)
        if (e.kind === 'runtime' && e.direction === 'tx') commands++
        if (e.kind === 'runtime' && e.direction === 'rx') {
          const f = e.frame
          const high = statusHighWater.get(f.bootId), boardUs = BigInt(f.sampleTimeUs)
          const isSupersededBoot = supersededBoots.has(f.bootId)
          const isReplay = isSupersededBoot || Boolean(high && f.sequence <= high.sequence)
          if (!isReplay && (!latest || f.bootId !== latest.bootId)) {
            if (latest) { supersededBoots.add(latest.bootId); event(at, 'boot-change') }
            boots++
          }
          if (isReplay) { replayedStatus++; event(at, 'status-replay') }
          else {
            if (high) {
              wireGaps += f.sequence - high.sequence - 1
              if (boardUs < high.boardUs || f.ticks < high.ticks || (boardUs > high.boardUs) !== (f.ticks > high.ticks)) event(at, 'board-clock-reversal')
            }
            statusHighWater.set(f.bootId, {
              sequence: f.sequence,
              boardUs: high && high.boardUs > boardUs ? high.boardUs : boardUs,
              ticks: high && high.ticks > f.ticks ? high.ticks : f.ticks,
            })
          }
          if (f.bootId === '0' || f.sequence === 0) event(at, 'invalid-runtime-identity')
          if (!(f.flags & runtimeFlags.sampleValid) || f.ticks === 0) event(at, 'runtime-sample-invalid')
          if (f.stateBytes < 1 || f.stateBytes > 128) event(at, 'runtime-state-bounds')
          if (f.leaseUs > limits.maxLeaseUs || Boolean(f.flags & runtimeFlags.leased) !== (f.leaseUs > 0)) event(at, 'lease-inconsistent')
          if (f.deadlineMisses || f.flags & runtimeFlags.deadlineFault || f.maxExecutionUs > limits.deadlineUs) event(at, 'deadline-miss')
          if (f.flags & runtimeFlags.clockFault) event(at, 'clock-discontinuity')
          if (f.flags & runtimeFlags.watchdogReset) event(at, 'watchdog-reset')
          if (!(f.flags & runtimeFlags.neutralOnly)) event(at, 'neutral-profile-missing')
          if (f.flags & ~127) event(at, 'unknown-runtime-flags')
          if (!isReplay) { latest = f; receivedAtMs = at }
        }
      }
      // The exit belongs to the end of the recording, never to an earlier moment.
      if (exit && atMs >= journal.footer!.atMs && (exit.endedBy === 'host' || exit.signal !== null || exit.exitCode !== 0)) event(journal.footer!.atMs, exit.endedBy === 'host' ? 'runtime-stopped-by-host' : 'runtime-crash')
      now = atMs
      return snapshot()
    },
  }
}
export type DiagnosticsReplaySnapshot = ReturnType<ReturnType<typeof createDiagnosticsReplay>['snapshot']>
export function diagnoseDiagnostics(journal: DiagnosticJournal) {
  const replay = createDiagnosticsReplay(journal), result = replay.advanceTo(journal.footer?.atMs ?? journal.events.at(-1)?.atMs ?? 0)
  const exit = journal.footer?.exit ?? null
  const checks = [
    { id: 'completion', state: journal.completion === 'completed' ? 'pass' : 'fail', detail: journal.completion },
    { id: 'record-loss', state: journal.loss.tailUnknown || journal.loss.knownDropped > 0 ? 'fail' : 'pass', detail: journal.loss.tailUnknown ? 'tail-unknown' : String(journal.loss.knownDropped) },
    { id: 'runtime-status', state: result.latest && !result.statusStale ? 'pass' : 'fail', detail: result.latest ? (result.statusStale ? 'stale' : 'recorded') : 'missing' },
    { id: 'runtime-health', state: result.health.length || result.replayedStatus || result.wireGaps ? 'fail' : 'pass', detail: result.health.join(', ') || (result.wireGaps ? 'status-gaps' : 'no-observed-fault') },
    { id: 'runtime-exit', state: !exit ? 'blocked' : exit.endedBy === 'runtime' && exit.signal === null && exit.exitCode === 0 ? 'pass' : 'fail', detail: exit ? `${exit.endedBy === 'host' ? 'stopped-by-host' : exit.signal || exit.exitCode ? 'crashed' : 'clean'}: ${exit.signal ?? `exit ${exit.exitCode}`}` : 'not-recorded' },
    { id: 'physical-commissioning', state: 'blocked', detail: 'independent-hardware-evidence-required' },
    { id: 'signed-update-rollback', state: 'blocked', detail: 'host-slots-only; board-install-and-boot-recovery-required' },
  ] as const
  return { version: 1, runId: journal.header.runId, evidence: journal.header.evidence, verifiedHash: journal.verifiedHash, checks, diagnosticFailures: checks.filter(check => check.state === 'fail').length, commissioningReady: false as const, replay: result, physicalFlightEnabled: false as const }
}
