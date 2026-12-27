/** Unchanged local limits for a stalled drain and for unsettled write callbacks. */
export const outputDeadlineMs = 500

export interface OutputExpiry {
  /** The deadline reported to the caller. Drain is named when both have passed. */
  readonly cause: 'drain' | 'write-progress'
  /** Clock value the adapter compared with the deadlines, not when a caller noticed. */
  readonly decidedAtMs: number
  /** Null when the stream was not backpressured at the decision. */
  readonly drainDeadlineMs: number | null
  /** Null when every accepted write had settled at the decision. */
  readonly writeProgressDeadlineMs: number | null
}

/**
 * Tracks one stream's accepted output. A backpressured stream still holds
 * unsettled writes, so both deadlines can run at once. The older callback may
 * expire first, and a late poll can find both already past.
 */
export function createOutputDeadlines(now: () => number) {
  let blockedSince: number | null = null, pendingBytes = 0, lastProgress = 0
  let expiry: OutputExpiry | null = null
  return {
    accepted(bytes: number) {
      if (pendingBytes === 0) lastProgress = now()
      pendingBytes += bytes
    },
    /** Callbacks after a failure release their bytes without crediting progress. */
    settled(bytes: number, progress: boolean) {
      pendingBytes = Math.max(0, pendingBytes - bytes)
      if (progress) lastProgress = now()
    },
    blocked() { if (blockedSince === null) blockedSince = now() },
    drained() { blockedSince = null },
    /** The first expiry is retained. Later progress cannot revise it. */
    check() {
      if (expiry) return expiry
      const decidedAtMs = now()
      const drainDeadlineMs = blockedSince === null ? null : blockedSince + outputDeadlineMs
      const writeProgressDeadlineMs = pendingBytes > 0 ? lastProgress + outputDeadlineMs : null
      const drain = drainDeadlineMs !== null && decidedAtMs >= drainDeadlineMs
      if (drain || (writeProgressDeadlineMs !== null && decidedAtMs >= writeProgressDeadlineMs))
        expiry = { cause: drain ? 'drain' : 'write-progress', decidedAtMs, drainDeadlineMs, writeProgressDeadlineMs }
      return expiry
    },
    snapshot() {
      return {
        backpressured: blockedSince !== null, pendingCallbackBytes: pendingBytes, blockedSinceMs: blockedSince,
        lastWriteProgressAtMs: pendingBytes > 0 ? lastProgress : null, expiry: expiry && { ...expiry },
      }
    },
  }
}
