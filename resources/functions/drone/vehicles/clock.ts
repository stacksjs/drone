/**
 * Shared monotonic control-step clock for simulated vehicle controllers.
 * Rejects non-finite or reversed timestamps without corrupting the last valid epoch,
 * returns dtS = 0 on duplicate timestamps (no phantom integration),
 * and enforces the schedule-gap ceiling only while control authority is enabled.
 */
export function createVehicleControllerClock(maxGapMs: number, defaultDtS = 0.02) {
  let lastNow = -Infinity
  return {
    step(nowMs: number, enabled: boolean): { ok: boolean, dtS: number } {
      if (!Number.isFinite(nowMs) || (lastNow !== -Infinity && nowMs < lastNow)) {
        return { ok: false, dtS: 0 }
      }
      const gapExceeded = enabled && lastNow !== -Infinity && nowMs - lastNow > maxGapMs
      const dtS = lastNow === -Infinity ? defaultDtS : (nowMs - lastNow) / 1000
      lastNow = nowMs
      return { ok: !gapExceeded, dtS }
    },
  }
}
