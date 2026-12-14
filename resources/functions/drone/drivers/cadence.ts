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
