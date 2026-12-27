import type { TrackingSnapshot } from './types'

/** Add a visual interlock to an independently positioned metric follow target. */
export function createVisualLockGuard(options: { selectedLockId: string, read: (nowMs: number) => TrackingSnapshot }) {
  const id = options.selectedLockId
  const read = options.read
  if (typeof id !== 'string' || !id.trim() || typeof read !== 'function') throw new TypeError('Choose a visual lock before creating its guard')
  return (nowMs: number): string | undefined => {
    if (!Number.isFinite(nowMs)) return 'Visual lock lost, unconfirmed, stale or changed'
    let snapshot: TrackingSnapshot
    try { snapshot = read(nowMs) }
    catch { return 'Visual lock lost, unconfirmed, stale or changed' }
    const obs = snapshot.observation
    if (snapshot.state !== 'tracking' || !snapshot.confirmed || !obs
      || !Number.isFinite(obs.horizontalError) || Math.abs(obs.horizontalError) > 1
      || !Number.isFinite(obs.verticalError) || Math.abs(obs.verticalError) > 1
      || snapshot.selected?.id !== id || !Number.isFinite(snapshot.selected.lastSeenAtMs)
      || snapshot.selected.lastSeenAtMs > nowMs || nowMs - snapshot.selected.lastSeenAtMs > 500)
      return 'Visual lock lost, unconfirmed, stale or changed'
  }
}
