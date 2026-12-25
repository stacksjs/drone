import type { Behavior, Decision, FlightAdapter, FlightLimits, Target } from './types'
import { decide, defaultLimits, validateLimits } from './safety'

/** A finite lease prevents forgotten enable switches from running indefinitely. */
export function createController(adapter: FlightAdapter, behavior: Behavior, options: { targetId: string, limits?: FlightLimits, guard?: (nowMs: number) => string | undefined }) {
  const guard = options.guard
  const targetId = options.targetId
  if (!targetId.trim()) throw new TypeError('Select a target before creating a controller')
  const limits = { ...(options.limits ?? defaultLimits) }
  validateLimits(limits)
  let enabledUntil = -Infinity
  let enabledAt = Infinity
  let target: Target | undefined
  let lastValidTargetMs = -Infinity
  let lastNow = -Infinity
  let closed = false
  return {
    enable(nowMs: number, leaseMs = 1000) {
      if (closed || !Number.isFinite(nowMs) || !Number.isFinite(leaseMs) || leaseMs <= 0 || leaseMs > 5000 || nowMs < lastNow)
        throw new RangeError('Invalid autonomy lease')
      lastNow = nowMs
      enabledUntil = nowMs + leaseMs
      enabledAt = nowMs
    },
    setTarget(next: Target) {
      if (closed || next.id !== targetId || !Number.isFinite(next.receivedAtMs)) return
      const poisonedFuture = target !== undefined && Number.isFinite(lastNow) && target.receivedAtMs > lastNow && next.receivedAtMs <= lastNow && next.receivedAtMs > lastValidTargetMs
      if ((!target && next.receivedAtMs > lastValidTargetMs) || poisonedFuture || (target !== undefined && next.receivedAtMs > target.receivedAtMs)) {
        target = structuredClone(next)
      }
    },
    tick(nowMs: number): Decision {
      if (closed) return { kind: 'release', reason: 'Controller closed' }
      const clockValid = Number.isFinite(nowMs) && nowMs >= lastNow
      if (!clockValid) enabledUntil = -Infinity
      else lastNow = nowMs
      if (nowMs < enabledAt) enabledUntil = -Infinity
      if (clockValid && target && target.receivedAtMs <= nowMs) {
        lastValidTargetMs = Math.max(lastValidTargetMs, target.receivedAtMs)
      }
      let telemetry
      try { telemetry = adapter.read() }
      catch (error) {
        enabledUntil = -Infinity
        try { adapter.send({ kind: 'release', reason: 'Adapter read failed' }) }
        catch {}
        throw error
      }
      let decision = decide({ telemetry, target, targetId, enabled: clockValid && nowMs >= enabledAt && nowMs < enabledUntil, nowMs, behavior, limits })
      if (clockValid && target && target.receivedAtMs > nowMs) {
        // Clear an untrusted future-dated target after rejecting it so valid pre-tick updates are not locked out.
        target = undefined
      }
      if (guard && decision.kind === 'velocity') {
        try {
          const blocked = guard(nowMs)
          if (blocked !== undefined) decision = { kind: 'hold', reason: typeof blocked === 'string' && blocked.trim() ? blocked : 'Invalid motion guard result' }
        }
        catch { decision = { kind: 'hold', reason: 'Motion guard failed' } }
      }
      adapter.send(decision)
      return decision
    },
    disable() {
      enabledUntil = -Infinity
      if (!closed) adapter.send({ kind: 'release', reason: 'Autonomy disabled' })
    },
    close() {
      if (closed) return
      closed = true
      enabledUntil = -Infinity
      try { adapter.send({ kind: 'release', reason: 'Controller closed' }) }
      finally { adapter.close() }
    },
  }
}
