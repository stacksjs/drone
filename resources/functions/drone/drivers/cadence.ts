interface Stream {
  frames: number
  lastMs: number
  longestMs: number
}

function stream(start: number): Stream { return { frames: 0, lastMs: start, longestMs: 0 } }

/** Receipt timing only. Include both edges of the observation period so silence stays visible. */
export function createCadenceWindow(start: number) {
  const heartbeat = stream(start), localPosition = stream(start), systemStatus = stream(start)
  return {
    receive(id: number, at: number) {
      const row = id === 0 ? heartbeat : id === 32 ? localPosition : id === 1 ? systemStatus : undefined
      if (!row) return
      row.longestMs = Math.max(row.longestMs, at - row.lastMs)
      row.lastMs = at
      row.frames++
    },
    snapshot(end: number) {
      const elapsedMs = end - start
      function report(row: Stream) {
        return {
          frames: row.frames,
          hz: elapsedMs > 0 ? row.frames * 1000 / elapsedMs : null,
          maxGapMs: Math.max(row.longestMs, end - row.lastMs),
        }
      }
      return { elapsedMs, heartbeat: report(heartbeat), localPosition: report(localPosition), systemStatus: report(systemStatus) }
    },
  }
}

export type CadenceReport = ReturnType<ReturnType<typeof createCadenceWindow>['snapshot']>

/** Check a recorded snapshot using the same unrounded rate as its producer. */
export function validSurveyCadence(report: CadenceReport, gapLimitMs: number) {
  const { elapsedMs, heartbeat, localPosition, systemStatus } = report
  return Number.isFinite(elapsedMs) && elapsedMs > 0
    && [heartbeat, localPosition, systemStatus].every(stream =>
      Number.isSafeInteger(stream.frames) && stream.frames > 1
      && Number.isFinite(stream.maxGapMs) && stream.maxGapMs > 0 && stream.maxGapMs <= gapLimitMs
      && stream.maxGapMs <= elapsedMs && stream.hz === stream.frames * 1000 / elapsedMs)
}
