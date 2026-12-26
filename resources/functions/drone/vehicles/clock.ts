/**
 * Shared monotonic control-step clock for simulated vehicle controllers.
 * Rejects non-finite, negative, or reversed timestamps without corrupting the last valid epoch,
 * returns dtS = 0 on duplicate or disabled epochs, and enforces the schedule-gap ceiling
 * only while control authority is enabled.
 */
export function createVehicleControllerClock(maxGapMs: number, defaultDtS = 0.02) {
  if (!Number.isFinite(maxGapMs) || maxGapMs <= 0 || !Number.isFinite(defaultDtS) || defaultDtS <= 0) {
    throw new RangeError('Invalid controller clock configuration')
  }
  let lastSeenNow = -Infinity
  let lastEnabledNow = -Infinity
  return {
    step(nowMs: number, enabled: boolean): { ok: boolean, dtS: number } {
      if (!Number.isFinite(nowMs) || nowMs < 0 || (lastSeenNow !== -Infinity && nowMs < lastSeenNow)) {
        return { ok: false, dtS: 0 }
      }
      const sameAsLastSeen = lastSeenNow !== -Infinity && nowMs === lastSeenNow
      lastSeenNow = nowMs
      if (!enabled) {
        lastEnabledNow = -Infinity
        return { ok: true, dtS: 0 }
      }
      if (lastEnabledNow !== -Infinity && nowMs === lastEnabledNow) {
        return { ok: true, dtS: 0 }
      }
      const gapExceeded = lastEnabledNow !== -Infinity && nowMs - lastEnabledNow > maxGapMs
      const dtS = lastEnabledNow === -Infinity ? (sameAsLastSeen ? 0 : defaultDtS) : (nowMs - lastEnabledNow) / 1000
      lastEnabledNow = nowMs
      return { ok: !gapExceeded, dtS }
    },
  }
}
