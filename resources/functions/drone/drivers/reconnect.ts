import type { AutopilotAdapter } from './session'
import type { AutopilotDriverId } from './profiles'
import type { DriverCapabilities } from './messages'
import type { AutopilotDriverOptions } from './index'
import { createArduPilotDriver, createPx4Driver } from './index'

export const reconnectLimits = { firstDelayMs: 250, maximumDelayMs: 8000, failures: 8, heartbeatMs: 2000, stableMs: 10_000, pollMs: 25 } as const
export type DriverConnectionState = 'connecting' | 'ready' | 'waiting' | 'stopped'
export interface DriverConnectionSnapshot {
  state: DriverConnectionState
  /** Adapters built so far. A higher number means every earlier adapter is closed. */
  session: number
  /** Failures since the last connection that stayed ready for ten seconds. */
  failures: number
  retryAtMs: number | null
  lastError: string | null
  /** Transactions whose remote outcome is unknown, carried from earlier sessions. */
  uncertain: string[]
}

/** Doubles up to eight seconds. Null means the connection should stop. */
export function reconnectDelayMs(failures: number) {
  if (!Number.isInteger(failures) || failures < 1) throw new RangeError('Count at least one failure')
  return failures >= reconnectLimits.failures ? null : Math.min(reconnectLimits.maximumDelayMs, reconnectLimits.firstDelayMs * 2 ** (failures - 1))
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error)

/**
 * Replaces a lost adapter with a new one and repeats nothing on its behalf.
 * Each session needs its own heartbeat and discovery, and an uncertain
 * transaction stays blocked until the caller has checked the remote state.
 */
export function createDriverConnection(driver: AutopilotDriverId, options: AutopilotDriverOptions & { onChange?: (snapshot: DriverConnectionSnapshot) => void }) {
  if (driver !== 'ardupilot' && driver !== 'px4') throw new TypeError('Unknown autopilot driver')
  const { onChange, ...driverOptions } = options
  const now = driverOptions.now ?? (() => performance.now())
  // A new adapter would otherwise forget which signed packets it had already seen.
  if (driverOptions.signing && !driverOptions.signing.state) throw new TypeError('Automatic reconnection needs a signing store')
  const uncertain = new Set(driverOptions.uncertain)
  if (uncertain.size >= 64) throw new RangeError('Too many uncertain transactions to continue')
  let state: DriverConnectionState = 'connecting', adapter: AutopilotAdapter | null = null, identity: string | null = null
  let session = 0, failures = 0, retryAtMs: number | null = null, lastError: string | null = null
  let timer: ReturnType<typeof setTimeout> | undefined
  let cancelSleep: (() => void) | null = null
  const snapshot = (): DriverConnectionSnapshot => ({ state, session, failures, retryAtMs, lastError, uncertain: [...uncertain] })
  const stopped = () => state === 'stopped'

  function change(next: DriverConnectionState) {
    state = next
    try { onChange?.(snapshot()) }
    catch {}
  }
  function clearPendingTimer() {
    clearTimeout(timer)
    timer = undefined
    const cancel = cancelSleep
    cancelSleep = null
    cancel?.()
  }
  function later(callback: () => void, delay: number) {
    clearTimeout(timer)
    timer = setTimeout(() => {
      timer = undefined
      cancelSleep = null
      callback()
    }, delay)
    timer.unref()
  }
  function release(current: AutopilotAdapter | null) {
    if (!current) return
    current.close()
    // Closing first also records a transaction that was still waiting.
    for (const key of current.protocol.snapshot().quarantined) if (key !== 'command:512') uncertain.add(key)
    if (adapter === current) adapter = null
  }
  function stop(reason: string | null) {
    if (stopped()) return
    clearPendingTimer()
    release(adapter)
    try { (driverOptions.signing as { close?: () => void } | undefined)?.close?.() }
    catch {}
    retryAtMs = null
    if (reason !== null) lastError = reason
    change('stopped')
  }
  function lost(reason: string) {
    if (stopped()) return
    release(adapter)
    lastError = reason
    failures++
    const delay = reconnectDelayMs(failures)
    if (delay === null) return stop(`Stopped after ${failures} failed connections. ${reason}`)
    if (uncertain.size >= 64) return stop('Too many uncertain transactions to continue')
    retryAtMs = now() + delay
    later(() => { void connect() }, delay)
    change('waiting')
  }
  function watch(current: AutopilotAdapter, readyAt: number) {
    if (stopped() || adapter !== current) return
    if (current.protocol.faulted) return lost(current.protocol.snapshot().fault ?? 'Autopilot connection lost')
    // Resetting at once would let a flapping link retry forever at the first delay.
    if (failures && now() - readyAt >= reconnectLimits.stableMs) failures = 0
    later(() => watch(current, readyAt), reconnectLimits.pollMs)
  }
  async function heartbeat(current: AutopilotAdapter) {
    const deadline = now() + reconnectLimits.heartbeatMs
    while (!stopped()) {
      const { fault, lastHeartbeatAtMs } = current.protocol.snapshot()
      if (fault !== null) throw new Error(fault)
      if (Number.isFinite(lastHeartbeatAtMs)) return
      if (now() >= deadline) throw new Error('No matching autopilot heartbeat')
      await new Promise<void>(resolve => {
        cancelSleep = resolve
        later(resolve, reconnectLimits.pollMs)
      })
    }
  }
  async function connect(skipNotify = false) {
    if (stopped()) return
    retryAtMs = null
    if (!skipNotify) change('connecting')
    if (stopped()) return
    let current: AutopilotAdapter | null = null, capabilities: DriverCapabilities | null = null
    try {
      const create = driver === 'px4' ? createPx4Driver : createArduPilotDriver
      const passed = [...uncertain]
      current = await create({ ...driverOptions, uncertain: passed })
      session++
      if (stopped()) return release(current)
      for (const key of passed) if (!uncertain.has(key)) current.protocol.reconcile(key)
      adapter = current
      await heartbeat(current)
      if (stopped()) return
      if (current.kind === 'sitl') capabilities = await current.protocol.discover()
    }
    catch (error) {
      release(current)
      return lost(message(error))
    }
    if (stopped()) return
    if (capabilities) {
      const found = JSON.stringify(capabilities, (_, value) => typeof value === 'bigint' ? String(value) : value)
      // Another vehicle or firmware must be chosen by the caller, never adopted here.
      if (identity !== null && identity !== found) return stop('A different autopilot answered after the connection was lost')
      identity = found
    }
    watch(current, now())
    if (stopped() || adapter !== current) return
    change('ready')
  }
  later(() => { void connect() }, 0)

  return {
    snapshot,
    /** The connected adapter, or null. Fetch it again after every change. */
    current: () => state === 'ready' && adapter && !adapter.protocol.faulted ? adapter : null,
    /**
     * Allows a transaction again after the caller has read the vehicle's actual
     * state. An outcome lost in the current session needs `restart()` first, so
     * a late reply to the old request cannot be taken for the new one.
     */
    reconcile(key: string) {
      if (!uncertain.has(key)) throw new Error('No uncertain transaction from an earlier session has this key')
      adapter?.protocol.reconcile(key)
      uncertain.delete(key)
    },
    /** Replaces a working session on purpose. This does not count as a failure. */
    restart() {
      if (state !== 'ready') throw new Error('Only a ready connection can be restarted')
      clearPendingTimer()
      release(adapter)
      if (uncertain.size >= 64) return stop('Too many uncertain transactions to continue')
      later(() => { void connect(true) }, 0)
      change('connecting')
    },
    close() { stop(null) },
  }
}
export type DriverConnection = ReturnType<typeof createDriverConnection>
