/**
 * Shared monotonic control-step clock for simulated vehicle controllers.
 * Rejects non-finite or reversed timestamps without corrupting the last valid epoch,
 * returns dtS = 0 on duplicate timestamps and while disabled (no phantom integration),
 * and enforces the schedule-gap ceiling only while control authority is enabled.
 */
export function createVehicleControllerClock(maxGapMs: number, defaultDtS = 0.02) {
  let lastSeenNow = -Infinity
  let lastEnabledNow = -Infinity
  return {
    step(nowMs: number, enabled: boolean): { ok: boolean, dtS: number } {
      if (!Number.isFinite(nowMs) || (lastSeenNow !== -Infinity && nowMs < lastSeenNow)) {
        return { ok: false, dtS: 0 }
      }
      const duplicate = nowMs === lastSeenNow
      lastSeenNow = nowMs
      if (!enabled) {
        lastEnabledNow = -Infinity
        return { ok: true, dtS: 0 }
      }
      const gapExceeded = lastEnabledNow !== -Infinity && nowMs - lastEnabledNow > maxGapMs
      const dtS = duplicate ? 0 : lastEnabledNow === -Infinity ? defaultDtS : (nowMs - lastEnabledNow) / 1000
      lastEnabledNow = nowMs
      return { ok: !gapExceeded, dtS }
    },
  }
}
